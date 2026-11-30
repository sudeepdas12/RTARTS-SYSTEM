-- ============================================================================
-- Fix Pre-Settled Import Paid Amount Invariant Across All Payable Tables
-- ============================================================================
-- When a book-close / dividend / interest / mutual-fund register includes
-- historically settled rows (e.g. STATUS = 'SUCCESS' or 'Paid'), imports must
-- persist paid_amount = net_payable and remaining_amount = 0 alongside
-- payment_status = 'Paid' so ledger invariants and cash-flow reports match.

CREATE OR REPLACE FUNCTION public.bulk_insert_dividend_payables(p_payables jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $$
DECLARE
  v_payable jsonb;
  v_inserted int := 0;
  v_errors jsonb := '[]'::jsonb;
  v_jwt_role text;
  v_net numeric;
  v_status public.payment_status;
  v_paid numeric;
  v_rem numeric;
BEGIN
  BEGIN
    v_jwt_role := COALESCE(
      auth.jwt() ->> 'role',
      (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
    );
  EXCEPTION WHEN OTHERS THEN
    v_jwt_role := NULL;
  END;

  IF COALESCE(v_jwt_role, '') != 'service_role'
     AND current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    PERFORM public.require_role('admin', 'supervisor', 'finance_operator', 'operator', 'maker');

    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_payables) item
      WHERE (item->>'company_id') IS NOT NULL AND (item->>'company_id') != ''
        AND NOT public.has_company_access((SELECT auth.uid()), (item->>'company_id')::uuid)
    ) THEN
      RAISE EXCEPTION 'Unauthorized: caller does not have access to one or more companies in dividend payload' USING ERRCODE = '42501';
    END IF;
  END IF;

  FOR v_payable IN SELECT * FROM jsonb_array_elements(p_payables)
  LOOP
    BEGIN
      v_net := COALESCE(NULLIF(v_payable->>'net_payable', '')::numeric, 0);
      v_status := COALESCE(NULLIF(v_payable->>'payment_status', '')::public.payment_status, 'Pending');
      v_paid := COALESCE(NULLIF(v_payable->>'paid_amount', '')::numeric, 0);

      IF v_status = 'Paid' AND v_net > 0 AND v_paid <= 0 THEN
        v_paid := v_net;
        v_rem := 0;
      ELSE
        v_rem := COALESCE(
          NULLIF(v_payable->>'remaining_amount', '')::numeric,
          GREATEST(0, v_net - v_paid),
          0
        );
      END IF;

      INSERT INTO public.dividend_payables (
        declaration_id, upload_id, company_id, client_id, shares_held,
        dividend_rate, bonus_rate, gross_dividend, tax_amount,
        net_payable, payment_status, payment_date, payment_reference,
        bonus_actual, bonus_issued, bonus_fraction, after_bonus_kitta,
        bonus_tax, bonus_tax_mode, is_tax_manual,
        bank_name, bank_account_no, bank_branch, lot_name,
        fiscal_year, tds_rate, remarks, payee_classification, payee_segment,
        classification_status, paid_amount, remaining_amount
      ) VALUES (
        NULLIF(v_payable->>'declaration_id', '')::uuid,
        NULLIF(v_payable->>'upload_id', '')::uuid,
        (v_payable->>'company_id')::uuid,
        (v_payable->>'client_id')::uuid,
        COALESCE(NULLIF(v_payable->>'shares_held', '')::numeric, 0),
        COALESCE(NULLIF(v_payable->>'dividend_rate', '')::numeric, 0),
        COALESCE(NULLIF(v_payable->>'bonus_rate', '')::numeric, 0),
        COALESCE(NULLIF(v_payable->>'gross_dividend', '')::numeric, 0),
        COALESCE(NULLIF(v_payable->>'tax_amount', '')::numeric, 0),
        v_net,
        v_status,
        COALESCE(NULLIF(v_payable->>'payment_date', '')::date, NULL),
        v_payable->>'payment_reference',
        NULLIF(v_payable->>'bonus_actual', '')::numeric,
        NULLIF(v_payable->>'bonus_issued', '')::numeric,
        NULLIF(v_payable->>'bonus_fraction', '')::numeric,
        NULLIF(v_payable->>'after_bonus_kitta', '')::numeric,
        NULLIF(v_payable->>'bonus_tax', '')::numeric,
        COALESCE(NULLIF(v_payable->>'bonus_tax_mode', ''), 'CASH_ADJUSTED'),
        COALESCE(NULLIF(v_payable->>'is_tax_manual', '')::boolean, false),
        v_payable->>'bank_name',
        v_payable->>'bank_account_no',
        v_payable->>'bank_branch',
        v_payable->>'lot_name',
        v_payable->>'fiscal_year',
        COALESCE(NULLIF(v_payable->>'tds_rate', '')::numeric, NULL),
        v_payable->>'remarks',
        COALESCE(NULLIF(v_payable->>'payee_classification', ''), 'UNCLASSIFIED'),
        NULLIF(v_payable->>'payee_segment', ''),
        COALESCE(NULLIF(v_payable->>'classification_status', ''), 'AUTO_CLASSIFIED'),
        v_paid,
        v_rem
      )
      ON CONFLICT (client_id, company_id, fiscal_year, COALESCE(remarks, '')) DO UPDATE SET
        declaration_id = COALESCE(EXCLUDED.declaration_id, dividend_payables.declaration_id),
        upload_id = COALESCE(EXCLUDED.upload_id, dividend_payables.upload_id),
        shares_held = COALESCE(EXCLUDED.shares_held, dividend_payables.shares_held),
        dividend_rate = COALESCE(EXCLUDED.dividend_rate, dividend_payables.dividend_rate),
        bonus_rate = COALESCE(EXCLUDED.bonus_rate, dividend_payables.bonus_rate),
        gross_dividend = EXCLUDED.gross_dividend,
        tax_amount = EXCLUDED.tax_amount,
        net_payable = EXCLUDED.net_payable,
        remaining_amount = EXCLUDED.net_payable,
        bonus_actual = COALESCE(EXCLUDED.bonus_actual, dividend_payables.bonus_actual),
        bonus_issued = COALESCE(EXCLUDED.bonus_issued, dividend_payables.bonus_issued),
        bonus_fraction = COALESCE(EXCLUDED.bonus_fraction, dividend_payables.bonus_fraction),
        after_bonus_kitta = COALESCE(EXCLUDED.after_bonus_kitta, dividend_payables.after_bonus_kitta),
        bonus_tax = COALESCE(EXCLUDED.bonus_tax, dividend_payables.bonus_tax),
        bonus_tax_mode = COALESCE(EXCLUDED.bonus_tax_mode, dividend_payables.bonus_tax_mode),
        is_tax_manual = EXCLUDED.is_tax_manual OR COALESCE(dividend_payables.is_tax_manual, false),
        bank_name = COALESCE(EXCLUDED.bank_name, dividend_payables.bank_name),
        bank_account_no = COALESCE(EXCLUDED.bank_account_no, dividend_payables.bank_account_no),
        bank_branch = COALESCE(EXCLUDED.bank_branch, dividend_payables.bank_branch),
        lot_name = COALESCE(EXCLUDED.lot_name, dividend_payables.lot_name),
        tds_rate = COALESCE(EXCLUDED.tds_rate, dividend_payables.tds_rate),
        payee_classification = CASE
          WHEN dividend_payables.classification_status = 'CONFIRMED' THEN dividend_payables.payee_classification
          ELSE COALESCE(NULLIF(EXCLUDED.payee_classification, 'UNCLASSIFIED'), dividend_payables.payee_classification)
        END,
        payee_segment = CASE
          WHEN dividend_payables.classification_status = 'CONFIRMED' THEN dividend_payables.payee_segment
          ELSE COALESCE(EXCLUDED.payee_segment, dividend_payables.payee_segment)
        END,
        updated_at = now()
      WHERE dividend_payables.payment_status = 'Pending';

      v_inserted := v_inserted + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors || jsonb_build_object(
        'client_id', v_payable->>'client_id',
        'error', SQLERRM
      );
    END;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'inserted', v_inserted, 'errors', v_errors);
