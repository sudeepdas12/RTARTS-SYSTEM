-- =============================================================================
-- Migration: Fast InitPlan Tenant RLS Helpers & Mutual Fund Pagination Indexes
-- =============================================================================
-- Root cause: Calling has_company_access(auth.uid(), company_id) in RLS policies
-- forces Postgres to evaluate a correlated SECURITY DEFINER function per row
-- (e.g. 30,757+ times on mutual_fund_payables SELECT / COUNT(*)), triggering
-- PostgREST statement_timeout (57014) at >8s. Splitting into parameterless-per-row
-- InitPlan helpers evaluates role & company grants ONCE per SQL statement.

CREATE OR REPLACE FUNCTION public.has_global_company_access(_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    _user_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.user_roles ur
      WHERE ur.user_id = _user_id
        AND ur.role = ANY (ARRAY[
          'admin'::public.app_role,
          'supervisor'::public.app_role,
          'auditor'::public.app_role,
          'report_viewer'::public.app_role,
          'read_only'::public.app_role
        ])
    ),
    false
  );
$$;

CREATE OR REPLACE FUNCTION public.get_authorized_company_ids(_user_id uuid DEFAULT auth.uid())
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT c.id
  FROM public.companies c
  WHERE _user_id IS NOT NULL
    AND c.created_by = _user_id
  UNION
  SELECT uca.company_id
  FROM public.user_company_access uca
  WHERE _user_id IS NOT NULL
    AND uca.user_id = _user_id;
$$;

REVOKE ALL ON FUNCTION public.has_global_company_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_global_company_access(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_authorized_company_ids(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_authorized_company_ids(uuid) TO authenticated, service_role;

-- Update SELECT policies on high-volume tenant tables so Postgres lifts access checks to InitPlan (1 execution per query)
DROP POLICY IF EXISTS "companies_read" ON public.companies;
CREATE POLICY "companies_read" ON public.companies
FOR SELECT TO authenticated
USING (
  (SELECT public.has_global_company_access((SELECT auth.uid())))
  OR id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
);

DROP POLICY IF EXISTS "clients_read" ON public.clients;
CREATE POLICY "clients_read" ON public.clients
FOR SELECT TO authenticated
USING (
  (
    company_id IS NOT NULL
    AND (
      (SELECT public.has_global_company_access((SELECT auth.uid())))
      OR company_id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
    )
  )
  OR (
    company_id IS NULL
    AND (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
      'admin'::public.app_role,
      'supervisor'::public.app_role,
      'auditor'::public.app_role
    ]))
  )
);

DROP POLICY IF EXISTS "dp_read" ON public.dividend_payables;
CREATE POLICY "dp_read" ON public.dividend_payables
FOR SELECT TO authenticated
USING (
  company_id IS NOT NULL
  AND (
    (SELECT public.has_global_company_access((SELECT auth.uid())))
    OR company_id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
  )
);

DROP POLICY IF EXISTS "ip_read" ON public.interest_payables;
CREATE POLICY "ip_read" ON public.interest_payables
FOR SELECT TO authenticated
USING (
  company_id IS NOT NULL
  AND (
    (SELECT public.has_global_company_access((SELECT auth.uid())))
    OR company_id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
  )
);

DROP POLICY IF EXISTS "mfp_read" ON public.mutual_fund_payables;
CREATE POLICY "mfp_read" ON public.mutual_fund_payables
FOR SELECT TO authenticated
USING (
  company_id IS NOT NULL
  AND (
    (SELECT public.has_global_company_access((SELECT auth.uid())))
    OR company_id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
  )
);

DROP POLICY IF EXISTS "pay_read" ON public.payments;
CREATE POLICY "pay_read" ON public.payments
FOR SELECT TO authenticated
USING (
  CASE
    WHEN company_id IS NULL THEN (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
      'admin'::public.app_role,
      'supervisor'::public.app_role,
      'auditor'::public.app_role
    ]))
    ELSE (
      (SELECT public.has_global_company_access((SELECT auth.uid())))
      OR company_id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
    )
  END
);

DROP POLICY IF EXISTS "pb_read" ON public.payment_batches;
CREATE POLICY "pb_read" ON public.payment_batches
FOR SELECT TO authenticated
USING (
  CASE
    WHEN company_id IS NULL THEN (
      (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
        'admin'::public.app_role,
        'supervisor'::public.app_role,
        'auditor'::public.app_role
      ]))
      OR (
        (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
          'finance_operator'::public.app_role,
          'approver'::public.app_role,
          'report_viewer'::public.app_role,
          'operator'::public.app_role,
          'checker'::public.app_role
        ]))
        AND NOT EXISTS (
          SELECT 1
          FROM public.payments p
          WHERE p.batch_id = payment_batches.id
            AND p.company_id IS NOT NULL
            AND p.company_id NOT IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
        )
      )
    )
    ELSE (
      (SELECT public.has_global_company_access((SELECT auth.uid())))
      OR company_id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
    )
  END
);

DROP POLICY IF EXISTS "rr_select" ON public.reconciliation_results;
CREATE POLICY "rr_select" ON public.reconciliation_results
FOR SELECT TO authenticated
USING (
  (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
    'admin'::public.app_role,
    'supervisor'::public.app_role,
    'auditor'::public.app_role,
    'reconciliation_officer'::public.app_role,
    'finance_operator'::public.app_role,
    'checker'::public.app_role,
    'approver'::public.app_role,
    'maker'::public.app_role,
    'operator'::public.app_role,
    'report_viewer'::public.app_role,
    'read_only'::public.app_role
  ]))
  AND CASE
    WHEN company_id IS NULL THEN (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
      'admin'::public.app_role,
      'supervisor'::public.app_role,
      'auditor'::public.app_role
    ]))
    ELSE (
      (SELECT public.has_global_company_access((SELECT auth.uid())))
      OR company_id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
    )
  END
);

-- Composite pagination indexes for instant sorted listing across all schemes
CREATE INDEX IF NOT EXISTS idx_mf_payables_created_id
  ON public.mutual_fund_payables (created_at DESC, id ASC);

CREATE INDEX IF NOT EXISTS idx_mf_payables_comp_id
  ON public.mutual_fund_payables (company_id, id ASC);

CREATE INDEX IF NOT EXISTS idx_dp_payables_created_id
  ON public.dividend_payables (created_at DESC, id ASC);
