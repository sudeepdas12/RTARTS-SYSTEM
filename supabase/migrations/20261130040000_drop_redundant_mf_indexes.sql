-- Migration: drop_redundant_mf_indexes (P3-5)
-- Removes redundant single-column indexes on mutual_fund_payables that are
-- already covered by composite indexes, reducing storage and write overhead.

DROP INDEX IF EXISTS public.idx_mutual_fund_payables_company_id;
DROP INDEX IF EXISTS public.idx_mutual_fund_payables_client_id;
DROP INDEX IF EXISTS public.idx_mutual_fund_payables_fiscal_year;