END;
$$;

CREATE OR REPLACE FUNCTION public.bulk_insert_interest_payables(p_payables jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $$
DECLARE
  v_payable jsonb;
  v_inserted int := 0;
  v_errors jsonb := '[]'::jsonb;
  v_jwt_role text;
  v_net numeric;
  v_status public.payment_status;
  v_paid numeric;
  v_rem numeric;
BEGIN
  BEGIN
    v_jwt_role := COALESCE(
      auth.jwt() ->> 'role',
      (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
    );
  EXCEPTION WHEN OTHERS THEN
    v_jwt_role := NULL;
  END;

  IF COALESCE(v_jwt_role, '') != 'service_role'
     AND current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    PERFORM public.require_role('admin', 'supervisor', 'finance_operator', 'operator', 'maker');

    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_payables) item
      WHERE (item->>'company_id') IS NOT NULL AND (item->>'company_id') != ''
        AND NOT public.has_company_access((SELECT auth.uid()), (item->>'company_id')::uuid)
    ) THEN
      RAISE EXCEPTION 'Unauthorized: caller does not have access to one or more companies in interest payload' USING ERRCODE = '42501';
    END IF;
  END IF;

  FOR v_payable IN SELECT * FROM jsonb_array_elements(p_payables)
  LOOP
    BEGIN
      v_net := COALESCE(NULLIF(v_payable->>'net_payable', '')::numeric, 0);
      v_status := COALESCE(NULLIF(v_payable->>'payment_status', '')::public.payment_status, 'Pending');
      v_paid := COALESCE(NULLIF(v_payable->>'paid_amount', '')::numeric, 0);

      IF v_status = 'Paid' AND v_net > 0 AND v_paid <= 0 THEN
        v_paid := v_net;
        v_rem := 0;
      ELSE
        v_rem := COALESCE(
          NULLIF(v_payable->>'remaining_amount', '')::numeric,
          GREATEST(0, v_net - v_paid),
          0
        );
      END IF;

      INSERT INTO public.interest_payables (
        declaration_id, upload_id, company_id, client_id, instrument_ref, gross_interest,
        tax_amount, net_payable, due_date, payment_status, payment_date,
        payment_reference, fiscal_year, tds_rate, is_tax_manual, bank_name, bank_account_no,
        bank_branch, lot_name, remarks, payee_classification, payee_segment,
        classification_status, shares_held, kitta, days_count,
        paid_amount, remaining_amount
      ) VALUES (
        NULLIF(v_payable->>'declaration_id', '')::uuid,
        NULLIF(v_payable->>'upload_id', '')::uuid,
        (v_payable->>'company_id')::uuid,
        (v_payable->>'client_id')::uuid,
        v_payable->>'instrument_ref',
        COALESCE(NULLIF(v_payable->>'gross_interest', '')::numeric, 0),
        COALESCE(NULLIF(v_payable->>'tax_amount', '')::numeric, 0),
        v_net,
        COALESCE(NULLIF(v_payable->>'due_date', '')::date, CURRENT_DATE),
        v_status,
        COALESCE(NULLIF(v_payable->>'payment_date', '')::date, NULL),
        v_payable->>'payment_reference',
        v_payable->>'fiscal_year',
        COALESCE(NULLIF(v_payable->>'tds_rate', '')::numeric, NULL),
        COALESCE(NULLIF(v_payable->>'is_tax_manual', '')::boolean, false),
        v_payable->>'bank_name',
        v_payable->>'bank_account_no',
        v_payable->>'bank_branch',
        v_payable->>'lot_name',
        v_payable->>'remarks',
        COALESCE(NULLIF(v_payable->>'payee_classification', ''), 'UNCLASSIFIED'),
        NULLIF(v_payable->>'payee_segment', ''),
        COALESCE(NULLIF(v_payable->>'classification_status', ''), 'AUTO_CLASSIFIED'),
        COALESCE(NULLIF(v_payable->>'shares_held', '')::numeric, 0),
        COALESCE(NULLIF(v_payable->>'kitta', '')::numeric, 0),
        COALESCE(NULLIF(v_payable->>'days_count', '')::numeric, 183),
        v_paid,
        v_rem
      )
      ON CONFLICT (client_id, company_id, fiscal_year, COALESCE(remarks, '')) DO UPDATE SET
        declaration_id = COALESCE(EXCLUDED.declaration_id, interest_payables.declaration_id),
        upload_id = COALESCE(EXCLUDED.upload_id, interest_payables.upload_id),
        gross_interest = EXCLUDED.gross_interest,
        tax_amount = EXCLUDED.tax_amount,
        net_payable = EXCLUDED.net_payable,
        tds_rate = COALESCE(EXCLUDED.tds_rate, interest_payables.tds_rate),
        is_tax_manual = EXCLUDED.is_tax_manual OR COALESCE(interest_payables.is_tax_manual, false),
        shares_held = COALESCE(EXCLUDED.shares_held, interest_payables.shares_held),
        kitta = COALESCE(EXCLUDED.kitta, interest_payables.kitta),
        days_count = COALESCE(EXCLUDED.days_count, interest_payables.days_count),
        remaining_amount = EXCLUDED.net_payable,
        bank_name = COALESCE(EXCLUDED.bank_name, interest_payables.bank_name),
        bank_account_no = COALESCE(EXCLUDED.bank_account_no, interest_payables.bank_account_no),
        bank_branch = COALESCE(EXCLUDED.bank_branch, interest_payables.bank_branch),
        payee_classification = CASE
          WHEN interest_payables.classification_status = 'CONFIRMED' THEN interest_payables.payee_classification
          ELSE COALESCE(NULLIF(EXCLUDED.payee_classification, 'UNCLASSIFIED'), interest_payables.payee_classification)
        END,
        payee_segment = CASE
          WHEN interest_payables.classification_status = 'CONFIRMED' THEN interest_payables.payee_segment
          ELSE COALESCE(EXCLUDED.payee_segment, interest_payables.payee_segment)
        END,
        updated_at = now()
      WHERE interest_payables.payment_status = 'Pending';

      v_inserted := v_inserted + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors || jsonb_build_object(
        'client_id', v_payable->>'client_id',
        'error', SQLERRM
      );
    END;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'inserted', v_inserted, 'errors', v_errors);
