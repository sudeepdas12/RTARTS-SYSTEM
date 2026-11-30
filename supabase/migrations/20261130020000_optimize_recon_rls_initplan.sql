-- =============================================================================
-- Migration: Fast InitPlan RLS & Composite Index for Reconciliation Workbench
-- =============================================================================
-- Root cause: bst_read, bsi_read, re_read, rpl_select, recon_runs_read, and
-- rva_read evaluated has_company_access(auth.uid(), company_id) per row.
-- For non-admin roles (e.g. supervisor/checker loading All Companies ledger),
-- Postgres triggered statement_timeout (57014) at >8s over 50k+ statement rows.
-- Switching to InitPlan helpers (has_global_company_access / get_authorized_company_ids)
-- evaluates role and tenant grants once per query, plus composite sorting index
-- avoids sorting full bank_statement_transactions scans.

DROP POLICY IF EXISTS "bsi_read" ON public.bank_statement_imports;
CREATE POLICY "bsi_read" ON public.bank_statement_imports
FOR SELECT TO authenticated
USING (
  (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
    'admin'::public.app_role,
    'supervisor'::public.app_role,
    'finance_operator'::public.app_role,
    'reconciliation_officer'::public.app_role,
    'auditor'::public.app_role,
    'report_viewer'::public.app_role
  ]))
  AND (
    (SELECT public.has_global_company_access((SELECT auth.uid())))
    OR company_id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
  )
);

DROP POLICY IF EXISTS "bst_read" ON public.bank_statement_transactions;
CREATE POLICY "bst_read" ON public.bank_statement_transactions
FOR SELECT TO authenticated
USING (
  (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
    'admin'::public.app_role,
    'supervisor'::public.app_role,
    'finance_operator'::public.app_role,
    'reconciliation_officer'::public.app_role,
    'auditor'::public.app_role,
    'report_viewer'::public.app_role,
    'checker'::public.app_role,
    'approver'::public.app_role,
    'maker'::public.app_role,
    'operator'::public.app_role
  ]))
  AND (
    (SELECT public.has_global_company_access((SELECT auth.uid())))
    OR company_id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
  )
);

DROP POLICY IF EXISTS "re_read" ON public.reconciliation_exceptions;
CREATE POLICY "re_read" ON public.reconciliation_exceptions
FOR SELECT TO authenticated
USING (
  (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
    'admin'::public.app_role,
    'supervisor'::public.app_role,
    'finance_operator'::public.app_role,
    'reconciliation_officer'::public.app_role,
    'auditor'::public.app_role,
    'report_viewer'::public.app_role,
    'checker'::public.app_role,
    'approver'::public.app_role,
    'maker'::public.app_role,
    'operator'::public.app_role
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

DROP POLICY IF EXISTS "rpl_select" ON public.reconciliation_period_locks;
CREATE POLICY "rpl_select" ON public.reconciliation_period_locks
FOR SELECT TO authenticated
USING (
  (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
    'admin'::public.app_role,
    'supervisor'::public.app_role,
    'finance_operator'::public.app_role,
    'reconciliation_officer'::public.app_role,
    'auditor'::public.app_role,
    'approver'::public.app_role,
    'checker'::public.app_role,
    'report_viewer'::public.app_role,
    'maker'::public.app_role,
    'operator'::public.app_role
  ]))
  AND (
    (SELECT public.has_global_company_access((SELECT auth.uid())))
    OR company_id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
  )
);

DROP POLICY IF EXISTS "recon_runs_read" ON public.reconciliation_runs;
CREATE POLICY "recon_runs_read" ON public.reconciliation_runs
FOR SELECT TO authenticated
USING (
  (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
    'admin'::public.app_role,
    'supervisor'::public.app_role,
    'finance_operator'::public.app_role,
    'reconciliation_officer'::public.app_role,
    'auditor'::public.app_role,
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

DROP POLICY IF EXISTS "rva_read" ON public.reconciliation_variance_approvals;
CREATE POLICY "rva_read" ON public.reconciliation_variance_approvals
FOR SELECT TO authenticated
USING (
  (SELECT public.has_any_role((SELECT auth.uid()), ARRAY[
    'admin'::public.app_role,
    'supervisor'::public.app_role,
    'finance_operator'::public.app_role,
    'reconciliation_officer'::public.app_role,
    'auditor'::public.app_role
  ]))
  AND (
    (SELECT public.has_global_company_access((SELECT auth.uid())))
    OR company_id IN (SELECT public.get_authorized_company_ids((SELECT auth.uid())))
  )
);

CREATE INDEX IF NOT EXISTS idx_bst_status_date_created
  ON public.bank_statement_transactions (reconciliation_status, transaction_date DESC, created_at DESC);
