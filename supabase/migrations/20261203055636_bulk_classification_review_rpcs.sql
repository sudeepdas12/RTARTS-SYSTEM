-- Migration: bulk_classification_review_rpcs
-- Atomic set-based Postgres RPCs for high-volume Investor Classification Review:
-- 1. preview_classification_impact: Non-destructive pre-commit payables & tax delta preview
-- 2. bulk_confirm_client_classifications: Atomic batch confirmation, canonical holder_type sync,
--    immutable classification_decision_history logging, and single-pass pending payable recalculation
-- 3. rollback_classification_batch: Append-only audited reversal while affected payables remain Pending

-- Index batch_id lookups inside classification_decision_history for fast audit/undo
CREATE INDEX IF NOT EXISTS idx_class_dec_hist_batch_id
  ON public.classification_decision_history ((evidence ->> 'batch_id'))
  WHERE evidence ? 'batch_id';

-- Prevent repeated updates on clients missing bank accounts from duplicating notes
CREATE OR REPLACE FUNCTION public.trg_clients_set_needs_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF (NEW.bank_account_no IS NULL OR NEW.bank_account_no = '') THEN
    NEW.needs_review := true;
    IF position('missing_bank_account' IN COALESCE(NEW.data_quality_notes, '')) = 0 THEN
      NEW.data_quality_notes := COALESCE(NEW.data_quality_notes, '') ||
        CASE
          WHEN NEW.data_quality_notes IS NOT NULL AND NEW.data_quality_notes <> ''
            THEN '; missing_bank_account'
          ELSE 'missing_bank_account'
        END;
    END IF;
  END IF;

  IF NEW.nid_number IS NOT NULL AND NEW.nid_number ~ '^[0-9]{10}$' THEN
    NEW.nid_number := LPAD(NEW.nid_number, 11, '0');
  END IF;

  RETURN NEW;
END;
$function$;

-- Internal canonical holder_type resolver matching public.holder_type enum
CREATE OR REPLACE FUNCTION public._resolve_canonical_holder_type(
  p_classification text,
  p_segment text,
  p_full_name text,
  p_explicit_holder_type text DEFAULT NULL
)
RETURNS public.holder_type
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
DECLARE
  v_explicit text := NULLIF(btrim(COALESCE(p_explicit_holder_type, '')), '');
  v_seg text := upper(NULLIF(btrim(COALESCE(p_segment, '')), ''));
BEGIN
  IF v_explicit IS NOT NULL THEN
    RETURN v_explicit::public.holder_type;
  END IF;

  CASE p_classification
    WHEN 'COMPANY_INSTITUTION' THEN
      IF v_seg = 'PROMOTER' THEN
        RETURN 'Legal Person - Promoter'::public.holder_type;
      END IF;
      RETURN 'Legal Person'::public.holder_type;
    WHEN 'PUBLIC_LEGAL_PERSON' THEN
      RETURN 'Legal Person'::public.holder_type;
    WHEN 'TAX_EXEMPT' THEN
      IF COALESCE(p_full_name, '') ~* '(MUTUAL|FUND|YOJANA|SCHEME|KOSH)' THEN
        RETURN 'Mutual Fund'::public.holder_type;
      END IF;
      RETURN 'Tax Exempt'::public.holder_type;
    ELSE
      CASE v_seg
        WHEN 'PROMOTER' THEN RETURN 'Natural Person - Promoter'::public.holder_type;
        WHEN 'LOCAL' THEN RETURN 'Natural Person - Local'::public.holder_type;
        WHEN 'EMPLOYEE' THEN RETURN 'Natural Person - Employee'::public.holder_type;
        ELSE RETURN 'Natural Person - Public'::public.holder_type;
      END CASE;
  END CASE;
