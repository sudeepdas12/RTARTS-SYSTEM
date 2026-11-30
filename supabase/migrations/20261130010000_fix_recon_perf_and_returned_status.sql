-- ============================================================================
-- Reconciliation Performance Timeouts & Payables Returned Status Parity
-- ============================================================================
-- 1. Ensure interest_payables and mutual_fund_payables have returned_status
--    (matching dividend_payables) so bank-error ingestion never fails PGRST204.
-- 2. Grant 60s statement_timeout on high-volume (10k+ row) reconciliation RPCs
--    to prevent PostgREST default 8s statement timeouts on large NCHL files.

ALTER TABLE public.interest_payables
  ADD COLUMN IF NOT EXISTS returned_status text;

ALTER TABLE public.mutual_fund_payables
  ADD COLUMN IF NOT EXISTS returned_status text;

ALTER FUNCTION public.import_bank_statement_ledger_atomic(jsonb, jsonb)
  SET statement_timeout TO '60s';

ALTER FUNCTION public.save_reconciliation_draft_results_atomic(jsonb, jsonb)
  SET statement_timeout TO '60s';

ALTER FUNCTION public.mark_bank_transactions_reconciled_by_fingerprints(uuid, uuid, text[])
  SET statement_timeout TO '60s';

ALTER FUNCTION public.revert_reconciliation_run_atomic(uuid, boolean)
  SET statement_timeout TO '60s';
