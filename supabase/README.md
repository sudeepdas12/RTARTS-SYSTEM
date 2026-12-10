# Database layout

> **Local Docker, not the cloud.** This Supabase instance runs locally in Docker via the CLI
> (`supabase start`) — see the project [README](../README.md). All migrations below target that
> **local** database. `config.toml`'s `project_id` is only the local project identifier.

All database-changing SQL belongs in this directory:

- `migrations/` — clean, ordered schema migrations applied by the Supabase CLI, anchored by the unified authoritative baseline [`20261210000001_unified_schema.sql`](migrations/20261210000001_unified_schema.sql).
- `seed.sql` — local-development seed data only (bootstrap admin accounts, baseline company, fiscal year, statutory tax rules, random cron secret).
- `functions/` — Supabase Edge Functions, not database migrations.

> Historical pre-consolidation migrations (`166` archived files + `28` incremental files + stale `schema_baseline.sql`) were consolidated into `20261210000001_unified_schema.sql` and remain permanently accessible in Git history.

Do not place migrations under `src/`, scripts, or feature folders. For all future incremental schema changes, generate a timestamped migration with `npx supabase migration new <descriptive_name>` and verify with `npm run verify:db` and `npm run audit:source-release`.

## Applying migrations locally

- Apply all **pending** migrations to the local Docker DB: `npx supabase migration up`
- Reset the whole local DB cleanly from the unified baseline + seed: `npx supabase db reset`
- Inspect applied vs. local migrations: `npx supabase migration list --local`
- Run SQL static lint + security/performance advisors: `npm run verify:db`
- Manual SQL editor (if you prefer pasting SQL): local Studio at `http://127.0.0.1:54323` → **SQL** → **New query**

## Cutover for Pre-Existing Remote / Production Databases

- **Fresh databases / CI / new environments**: Run `npx supabase db push` (or `npx supabase db reset` locally) to apply `20261210000001_unified_schema.sql` cleanly in a single pass.
- **Pre-existing remote databases that already applied the previous 28 migrations (`20261124000001`..`20261210064500`)**: Do **not** re-execute `CREATE TABLE` over live data. Sync the migration history table once without mutating schema or data:
  ```bash
  npx supabase migration repair --status applied 20261210000001 --remote
  ```
  (and mark the superseded pre-consolidation versions as `reverted` in `supabase_migrations.schema_migrations` so `supabase migration list` stays clean).

If a runtime error says a column/table does not exist (e.g. `column clients_1.payee_classification does not exist`),
it almost always means a migration here has **not been applied** — run `supabase migration up` first.

---

## Key Stored Procedures & Financial RPCs

The system enforces transactional and financial consistency via PostgreSQL stored functions (`SECURITY DEFINER`):

| Stored Procedure                   | Purpose                                                                                                                                      | Security & Roles                                      |
| :--------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------- |
| `complete_payment_batch_atomic`    | Synchronously transitions payment batches, individual line items, and underlying dividend/interest payables to `Completed` / `Paid`.         | `admin`, `supervisor`, `finance_operator`, `approver` |
| `apply_share_conversion_atomic`    | Executes corporate restructuring (5 conversion types), updates client holdings, reclassifies lock-ins, and creates fractional cash payables. | `admin`, `supervisor`, `finance_operator`             |
| `apply_reconciliation_batch`       | Applies verified bank clearing statement batches against dividend/interest ledgers.                                                          | `admin`, `supervisor`, `reconciliation_officer`       |
| `revert_reconciliation_lot_atomic` | Reverses an entire reconciliation lot, reopening underlying payables to `Pending`.                                                           | `admin`, `supervisor`                                 |
| `commit_agm_fiscal_year_import`    | Ingests AGM staging records, links shareholder profiles, builds snapshots, and locks the fiscal year.                                        | `admin`, `supervisor`, `finance_operator`             |
| `apply_agm_statutory_corrections`  | Corrects historical AGM discrepancies while strictly maintaining master/snapshot invariants.                                                 | `admin`, `supervisor`                                 |
| `claim_agm_broker_pool`            | Decrements active broker pool holdings and reallocates to verified beneficiary accounts.                                                     | `admin`, `supervisor`                                 |
| `promote_agm_clients_and_payables` | Promotes finalized AGM historical rosters into live production `clients` and `dividend_payables`.                                            | `admin`, `supervisor`                                 |

---

## Deployment & Verification Scripts

To audit that all tables, foreign keys, triggers, RPCs, and RLS policies are applied correctly in your database:

```powershell
# Run the deployment verification script
node scripts/ops/verify-supabase-deployment.mjs
```

This script verifies:

1. **17 Critical Tables**: `companies`, `clients`, `dividend_payables`, `interest_payables`, `mutual_fund_payables`, `payment_batches`, `payments`, `upload_history`, `upload_errors`, `audit_logs`, `agm_historical_shareholders`, `agm_yearly_snapshots`, `corporate_declarations`, etc.
2. **Atomic RPCs**: Checks existence and authorization parameters for all financial stored procedures.
3. **Migration Catalog**: Verifies that the latest migration (`20261210000001_unified_schema.sql` and any subsequent incremental migrations) is registered in `supabase_migrations.schema_migrations`.

---

## Initial Seed & Administrative Accounts

On a fresh database reset (`npx supabase db reset`), initial schema + statutory Nepal TDS rules are created by `20261210000001_unified_schema.sql`, and local-development superuser accounts are seeded by `seed.sql`:

- **Admin Email**: `admin@rbbmbl.com.np`
- **Default Password**: `Admin123!`
- **Seeded Companies**: Pre-configured sample issuing companies (`NLG Insurance`, `Supermai Hydropower`, etc.).