EXCEPTION
  WHEN invalid_text_representation THEN
    CASE p_classification
      WHEN 'COMPANY_INSTITUTION', 'PUBLIC_LEGAL_PERSON' THEN RETURN 'Legal Person'::public.holder_type;
      WHEN 'TAX_EXEMPT' THEN RETURN 'Tax Exempt'::public.holder_type;
      ELSE RETURN 'Natural Person - Public'::public.holder_type;
    END CASE;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 1. Preview financial impact before confirming any single/batch selection
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.preview_classification_impact(
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_is_service boolean := false;
  v_is_global boolean := false;
  v_user_companies uuid[] := '{}';

  v_client_count bigint := 0;
  v_div_pending bigint := 0;
  v_div_locked bigint := 0;
  v_div_manual bigint := 0;
  v_div_gross numeric := 0;
  v_div_cur_tax numeric := 0;
  v_div_proj_tax numeric := 0;

  v_int_pending bigint := 0;
  v_int_locked bigint := 0;
  v_int_manual bigint := 0;
  v_int_gross numeric := 0;
  v_int_cur_tax numeric := 0;
  v_int_proj_tax numeric := 0;

  v_mf_pending bigint := 0;
  v_mf_locked bigint := 0;
  v_mf_manual bigint := 0;
  v_mf_gross numeric := 0;
  v_mf_cur_tax numeric := 0;
  v_mf_proj_tax numeric := 0;
BEGIN
  v_is_service := session_user = 'postgres'
    OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR COALESCE((NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'), '') = 'service_role';

  IF NOT v_is_service THEN
    IF v_uid IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = v_uid
        AND role IN (
          'admin'::public.app_role,
          'supervisor'::public.app_role,
          'checker'::public.app_role,
          'approver'::public.app_role,
          'operator'::public.app_role,
          'auditor'::public.app_role
        )
    ) THEN
      RAISE EXCEPTION 'Unauthorized: Classification review access required' USING ERRCODE = '42501';
    END IF;

    v_is_global := EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = v_uid
        AND role IN ('admin'::public.app_role, 'supervisor'::public.app_role, 'auditor'::public.app_role)
    );

    IF NOT v_is_global THEN
      SELECT COALESCE(array_agg(company_id), '{}')
      INTO v_user_companies
      FROM public.user_company_access
      WHERE user_id = v_uid;
    END IF;
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object(
      'client_count', 0,
      'pending_payables_count', 0,
      'locked_paid_payables_count', 0,
      'manual_tax_preserved_count', 0,
      'total_gross_npr', 0,
      'current_tax_npr', 0,
      'projected_tax_npr', 0,
      'tax_delta_npr', 0,
      'by_table', jsonb_build_object()
    );
  END IF;

  CREATE TEMP TABLE _preview_targets (
    client_id uuid PRIMARY KEY,
    classification text NOT NULL
  ) ON COMMIT DROP;

  INSERT INTO _preview_targets (client_id, classification)
  SELECT DISTINCT ON (item.client_id) item.client_id, item.classification
  FROM jsonb_to_recordset(p_items) AS item(client_id uuid, classification text)
  JOIN public.clients c ON c.id = item.client_id
  WHERE item.client_id IS NOT NULL
    AND item.classification IN ('NATURAL_PERSON', 'PUBLIC_LEGAL_PERSON', 'COMPANY_INSTITUTION', 'TAX_EXEMPT')
    AND (
      v_is_service
      OR v_is_global
      OR (cardinality(v_user_companies) > 0 AND c.company_id = ANY(v_user_companies))
      OR NOT EXISTS (SELECT 1 FROM public.user_company_access WHERE user_id = v_uid)
    );

  SELECT COUNT(*) INTO v_client_count FROM _preview_targets;

  -- Dividend payables impact
  SELECT
    COUNT(*) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'),
    COUNT(*) FILTER (WHERE p.payment_status IS NOT NULL AND p.payment_status::text <> 'Pending'),
    COUNT(*) FILTER (WHERE (p.payment_status IS NULL OR p.payment_status::text = 'Pending') AND COALESCE(p.is_tax_manual, false)),
    COALESCE(SUM(COALESCE(p.gross_dividend, 0)) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0),
    COALESCE(SUM(COALESCE(p.tax_amount, 0)) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0),
    COALESCE(SUM(
      CASE
        WHEN COALESCE(p.is_tax_manual, false) THEN COALESCE(p.tax_amount, 0)
        ELSE round(COALESCE(p.gross_dividend, 0) * COALESCE(r.tax_rate, 0), 2)
      END
    ) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0)
  INTO v_div_pending, v_div_locked, v_div_manual, v_div_gross, v_div_cur_tax, v_div_proj_tax
  FROM public.dividend_payables p
  JOIN _preview_targets t ON t.client_id = p.client_id
  LEFT JOIN public.payable_tax_rules r
    ON r.payable_category = 'DIVIDEND'
   AND r.payee_classification = t.classification
   AND r.is_active = true;

  -- Interest payables impact
  SELECT
    COUNT(*) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'),
    COUNT(*) FILTER (WHERE p.payment_status IS NOT NULL AND p.payment_status::text <> 'Pending'),
    COUNT(*) FILTER (WHERE (p.payment_status IS NULL OR p.payment_status::text = 'Pending') AND COALESCE(p.is_tax_manual, false)),
    COALESCE(SUM(COALESCE(p.gross_interest, 0)) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0),
    COALESCE(SUM(COALESCE(p.tax_amount, 0)) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0),
    COALESCE(SUM(
      CASE
        WHEN COALESCE(p.is_tax_manual, false) THEN COALESCE(p.tax_amount, 0)
        ELSE round(COALESCE(p.gross_interest, 0) * COALESCE(r.tax_rate, 0), 2)
      END
    ) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0)
  INTO v_int_pending, v_int_locked, v_int_manual, v_int_gross, v_int_cur_tax, v_int_proj_tax
  FROM public.interest_payables p
  JOIN _preview_targets t ON t.client_id = p.client_id
  LEFT JOIN public.payable_tax_rules r
    ON r.payable_category = 'INTEREST'
   AND r.payee_classification = t.classification
   AND r.is_active = true;

  -- Mutual fund payables impact
  SELECT
    COUNT(*) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'),
    COUNT(*) FILTER (WHERE p.payment_status IS NOT NULL AND p.payment_status::text <> 'Pending'),
    COUNT(*) FILTER (WHERE (p.payment_status IS NULL OR p.payment_status::text = 'Pending') AND COALESCE(p.is_tax_manual, false)),
    COALESCE(SUM(COALESCE(p.gross_dividend, 0)) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0),
    COALESCE(SUM(COALESCE(p.tax_amount, 0)) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0),
    COALESCE(SUM(
      CASE
        WHEN COALESCE(p.is_tax_manual, false) THEN COALESCE(p.tax_amount, 0)
        ELSE round(COALESCE(p.gross_dividend, 0) * COALESCE(r.tax_rate, 0), 2)
      END
    ) FILTER (WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0)
  INTO v_mf_pending, v_mf_locked, v_mf_manual, v_mf_gross, v_mf_cur_tax, v_mf_proj_tax
  FROM public.mutual_fund_payables p
  JOIN _preview_targets t ON t.client_id = p.client_id
  LEFT JOIN public.payable_tax_rules r
    ON r.payable_category = 'MUTUAL_FUND'
   AND r.payee_classification = t.classification
   AND r.is_active = true;

  RETURN jsonb_build_object(
    'client_count', v_client_count,
    'pending_payables_count', v_div_pending + v_int_pending + v_mf_pending,
    'locked_paid_payables_count', v_div_locked + v_int_locked + v_mf_locked,
    'manual_tax_preserved_count', v_div_manual + v_int_manual + v_mf_manual,
    'total_gross_npr', round(v_div_gross + v_int_gross + v_mf_gross, 2),
    'current_tax_npr', round(v_div_cur_tax + v_int_cur_tax + v_mf_cur_tax, 2),
    'projected_tax_npr', round(v_div_proj_tax + v_int_proj_tax + v_mf_proj_tax, 2),
    'tax_delta_npr', round((v_div_proj_tax + v_int_proj_tax + v_mf_proj_tax) - (v_div_cur_tax + v_int_cur_tax + v_mf_cur_tax), 2),
    'by_table', jsonb_build_object(
      'dividend', jsonb_build_object(
        'pending', v_div_pending,
        'locked', v_div_locked,
        'gross', round(v_div_gross, 2),
        'current_tax', round(v_div_cur_tax, 2),
        'projected_tax', round(v_div_proj_tax, 2)
      ),
      'interest', jsonb_build_object(
        'pending', v_int_pending,
        'locked', v_int_locked,
        'gross', round(v_int_gross, 2),
        'current_tax', round(v_int_cur_tax, 2),
        'projected_tax', round(v_int_proj_tax, 2)
      ),
      'mutual_fund', jsonb_build_object(
        'pending', v_mf_pending,
        'locked', v_mf_locked,
        'gross', round(v_mf_gross, 2),
        'current_tax', round(v_mf_cur_tax, 2),
        'projected_tax', round(v_mf_proj_tax, 2)
      )
    )
  );
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 2. Atomic batch confirmation RPC (single transaction, canonical holder_type)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bulk_confirm_client_classifications(
  p_items jsonb,
  p_confirmed_by uuid DEFAULT NULL,
  p_batch_id uuid DEFAULT NULL,
  p_source text DEFAULT 'manual_review'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_actor uuid := COALESCE(p_confirmed_by, auth.uid(), '00000000-0000-0000-0000-000000000001'::uuid);
  v_batch_id uuid := COALESCE(p_batch_id, gen_random_uuid());
  v_now timestamptz := now();
  v_source text := COALESCE(NULLIF(btrim(p_source), ''), 'manual_review');
  v_is_service boolean := false;
  v_is_global boolean := false;
  v_user_companies uuid[] := '{}';

  v_invalid_count bigint := 0;
  v_clients_confirmed bigint := 0;
  v_div_updated bigint := 0;
  v_int_updated bigint := 0;
  v_mf_updated bigint := 0;
  v_locked_paid bigint := 0;
  v_tax_before numeric := 0;
  v_tax_after numeric := 0;
BEGIN
  PERFORM set_config('statement_timeout', '60s', true);

  v_is_service := session_user = 'postgres'
    OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR COALESCE((NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'), '') = 'service_role';

  IF NOT v_is_service THEN
    IF v_uid IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = v_uid
        AND role IN (
          'admin'::public.app_role,
          'supervisor'::public.app_role,
          'checker'::public.app_role,
          'approver'::public.app_role,
          'operator'::public.app_role
        )
    ) THEN
      RAISE EXCEPTION 'Unauthorized: Cannot modify payee classifications' USING ERRCODE = '42501';
    END IF;

    v_is_global := EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = v_uid
        AND role IN ('admin'::public.app_role, 'supervisor'::public.app_role)
    );

    IF NOT v_is_global THEN
      SELECT COALESCE(array_agg(company_id), '{}')
      INTO v_user_companies
      FROM public.user_company_access
      WHERE user_id = v_uid;
    END IF;
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Classification confirmation batch cannot be empty.' USING ERRCODE = '22023';
  END IF;

  CREATE TEMP TABLE _batch_confirm (
    client_id uuid PRIMARY KEY,
    new_classification text NOT NULL,
    new_segment text,
    explicit_holder_type text,
    rule_version text NOT NULL,
    evidence jsonb NOT NULL,
    company_id uuid,
    full_name text,
    prev_classification text,
    prev_segment text,
    prev_status text,
    prev_holder_type text,
    prev_source text,
    new_holder_type public.holder_type
  ) ON COMMIT DROP;

  -- Validate payload shape strictly
  SELECT COUNT(*)
  INTO v_invalid_count
  FROM jsonb_to_recordset(p_items) AS x(
    client_id uuid,
    classification text,
    segment text
  )
  WHERE x.client_id IS NULL
     OR x.classification NOT IN ('NATURAL_PERSON', 'PUBLIC_LEGAL_PERSON', 'COMPANY_INSTITUTION', 'TAX_EXEMPT')
     OR (NULLIF(btrim(COALESCE(x.segment, '')), '') IS NOT NULL
         AND upper(btrim(x.segment)) NOT IN ('PROMOTER', 'LOCAL', 'EMPLOYEE', 'PUBLIC'));

  IF v_invalid_count > 0 THEN
    RAISE EXCEPTION 'Invalid classification or segment value in confirmation batch.' USING ERRCODE = '22023';
  END IF;

  WITH dedup AS (
    SELECT DISTINCT ON (item.client_id)
      item.client_id,
      item.classification,
      item.segment,
      item.holder_type,
      item.rule_version,
      item.evidence
    FROM jsonb_to_recordset(p_items) AS item(
      client_id uuid,
      classification text,
      segment text,
      holder_type text,
      rule_version text,
      evidence jsonb
    )
    ORDER BY item.client_id
  )
  INSERT INTO _batch_confirm (
    client_id,
    new_classification,
    new_segment,
    explicit_holder_type,
    rule_version,
    evidence,
    company_id,
    full_name,
    prev_classification,
    prev_segment,
    prev_status,
    prev_holder_type,
    prev_source,
    new_holder_type
  )
  SELECT
    c.id,
    d.classification,
    NULLIF(upper(btrim(COALESCE(d.segment, ''))), ''),
    NULLIF(btrim(COALESCE(d.holder_type, '')), ''),
    COALESCE(NULLIF(btrim(COALESCE(d.rule_version, '')), ''), '2083.1'),
    COALESCE(d.evidence, '{}'::jsonb),
    c.company_id,
    c.full_name,
    c.payee_classification,
    c.payee_segment,
    c.classification_status,
    c.holder_type::text,
    c.classification_source,
    public._resolve_canonical_holder_type(
      d.classification,
      NULLIF(upper(btrim(COALESCE(d.segment, ''))), ''),
      c.full_name,
      d.holder_type
    )
  FROM dedup d
  JOIN public.clients c ON c.id = d.client_id
  WHERE
    v_is_service
    OR v_is_global
    OR (cardinality(v_user_companies) > 0 AND c.company_id = ANY(v_user_companies))
    OR NOT EXISTS (SELECT 1 FROM public.user_company_access WHERE user_id = v_uid)
  FOR UPDATE OF c;

  SELECT COUNT(*) INTO v_clients_confirmed FROM _batch_confirm;
  IF v_clients_confirmed = 0 THEN
    RAISE EXCEPTION 'No accessible client records matched this confirmation batch.' USING ERRCODE = '42501';
  END IF;

  -- Measure pre-commit pending tax & locked rows
  SELECT
    COALESCE(
      (SELECT SUM(COALESCE(p.tax_amount, 0)) FROM public.dividend_payables p JOIN _batch_confirm t ON t.client_id = p.client_id WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0
    ) +
    COALESCE(
      (SELECT SUM(COALESCE(p.tax_amount, 0)) FROM public.interest_payables p JOIN _batch_confirm t ON t.client_id = p.client_id WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0
    ) +
    COALESCE(
      (SELECT SUM(COALESCE(p.tax_amount, 0)) FROM public.mutual_fund_payables p JOIN _batch_confirm t ON t.client_id = p.client_id WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0
    ),
    (
      (SELECT COUNT(*) FROM public.dividend_payables p JOIN _batch_confirm t ON t.client_id = p.client_id WHERE p.payment_status IS NOT NULL AND p.payment_status::text <> 'Pending') +
      (SELECT COUNT(*) FROM public.interest_payables p JOIN _batch_confirm t ON t.client_id = p.client_id WHERE p.payment_status IS NOT NULL AND p.payment_status::text <> 'Pending') +
      (SELECT COUNT(*) FROM public.mutual_fund_payables p JOIN _batch_confirm t ON t.client_id = p.client_id WHERE p.payment_status IS NOT NULL AND p.payment_status::text <> 'Pending')
    )
  INTO v_tax_before, v_locked_paid;

  -- Update client master records
  UPDATE public.clients c
  SET
    payee_classification = t.new_classification,
    payee_segment = t.new_segment,
    holder_type = t.new_holder_type,
    classification_status = 'CONFIRMED',
    classification_source = v_source,
    classification_rule_version = t.rule_version,
    classified_at = v_now,
    classification_evidence = t.evidence || jsonb_build_object('batch_id', v_batch_id::text)
  FROM _batch_confirm t
  WHERE c.id = t.client_id;

  -- Append immutable history rows (preserving exact previous state for rollback safety)
  INSERT INTO public.classification_decision_history (
    client_id,
    company_id,
    previous_classification,
    new_classification,
    previous_segment,
    new_segment,
    classification_source,
    rule_version,
    evidence_hash,
    evidence,
    confirmed_by,
    created_at
  )
  SELECT
    t.client_id,
    t.company_id,
    t.prev_classification,
    t.new_classification,
    t.prev_segment,
    t.new_segment,
    v_source,
    t.rule_version,
    encode(sha256(convert_to(t.evidence::text, 'UTF8')), 'hex'),
    t.evidence || jsonb_build_object(
      'batch_id', v_batch_id::text,
      'previous_status', t.prev_status,
      'previous_holder_type', t.prev_holder_type,
      'previous_source', t.prev_source,
      'new_holder_type', t.new_holder_type::text
    ),
    v_actor,
    v_now
  FROM _batch_confirm t;

  -- Set-based payable synchronization (Pending / NULL rows only; Paid/Settled remain locked)
  -- Setting tds_rate = NULL & tax_rate = rule rate ensures apply_payable_classification_and_tax
  -- AND calc_*_payable_safe agree across 0% / 5% / 6% / 15% rules and preserve is_tax_manual rows.
  UPDATE public.dividend_payables p
  SET
    payee_classification = t.new_classification,
    payee_segment = t.new_segment,
    classification_status = 'CONFIRMED',
    tax_rate = CASE WHEN COALESCE(p.is_tax_manual, false) THEN p.tax_rate ELSE r.tax_rate END,
    tds_rate = CASE WHEN COALESCE(p.is_tax_manual, false) THEN p.tds_rate ELSE NULL END
  FROM _batch_confirm t
  LEFT JOIN public.payable_tax_rules r
    ON r.payable_category = 'DIVIDEND'
   AND r.payee_classification = t.new_classification
   AND r.is_active = true
  WHERE p.client_id = t.client_id
    AND (p.payment_status IS NULL OR p.payment_status::text = 'Pending');
  GET DIAGNOSTICS v_div_updated = ROW_COUNT;

  UPDATE public.interest_payables p
  SET
    payee_classification = t.new_classification,
    payee_segment = t.new_segment,
    classification_status = 'CONFIRMED',
    tax_rate = CASE WHEN COALESCE(p.is_tax_manual, false) THEN p.tax_rate ELSE r.tax_rate END,
    tds_rate = CASE WHEN COALESCE(p.is_tax_manual, false) THEN p.tds_rate ELSE NULL END
  FROM _batch_confirm t
  LEFT JOIN public.payable_tax_rules r
    ON r.payable_category = 'INTEREST'
   AND r.payee_classification = t.new_classification
   AND r.is_active = true
  WHERE p.client_id = t.client_id
    AND (p.payment_status IS NULL OR p.payment_status::text = 'Pending');
  GET DIAGNOSTICS v_int_updated = ROW_COUNT;

  UPDATE public.mutual_fund_payables p
  SET
    payee_classification = t.new_classification,
    payee_segment = t.new_segment,
    classification_status = 'CONFIRMED',
    tax_rate = CASE WHEN COALESCE(p.is_tax_manual, false) THEN p.tax_rate ELSE r.tax_rate END,
    tds_rate = CASE WHEN COALESCE(p.is_tax_manual, false) THEN p.tds_rate ELSE NULL END
  FROM _batch_confirm t
  LEFT JOIN public.payable_tax_rules r
    ON r.payable_category = 'MUTUAL_FUND'
   AND r.payee_classification = t.new_classification
   AND r.is_active = true
  WHERE p.client_id = t.client_id
    AND (p.payment_status IS NULL OR p.payment_status::text = 'Pending');
  GET DIAGNOSTICS v_mf_updated = ROW_COUNT;

  SELECT
    COALESCE(
      (SELECT SUM(COALESCE(p.tax_amount, 0)) FROM public.dividend_payables p JOIN _batch_confirm t ON t.client_id = p.client_id WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0
    ) +
    COALESCE(
      (SELECT SUM(COALESCE(p.tax_amount, 0)) FROM public.interest_payables p JOIN _batch_confirm t ON t.client_id = p.client_id WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0
    ) +
    COALESCE(
      (SELECT SUM(COALESCE(p.tax_amount, 0)) FROM public.mutual_fund_payables p JOIN _batch_confirm t ON t.client_id = p.client_id WHERE p.payment_status IS NULL OR p.payment_status::text = 'Pending'), 0
    )
  INTO v_tax_after;

  RETURN jsonb_build_object(
    'ok', true,
    'batch_id', v_batch_id,
    'clients_confirmed', v_clients_confirmed,
    'payables_recomputed', v_div_updated + v_int_updated + v_mf_updated,
    'locked_paid_skipped', v_locked_paid,
    'tax_before_npr', round(v_tax_before, 2),
    'tax_after_npr', round(v_tax_after, 2),
    'tax_delta_npr', round(v_tax_after - v_tax_before, 2)
  );
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 3. Append-only audited batch rollback RPC (safe while payables remain Pending)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rollback_classification_batch(
  p_batch_id uuid,
  p_rolled_back_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_actor uuid := COALESCE(p_rolled_back_by, auth.uid(), '00000000-0000-0000-0000-000000000001'::uuid);
  v_now timestamptz := now();
  v_is_service boolean := false;
  v_is_global boolean := false;
  v_user_companies uuid[] := '{}';
  v_count bigint := 0;
  v_stale_count bigint := 0;
  v_settled_count bigint := 0;
  v_div_reverted bigint := 0;
  v_int_reverted bigint := 0;
  v_mf_reverted bigint := 0;
BEGIN
  v_is_service := session_user = 'postgres'
    OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR COALESCE((NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'), '') = 'service_role';

  IF NOT v_is_service THEN
    IF v_uid IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = v_uid
        AND role IN (
          'admin'::public.app_role,
          'supervisor'::public.app_role,
          'checker'::public.app_role,
          'approver'::public.app_role
        )
    ) THEN
      RAISE EXCEPTION 'Unauthorized: Admin, Supervisor, Checker, or Approver privileges required to roll back a classification batch' USING ERRCODE = '42501';
    END IF;

    v_is_global := EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = v_uid
        AND role IN ('admin'::public.app_role, 'supervisor'::public.app_role)
    );

    IF NOT v_is_global THEN
      SELECT COALESCE(array_agg(company_id), '{}')
      INTO v_user_companies
      FROM public.user_company_access
      WHERE user_id = v_uid;
    END IF;
  END IF;

  IF p_batch_id IS NULL THEN
    RAISE EXCEPTION 'Batch ID is required for rollback.' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.classification_decision_history h
    WHERE h.evidence ->> 'rolled_back_batch_id' = p_batch_id::text
  ) THEN
    RAISE EXCEPTION 'Batch % has already been rolled back.', p_batch_id USING ERRCODE = 'P0001';
  END IF;

  CREATE TEMP TABLE _rollback_targets (
    client_id uuid PRIMARY KEY,
    company_id uuid,
    prev_classification text,
    prev_segment text,
    prev_status text,
    prev_holder_type text,
    prev_source text,
    decided_at timestamptz
  ) ON COMMIT DROP;

  WITH latest_hist AS (
    SELECT DISTINCT ON (h.client_id)
      h.client_id,
      h.company_id,
      COALESCE(NULLIF(btrim(h.previous_classification), ''), 'UNCLASSIFIED') AS prev_classification,
      h.previous_segment AS prev_segment,
      COALESCE(
        NULLIF(btrim(h.evidence ->> 'previous_status'), ''),
        CASE
          WHEN COALESCE(NULLIF(btrim(h.previous_classification), ''), 'UNCLASSIFIED') = 'UNCLASSIFIED'
            THEN 'REVIEW_REQUIRED'
          ELSE 'AUTO_CLASSIFIED'
        END
      ) AS prev_status,
      NULLIF(btrim(h.evidence ->> 'previous_holder_type'), '') AS prev_holder_type,
      NULLIF(btrim(h.evidence ->> 'previous_source'), '') AS prev_source,
      h.created_at AS decided_at
    FROM public.classification_decision_history h
    WHERE h.evidence ->> 'batch_id' = p_batch_id::text
    ORDER BY h.client_id, h.created_at DESC
  )
  INSERT INTO _rollback_targets (
    client_id,
    company_id,
    prev_classification,
    prev_segment,
    prev_status,
    prev_holder_type,
    prev_source,
    decided_at
  )
  SELECT
    lh.client_id,
    lh.company_id,
    lh.prev_classification,
    lh.prev_segment,
    lh.prev_status,
    lh.prev_holder_type,
    lh.prev_source,
    lh.decided_at
  FROM latest_hist lh
  JOIN public.clients c ON c.id = lh.client_id
  WHERE
    v_is_service
    OR v_is_global
    OR (cardinality(v_user_companies) > 0 AND c.company_id = ANY(v_user_companies))
    OR NOT EXISTS (SELECT 1 FROM public.user_company_access WHERE user_id = v_uid)
  FOR UPDATE OF c;

  SELECT COUNT(*) INTO v_count FROM _rollback_targets;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'No accessible classification batch found for ID %.', p_batch_id USING ERRCODE = 'P0001';
  END IF;

  -- Abort if any client was modified by a newer classification decision after this batch
  SELECT COUNT(*)
  INTO v_stale_count
  FROM _rollback_targets t
  WHERE EXISTS (
    SELECT 1 FROM public.classification_decision_history newer
    WHERE newer.client_id = t.client_id
      AND newer.created_at > t.decided_at
  );

  IF v_stale_count > 0 THEN
    RAISE EXCEPTION 'Cannot roll back batch %: % client(s) have newer classification decisions.', p_batch_id, v_stale_count
      USING ERRCODE = 'P0001';
  END IF;

  -- Abort if any payable linked to these clients is non-Pending (Paid / Processing / Partial)
  SELECT (
    (SELECT COUNT(*) FROM public.dividend_payables p JOIN _rollback_targets t ON t.client_id = p.client_id WHERE p.payment_status IS NOT NULL AND p.payment_status::text <> 'Pending') +
    (SELECT COUNT(*) FROM public.interest_payables p JOIN _rollback_targets t ON t.client_id = p.client_id WHERE p.payment_status IS NOT NULL AND p.payment_status::text <> 'Pending') +
    (SELECT COUNT(*) FROM public.mutual_fund_payables p JOIN _rollback_targets t ON t.client_id = p.client_id WHERE p.payment_status IS NOT NULL AND p.payment_status::text <> 'Pending')
  ) INTO v_settled_count;

  IF v_settled_count > 0 THEN
    RAISE EXCEPTION 'Cannot roll back batch %: % payable(s) have already entered settlement or been paid.', p_batch_id, v_settled_count
      USING ERRCODE = 'P0001';
  END IF;

  -- Restore clients to exact pre-batch state
  UPDATE public.clients c
  SET
    payee_classification = t.prev_classification,
    payee_segment = t.prev_segment,
    holder_type = CASE
      WHEN t.prev_holder_type IS NOT NULL THEN t.prev_holder_type::public.holder_type
      ELSE NULL
    END,
    classification_status = t.prev_status,
    classification_source = COALESCE(t.prev_source, 'batch_rollback'),
    classification_rule_version = 'ROLLBACK-1.0',
    classified_at = v_now,
    classification_evidence = jsonb_build_object('rolled_back_batch_id', p_batch_id::text)
  FROM _rollback_targets t
  WHERE c.id = t.client_id;

  -- Append immutable rollback entries to classification_decision_history
  INSERT INTO public.classification_decision_history (
    client_id,
    company_id,
    previous_classification,
    new_classification,
    previous_segment,
    new_segment,
    classification_source,
    rule_version,
    evidence_hash,
    evidence,
    confirmed_by,
    created_at
  )
  SELECT
    t.client_id,
    t.company_id,
    c_hist.new_classification,
    t.prev_classification,
    c_hist.new_segment,
    t.prev_segment,
    'batch_rollback',
    'ROLLBACK-1.0',
    encode(sha256(convert_to(jsonb_build_object('rolled_back_batch_id', p_batch_id::text)::text, 'UTF8')), 'hex'),
    jsonb_build_object('rolled_back_batch_id', p_batch_id::text),
    v_actor,
    v_now
  FROM _rollback_targets t
  JOIN LATERAL (
    SELECT h.new_classification, h.new_segment
    FROM public.classification_decision_history h
    WHERE h.client_id = t.client_id
      AND h.evidence ->> 'batch_id' = p_batch_id::text
    ORDER BY h.created_at DESC
    LIMIT 1
  ) c_hist ON true;

  -- Restore pending payables back to prior classification & recompute tax (0 if UNCLASSIFIED)
  UPDATE public.dividend_payables p
  SET
    payee_classification = t.prev_classification,
    payee_segment = t.prev_segment,
    classification_status = t.prev_status,
    tax_rate = CASE
      WHEN COALESCE(p.is_tax_manual, false) THEN p.tax_rate
      WHEN t.prev_classification = 'UNCLASSIFIED' THEN NULL
      ELSE r.tax_rate
    END,
    tds_rate = CASE WHEN COALESCE(p.is_tax_manual, false) THEN p.tds_rate ELSE NULL END
  FROM _rollback_targets t
  LEFT JOIN public.payable_tax_rules r
    ON r.payable_category = 'DIVIDEND'
   AND r.payee_classification = t.prev_classification
   AND r.is_active = true
  WHERE p.client_id = t.client_id
    AND (p.payment_status IS NULL OR p.payment_status::text = 'Pending');
  GET DIAGNOSTICS v_div_reverted = ROW_COUNT;

  UPDATE public.interest_payables p
  SET
    payee_classification = t.prev_classification,
    payee_segment = t.prev_segment,
    classification_status = t.prev_status,
    tax_rate = CASE
      WHEN COALESCE(p.is_tax_manual, false) THEN p.tax_rate
      WHEN t.prev_classification = 'UNCLASSIFIED' THEN NULL
      ELSE r.tax_rate
    END,
    tds_rate = CASE WHEN COALESCE(p.is_tax_manual, false) THEN p.tds_rate ELSE NULL END
  FROM _rollback_targets t
  LEFT JOIN public.payable_tax_rules r
    ON r.payable_category = 'INTEREST'
   AND r.payee_classification = t.prev_classification
   AND r.is_active = true
  WHERE p.client_id = t.client_id
    AND (p.payment_status IS NULL OR p.payment_status::text = 'Pending');
  GET DIAGNOSTICS v_int_reverted = ROW_COUNT;

  UPDATE public.mutual_fund_payables p
  SET
    payee_classification = t.prev_classification,
    payee_segment = t.prev_segment,
    classification_status = t.prev_status,
    tax_rate = CASE
      WHEN COALESCE(p.is_tax_manual, false) THEN p.tax_rate
      WHEN t.prev_classification = 'UNCLASSIFIED' THEN NULL
      ELSE r.tax_rate
    END,
    tds_rate = CASE WHEN COALESCE(p.is_tax_manual, false) THEN p.tds_rate ELSE NULL END
  FROM _rollback_targets t
  LEFT JOIN public.payable_tax_rules r
    ON r.payable_category = 'MUTUAL_FUND'
   AND r.payee_classification = t.prev_classification
   AND r.is_active = true
  WHERE p.client_id = t.client_id
    AND (p.payment_status IS NULL OR p.payment_status::text = 'Pending');
  GET DIAGNOSTICS v_mf_reverted = ROW_COUNT;

  RETURN jsonb_build_object(
    'ok', true,
    'rolled_back_batch_id', p_batch_id,
    'clients_reverted', v_count,
    'payables_reverted', v_div_reverted + v_int_reverted + v_mf_reverted
  );
END;
$fn$;

-- Least-privilege execution grants
REVOKE ALL ON FUNCTION public._resolve_canonical_holder_type(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._resolve_canonical_holder_type(text, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.preview_classification_impact(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_classification_impact(jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.bulk_confirm_client_classifications(jsonb, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_confirm_client_classifications(jsonb, uuid, uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.rollback_classification_batch(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rollback_classification_batch(uuid, uuid) TO authenticated, service_role;