END;
$$;

CREATE OR REPLACE FUNCTION public.bulk_insert_mutual_fund_payables(p_payables jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $$
DECLARE
  v_payable jsonb;
  v_inserted int := 0;
  v_errors jsonb := '[]'::jsonb;
  v_jwt_role text;
  v_net numeric;
  v_status public.payment_status;
  v_paid numeric;
  v_rem numeric;
BEGIN
  BEGIN
    v_jwt_role := COALESCE(
      auth.jwt() ->> 'role',
      (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
    );
  EXCEPTION WHEN OTHERS THEN
    v_jwt_role := NULL;
  END;

  IF COALESCE(v_jwt_role, '') != 'service_role'
     AND current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    PERFORM public.require_role('admin', 'supervisor', 'finance_operator', 'operator', 'maker');

    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_payables) item
      WHERE (item->>'company_id') IS NOT NULL AND (item->>'company_id') != ''
        AND NOT public.has_company_access((SELECT auth.uid()), (item->>'company_id')::uuid)
    ) THEN
      RAISE EXCEPTION 'Unauthorized: caller does not have access to one or more companies in mutual fund payload' USING ERRCODE = '42501';
    END IF;
  END IF;

  FOR v_payable IN SELECT * FROM jsonb_array_elements(p_payables)
  LOOP
    BEGIN
      v_net := COALESCE(NULLIF(v_payable->>'net_payable', '')::numeric, 0);
      v_status := COALESCE(NULLIF(v_payable->>'payment_status', '')::public.payment_status, 'Pending');
      v_paid := COALESCE(NULLIF(v_payable->>'paid_amount', '')::numeric, 0);

      IF v_status = 'Paid' AND v_net > 0 AND v_paid <= 0 THEN
        v_paid := v_net;
        v_rem := 0;
      ELSE
        v_rem := COALESCE(
          NULLIF(v_payable->>'remaining_amount', '')::numeric,
          GREATEST(0, v_net - v_paid),
          0
        );
      END IF;

      INSERT INTO public.mutual_fund_payables (
        declaration_id, upload_id, company_id, client_id, shares_held, dividend_rate,
        dividend_type, gross_dividend, tax_amount, net_payable,
        payment_status, payment_date, payment_reference, bonus_actual,
        bonus_issued, bonus_fraction, after_bonus_kitta, bonus_tax, bonus_tax_mode, is_tax_manual,
        bank_name, bank_account_no, bank_branch, lot_name, fiscal_year,
        tds_rate, remarks, payee_classification, payee_segment,
        classification_status, paid_amount, remaining_amount
      ) VALUES (
        NULLIF(v_payable->>'declaration_id', '')::uuid,
        NULLIF(v_payable->>'upload_id', '')::uuid,
        (v_payable->>'company_id')::uuid,
        (v_payable->>'client_id')::uuid,
        COALESCE(NULLIF(v_payable->>'shares_held', '')::numeric, 0),
        COALESCE(NULLIF(v_payable->>'dividend_rate', '')::numeric, 0),
        COALESCE(NULLIF(v_payable->>'dividend_type', '')::public.dividend_type, 'Cash'),
        COALESCE(NULLIF(v_payable->>'gross_dividend', '')::numeric, 0),
        COALESCE(NULLIF(v_payable->>'tax_amount', '')::numeric, 0),
        v_net,
        v_status,
        COALESCE(NULLIF(v_payable->>'payment_date', '')::date, NULL),
        v_payable->>'payment_reference',
        NULLIF(v_payable->>'bonus_actual', '')::numeric,
        NULLIF(v_payable->>'bonus_issued', '')::numeric,
        NULLIF(v_payable->>'bonus_fraction', '')::numeric,
        NULLIF(v_payable->>'after_bonus_kitta', '')::numeric,
        NULLIF(v_payable->>'bonus_tax', '')::numeric,
        COALESCE(NULLIF(v_payable->>'bonus_tax_mode', ''), 'CASH_ADJUSTED'),
        COALESCE(NULLIF(v_payable->>'is_tax_manual', '')::boolean, false),
        v_payable->>'bank_name',
        v_payable->>'bank_account_no',
        v_payable->>'bank_branch',
        v_payable->>'lot_name',
        v_payable->>'fiscal_year',
        COALESCE(NULLIF(v_payable->>'tds_rate', '')::numeric, NULL),
        v_payable->>'remarks',
        COALESCE(NULLIF(v_payable->>'payee_classification', ''), 'UNCLASSIFIED'),
        NULLIF(v_payable->>'payee_segment', ''),
        COALESCE(NULLIF(v_payable->>'classification_status', ''), 'AUTO_CLASSIFIED'),
        v_paid,
        v_rem
      )
      ON CONFLICT (client_id, company_id, fiscal_year, COALESCE(remarks, '')) DO UPDATE SET
        declaration_id = COALESCE(EXCLUDED.declaration_id, mutual_fund_payables.declaration_id),
        upload_id = COALESCE(EXCLUDED.upload_id, mutual_fund_payables.upload_id),
        shares_held = COALESCE(EXCLUDED.shares_held, mutual_fund_payables.shares_held),
        dividend_rate = COALESCE(EXCLUDED.dividend_rate, mutual_fund_payables.dividend_rate),
        dividend_type = COALESCE(EXCLUDED.dividend_type, mutual_fund_payables.dividend_type),
        gross_dividend = EXCLUDED.gross_dividend,
        tax_amount = EXCLUDED.tax_amount,
        net_payable = EXCLUDED.net_payable,
        remaining_amount = EXCLUDED.net_payable,
        bonus_actual = COALESCE(EXCLUDED.bonus_actual, mutual_fund_payables.bonus_actual),
        bonus_issued = COALESCE(EXCLUDED.bonus_issued, mutual_fund_payables.bonus_issued),
        bonus_fraction = COALESCE(EXCLUDED.bonus_fraction, mutual_fund_payables.bonus_fraction),
        after_bonus_kitta = COALESCE(EXCLUDED.after_bonus_kitta, mutual_fund_payables.after_bonus_kitta),
        bonus_tax = COALESCE(EXCLUDED.bonus_tax, mutual_fund_payables.bonus_tax),
        bonus_tax_mode = COALESCE(EXCLUDED.bonus_tax_mode, mutual_fund_payables.bonus_tax_mode),
        is_tax_manual = EXCLUDED.is_tax_manual OR COALESCE(mutual_fund_payables.is_tax_manual, false),
        bank_name = COALESCE(EXCLUDED.bank_name, mutual_fund_payables.bank_name),
        bank_account_no = COALESCE(EXCLUDED.bank_account_no, mutual_fund_payables.bank_account_no),
        bank_branch = COALESCE(EXCLUDED.bank_branch, mutual_fund_payables.bank_branch),
        lot_name = COALESCE(EXCLUDED.lot_name, mutual_fund_payables.lot_name),
        tds_rate = COALESCE(EXCLUDED.tds_rate, mutual_fund_payables.tds_rate),
        payee_classification = CASE
          WHEN mutual_fund_payables.classification_status = 'CONFIRMED' THEN mutual_fund_payables.payee_classification
          ELSE COALESCE(NULLIF(EXCLUDED.payee_classification, 'UNCLASSIFIED'), mutual_fund_payables.payee_classification)
        END,
        payee_segment = CASE
          WHEN mutual_fund_payables.classification_status = 'CONFIRMED' THEN mutual_fund_payables.payee_segment
          ELSE COALESCE(EXCLUDED.payee_segment, mutual_fund_payables.payee_segment)
        END,
        updated_at = now()
      WHERE mutual_fund_payables.payment_status = 'Pending';

      v_inserted := v_inserted + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors || jsonb_build_object(
        'client_id', v_payable->>'client_id',
        'error', SQLERRM
      );
    END;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'inserted', v_inserted, 'errors', v_errors);
END;
$$;

-- Backfill any pre-settled Paid/Reconciled rows that were imported without paid_amount.
UPDATE public.dividend_payables
SET paid_amount = net_payable, remaining_amount = 0
WHERE payment_status = 'Paid'
  AND COALESCE(net_payable, 0) > 0
  AND COALESCE(paid_amount, 0) <= 0;

UPDATE public.interest_payables
SET paid_amount = net_payable, remaining_amount = 0
WHERE payment_status = 'Paid'
  AND COALESCE(net_payable, 0) > 0
  AND COALESCE(paid_amount, 0) <= 0;

UPDATE public.mutual_fund_payables
SET paid_amount = net_payable, remaining_amount = 0
WHERE payment_status = 'Paid'
  AND COALESCE(net_payable, 0) > 0
  AND COALESCE(paid_amount, 0) <= 0;
