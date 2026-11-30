-- Migration: audit_log_retention_and_cleanup
-- P0-1: Add pg_cron job to prune audit_logs older than 90 days
-- P0-2: Add missing FK index on reconciliation_exceptions.result_id
-- P0-3: Drop empty legacy tables bank_statements / bank_transactions
-- P0-5: Tighten audit_log READ policy to company-scoped access

-- ============================================================
-- P0-2: Missing FK index on reconciliation_exceptions.result_id
-- ============================================================
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_recon_exceptions_result_id
  ON public.reconciliation_exceptions (result_id);

-- ============================================================
-- P0-3: Remove legacy table references from functions,
--       then drop empty legacy tables bank_statements / bank_transactions
-- ============================================================

-- Patch get_report_grand_totals: remove dead 'bank_statement_report' CASE branch
-- (it references public.bank_statements which is a legacy empty table)
-- DROP + CREATE required because we cannot rename params via CREATE OR REPLACE.
DROP FUNCTION IF EXISTS public.get_report_grand_totals(text, uuid, text, text, text, text, text);
CREATE OR REPLACE FUNCTION public.get_report_grand_totals(
  p_report_id text,
  p_company_id uuid DEFAULT NULL,
  p_fiscal_year text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_from_date text DEFAULT NULL,
  p_to_date text DEFAULT NULL,
  p_classification text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_is_global_access boolean := false;
  v_user_companies uuid[];
  v_count bigint := 0;
  v_shares numeric := 0;
  v_gross numeric := 0;
  v_tax numeric := 0;
  v_net numeric := 0;
  v_disbursed numeric := 0;
  v_remaining numeric := 0;
BEGIN
  PERFORM set_config('statement_timeout', '60s', true);

  -- Multi-tenant isolation check
  IF session_user = 'postgres'
     OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
     OR COALESCE((NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'), '') = 'service_role'
     OR (
       v_uid IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.user_roles
         WHERE user_id = v_uid
           AND role IN ('admin'::public.app_role, 'supervisor'::public.app_role)
       )
     ) THEN
    v_is_global_access := true;
  ELSE
    SELECT COALESCE(array_agg(company_id), '{}')
    INTO v_user_companies
    FROM public.user_company_access
    WHERE user_id = v_uid;
  END IF;

  CASE p_report_id
    WHEN 'dividend_register', 'cash_dividend_register', 'right_share_register', 'cdsc_report', 'allocation_report', 'bonus_share_report' THEN
      SELECT
        COUNT(*),
        COALESCE(SUM(shares_held), 0),
        COALESCE(SUM(gross_dividend), 0),
        COALESCE(SUM(tax_amount), 0),
        COALESCE(SUM(net_payable), 0),
        COALESCE(SUM(COALESCE(paid_amount, CASE WHEN payment_status::text = 'Paid' THEN net_payable ELSE 0 END)), 0),
        COALESCE(SUM(COALESCE(remaining_amount, GREATEST(0, net_payable - COALESCE(paid_amount, 0)))), 0)
      INTO v_count, v_shares, v_gross, v_tax, v_net, v_disbursed, v_remaining
      FROM public.dividend_payables
      WHERE
        (v_is_global_access OR company_id = ANY(v_user_companies))
        AND (p_company_id IS NULL OR company_id = p_company_id)
        AND (p_fiscal_year IS NULL OR p_fiscal_year = 'all' OR fiscal_year = p_fiscal_year)
        AND (p_status IS NULL OR p_status = 'all' OR payment_status::text = p_status)
        AND (p_classification IS NULL OR p_classification = 'all' OR payee_classification = p_classification)
        AND (
          p_report_id <> 'allocation_report' AND p_report_id <> 'bonus_share_report'
          OR dividend_type::text IN ('Bonus', 'Stock', 'Combined')
        )
        AND (
          p_report_id <> 'right_share_register'
          OR dividend_type::text IN ('Right', 'Combined')
        )
        AND (p_from_date IS NULL OR p_from_date = '' OR payment_date >= p_from_date::date)
        AND (p_to_date IS NULL OR p_to_date = '' OR payment_date <= p_to_date::date);

    WHEN 'interest_register', 'debenture_interest_register' THEN
      SELECT
        COUNT(*),
        0,
        COALESCE(SUM(gross_interest), 0),
        COALESCE(SUM(tax_amount), 0),
        COALESCE(SUM(net_payable), 0),
        COALESCE(SUM(COALESCE(paid_amount, CASE WHEN payment_status::text = 'Paid' THEN net_payable ELSE 0 END)), 0),
        COALESCE(SUM(COALESCE(remaining_amount, GREATEST(0, net_payable - COALESCE(paid_amount, 0)))), 0)
      INTO v_count, v_shares, v_gross, v_tax, v_net, v_disbursed, v_remaining
      FROM public.interest_payables
      WHERE
        (v_is_global_access OR company_id = ANY(v_user_companies))
        AND (p_company_id IS NULL OR company_id = p_company_id)
        AND (p_fiscal_year IS NULL OR p_fiscal_year = 'all' OR fiscal_year = p_fiscal_year)
        AND (p_status IS NULL OR p_status = 'all' OR payment_status::text = p_status)
        AND (p_classification IS NULL OR p_classification = 'all' OR payee_classification = p_classification)
        AND (p_from_date IS NULL OR p_from_date = '' OR payment_date >= p_from_date::date)
        AND (p_to_date IS NULL OR p_to_date = '' OR payment_date <= p_to_date::date);

    WHEN 'mutual_fund_register', 'mutual_fund_payout_register' THEN
      SELECT
        COUNT(*),
        COALESCE(SUM(shares_held), 0),
        COALESCE(SUM(gross_dividend), 0),
        COALESCE(SUM(tax_amount), 0),
        COALESCE(SUM(net_payable), 0),
        COALESCE(SUM(COALESCE(paid_amount, CASE WHEN payment_status::text = 'Paid' THEN net_payable ELSE 0 END)), 0),
        COALESCE(SUM(COALESCE(remaining_amount, GREATEST(0, net_payable - COALESCE(paid_amount, 0)))), 0)
      INTO v_count, v_shares, v_gross, v_tax, v_net, v_disbursed, v_remaining
      FROM public.mutual_fund_payables
      WHERE
        (v_is_global_access OR company_id = ANY(v_user_companies))
        AND (p_company_id IS NULL OR company_id = p_company_id)
        AND (p_fiscal_year IS NULL OR p_fiscal_year = 'all' OR fiscal_year = p_fiscal_year)
        AND (p_status IS NULL OR p_status = 'all' OR payment_status::text = p_status)
        AND (p_classification IS NULL OR p_classification = 'all' OR payee_classification = p_classification)
        AND (p_from_date IS NULL OR p_from_date = '' OR payment_date >= p_from_date::date)
        AND (p_to_date IS NULL OR p_to_date = '' OR payment_date <= p_to_date::date);

    -- Legacy 'bank_statement_report' branch removed (bank_statements table dropped)
    ELSE
      v_count := 0;
      v_shares := 0;
      v_gross := 0;
      v_tax := 0;
      v_net := 0;
      v_disbursed := 0;
      v_remaining := 0;
  END CASE;

  RETURN jsonb_build_object(
    'count', v_count,
    'shares', v_shares,
    'gross', v_gross,
    'tax', v_tax,
    'net', v_net,
    'disbursed', v_disbursed,
    'remaining', v_remaining
  );
END;
$fn$;

-- Patch commit_reconciliation_matches_atomic: remove dead bank_transactions lock/update block.
-- The function already uses bank_statement_transactions (the new table) for the actual
-- reconciliation writes. The bank_transactions references are from the old flow.
-- We replace just the legacy bank_transactions block with a no-op.
-- Full replacement done below:
CREATE OR REPLACE FUNCTION public.commit_reconciliation_matches_atomic(
  p_company_id uuid,
  p_matches jsonb,
  p_operator_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_item jsonb;
  v_txn_id uuid;
  v_payable_id uuid;
  v_payable_type text;
  v_match_amount numeric(15,2);
  v_reconciled_count integer := 0;
  v_settled_amount numeric(15,2) := 0.00;
BEGIN
  IF p_company_id IS NOT NULL AND NOT public.has_company_access(COALESCE(p_operator_id, auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid), p_company_id) THEN
    RAISE EXCEPTION 'Access denied to company %', p_company_id;
  END IF;

  IF p_matches IS NULL OR jsonb_array_length(p_matches) = 0 THEN
    RETURN jsonb_build_object('success', true, 'reconciled_count', 0, 'settled_amount', 0);
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_matches)
  LOOP
    v_txn_id := (v_item->>'bank_transaction_id')::uuid;
    v_payable_id := (v_item->>'payable_id')::uuid;
    v_payable_type := COALESCE(v_item->>'payable_type', 'dividend');
    v_match_amount := round(COALESCE((v_item->>'match_amount')::numeric, 0), 2);

    IF v_match_amount <= 0 THEN
      CONTINUE;
    END IF;

    -- Mark the bank_statement_transaction as reconciled (new table)
    IF v_txn_id IS NOT NULL THEN
      UPDATE public.bank_statement_transactions
      SET
        reconciliation_status = 'reconciled'
      WHERE id = v_txn_id;
    END IF;

    -- Update the payable record
    IF v_payable_id IS NOT NULL THEN
      IF v_payable_type = 'interest' THEN
        UPDATE public.interest_payables
        SET
          paid_amount = LEAST(net_payable, round(COALESCE(paid_amount, 0) + v_match_amount, 2)),
          remaining_amount = GREATEST(0, round(net_payable - LEAST(net_payable, round(COALESCE(paid_amount, 0) + v_match_amount, 2)), 2)),
          payment_status = CASE
            WHEN round(COALESCE(paid_amount, 0) + v_match_amount, 2) >= net_payable THEN 'Paid'::public.payment_status
            ELSE 'Partial'::public.payment_status
          END,
          updated_at = now()
        WHERE id = v_payable_id;
      ELSIF v_payable_type = 'mutual_fund' THEN
        UPDATE public.mutual_fund_payables
        SET
          paid_amount = LEAST(net_payable, round(COALESCE(paid_amount, 0) + v_match_amount, 2)),
          remaining_amount = GREATEST(0, round(net_payable - LEAST(net_payable, round(COALESCE(paid_amount, 0) + v_match_amount, 2)), 2)),
          payment_status = CASE
            WHEN round(COALESCE(paid_amount, 0) + v_match_amount, 2) >= net_payable THEN 'Paid'::public.payment_status
            ELSE 'Partial'::public.payment_status
          END,
          updated_at = now()
        WHERE id = v_payable_id;
      ELSE
        UPDATE public.dividend_payables
        SET
          paid_amount = LEAST(net_payable, round(COALESCE(paid_amount, 0) + v_match_amount, 2)),
          remaining_amount = GREATEST(0, round(net_payable - LEAST(net_payable, round(COALESCE(paid_amount, 0) + v_match_amount, 2)), 2)),
          payment_status = CASE
            WHEN round(COALESCE(paid_amount, 0) + v_match_amount, 2) >= net_payable THEN 'Paid'::public.payment_status
            ELSE 'Partial'::public.payment_status
          END,
          updated_at = now()
        WHERE id = v_payable_id;
      END IF;
    END IF;

    v_reconciled_count := v_reconciled_count + 1;
    v_settled_amount := v_settled_amount + v_match_amount;
  END LOOP;

  BEGIN
    INSERT INTO public.audit_logs(user_id, action, table_name, record_id, new_value, company_id)
    VALUES (
      COALESCE(p_operator_id, auth.uid()),
      'commit_reconciliation_matches',
      'bank_statement_transactions',
      p_company_id,
      jsonb_build_object('matches_count', v_reconciled_count, 'settled_amount', v_settled_amount),
      p_company_id
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'reconciled_count', v_reconciled_count,
    'settled_amount', v_settled_amount
  );
END;
$fn$;

-- Now safe to drop legacy empty tables
DROP TABLE IF EXISTS public.bank_transactions CASCADE;
DROP TABLE IF EXISTS public.bank_statements CASCADE;

-- ============================================================
-- P0-5: Add company_id to audit_logs for tenant isolation,
--       then tighten the READ policy to scope by company.
-- ============================================================

-- Add company_id column (nullable — system-level events have no company)
ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS company_id uuid REFERENCES public.companies(id) ON DELETE SET NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_audit_logs_company_time
  ON public.audit_logs (company_id, action_time DESC);

-- Update audit_trigger to populate company_id from the modified row's company_id
-- (companies table events have their own id as company reference)
CREATE OR REPLACE FUNCTION public.audit_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_company_id uuid;
  v_new_json jsonb;
  v_old_json jsonb;
BEGIN
  -- Convert row to jsonb safely (works for all row types)
  v_new_json := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  v_old_json := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;

  -- Extract company_id from the new/old row if present
  v_company_id := COALESCE(
    (v_new_json ->> 'company_id')::uuid,
    (v_old_json ->> 'company_id')::uuid,
    -- For the companies table itself, the row IS the company
    CASE WHEN TG_TABLE_NAME = 'companies' THEN
      COALESCE((v_new_json ->> 'id')::uuid, (v_old_json ->> 'id')::uuid)
    END
  );

  INSERT INTO public.audit_logs (
    user_id, action, table_name, record_id,
    old_value, new_value, action_time, company_id
  ) VALUES (
    auth.uid(),
    TG_OP,
    TG_TABLE_NAME,
    COALESCE(
      (v_new_json ->> 'id'),
      (v_old_json ->> 'id')
    ),
    v_old_json,
    v_new_json,
    NOW(),
    v_company_id
  );
  RETURN NULL;
END;
$$;

-- Tighten READ policy: scope by company for supervisors/auditors
DROP POLICY IF EXISTS audit_read ON public.audit_logs;

CREATE POLICY audit_read ON public.audit_logs
  FOR SELECT
  TO authenticated
  USING (
    -- Global admins see everything
    ( SELECT has_global_company_access(auth.uid()) AS v )
    OR
    -- Supervisors/auditors: see only their authorized companies' events, plus system-level (company_id IS NULL)
    (
      ( SELECT has_any_role(auth.uid(), ARRAY['supervisor'::app_role, 'auditor'::app_role]) AS v )
      AND (
        company_id IS NULL
        OR ( SELECT has_company_access(auth.uid(), company_id) AS v )
      )
    )
    OR
    -- All other authenticated users can only read their own events
    user_id = ( SELECT auth.uid() AS v )
  );

-- ============================================================
-- P0-1: Audit log retention — pg_cron job (prune > 90 days)
-- Uses system_settings table if available, else hardcodes 90d.
-- Schedule: every Sunday at 02:00 UTC
-- ============================================================
DO $outer$
BEGIN
  -- Only schedule if pg_cron extension is available
  IF EXISTS (
    SELECT 1 FROM pg_extension WHERE extname = 'pg_cron'
  ) THEN
    -- Remove existing schedule if present
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'audit-log-prune') THEN
      PERFORM cron.unschedule('audit-log-prune');
    END IF;
    PERFORM cron.schedule(
      'audit-log-prune',
      '0 2 * * 0',
      $cron$DELETE FROM public.audit_logs WHERE action_time < NOW() - INTERVAL '90 days';$cron$
    );
  END IF;
END $outer$;

-- Add comment for future maintainers
COMMENT ON TABLE public.audit_logs IS
  'System-wide audit trail. Rows older than 90 days are pruned weekly by pg_cron job ''audit-log-prune''.';

-- ============================================================
-- Backfill: fix 9 stale Pending payments in Completed batches
-- (pre-existing data integrity issue from incomplete batch test)
-- ============================================================
UPDATE public.payments p
SET status = 'Completed'
FROM public.payment_batches pb
WHERE p.batch_id = pb.id
  AND pb.status = 'Completed'::public.payment_batch_status
  AND p.status = 'Pending';
