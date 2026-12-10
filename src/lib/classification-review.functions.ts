import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { smartClassify } from "./services/smart-classifier";
import { fetchAllRows } from "./services/database";
import { formatNepaliDisplayText } from "./nepali-display";

/**
 * Payee classification review, batch impact preview, atomic confirmation,
 * and audited rollback workflow.
 *
 * All mutations run inside Postgres RPCs (`bulk_confirm_client_classifications`,
 * `rollback_classification_batch`) so client records, immutable decision history,
 * and pending payable TDS recalculations commit atomically while settled/paid
 * payables remain strictly locked.
 */

export type PayeeClassification =
  "NATURAL_PERSON" | "PUBLIC_LEGAL_PERSON" | "COMPANY_INSTITUTION" | "TAX_EXEMPT";

export type PayeeSegment = "PROMOTER" | "LOCAL" | "PUBLIC" | "EMPLOYEE" | null;

export interface ClassificationBatchItem {
  clientId: string;
  classification: PayeeClassification;
  segment?: PayeeSegment;
  holderType?: string | null;
  ruleVersion?: string;
  evidence?: Record<string, unknown>;
}

export interface ClassificationImpactPreview {
  clientCount: number;
  pendingPayablesCount: number;
  lockedPaidPayablesCount: number;
  manualTaxPreservedCount: number;
  totalGrossNpr: number;
  currentTaxNpr: number;
  projectedTaxNpr: number;
  taxDeltaNpr: number;
  byTable: Record<
    string,
    {
      pending: number;
      locked: number;
      gross: number;
      current_tax: number;
      projected_tax: number;
    }
  >;
}

export interface BulkConfirmResult {
  ok: true;
  batchId: string;
  clientsConfirmed: number;
  payablesRecomputed: number;
  lockedPaidSkipped: number;
  taxBeforeNpr: number;
  taxAfterNpr: number;
  taxDeltaNpr: number;
}

export interface RecentClassificationBatch {
  batchId: string;
  createdAt: string;
  confirmedBy: string;
  clientCount: number;
  source: string;
  ruleVersion: string;
  classifications: Record<string, number>;
  sampleNames: string[];
  isRolledBack: boolean;
}

const CLASSIFICATIONS: readonly PayeeClassification[] = [
  "NATURAL_PERSON",
  "PUBLIC_LEGAL_PERSON",
  "COMPANY_INSTITUTION",
  "TAX_EXEMPT",
];

const SEGMENTS = ["PROMOTER", "LOCAL", "PUBLIC", "EMPLOYEE"] as const;

const PAYABLE_TABLES: Record<string, { category: string; grossCol: string }> = {
  dividend_payables: { category: "DIVIDEND", grossCol: "gross_dividend" },
  interest_payables: { category: "INTEREST", grossCol: "gross_interest" },
  mutual_fund_payables: { category: "MUTUAL_FUND", grossCol: "gross_dividend" },
};

const ALLOWED_READ_ROLES = [
  "admin",
  "supervisor",
  "checker",
  "approver",
  "operator",
  "auditor",
] as const;

const ALLOWED_MUTATE_ROLES = ["admin", "supervisor", "checker", "approver", "operator"] as const;
const ALLOWED_ROLLBACK_ROLES = ["admin", "supervisor", "checker", "approver"] as const;
const BATCH_CHUNK_SIZE = 500;
const PREVIEW_CHUNK_SIZE = 1000;

const round2 = (n: number) => Math.round(n * 100) / 100;

function mergeImpactPreviewChunk(
  acc: ClassificationImpactPreview,
  res: any,
): ClassificationImpactPreview {
  const byTable = { ...acc.byTable };
  const chunkTables = (res?.by_table ?? {}) as Record<string, any>;
  for (const [tableName, stats] of Object.entries(chunkTables)) {
    const prev = byTable[tableName] ?? {
      pending: 0,
      locked: 0,
      gross: 0,
      current_tax: 0,
      projected_tax: 0,
    };
    byTable[tableName] = {
      pending: prev.pending + Number(stats?.pending ?? 0),
      locked: prev.locked + Number(stats?.locked ?? 0),
      gross: round2(prev.gross + Number(stats?.gross ?? 0)),
      current_tax: round2(prev.current_tax + Number(stats?.current_tax ?? 0)),
      projected_tax: round2(prev.projected_tax + Number(stats?.projected_tax ?? 0)),
    };
  }

  return {
    clientCount: acc.clientCount + Number(res?.client_count ?? 0),
    pendingPayablesCount: acc.pendingPayablesCount + Number(res?.pending_payables_count ?? 0),
    lockedPaidPayablesCount:
      acc.lockedPaidPayablesCount + Number(res?.locked_paid_payables_count ?? 0),
    manualTaxPreservedCount:
      acc.manualTaxPreservedCount + Number(res?.manual_tax_preserved_count ?? 0),
    totalGrossNpr: round2(acc.totalGrossNpr + Number(res?.total_gross_npr ?? 0)),
    currentTaxNpr: round2(acc.currentTaxNpr + Number(res?.current_tax_npr ?? 0)),
    projectedTaxNpr: round2(acc.projectedTaxNpr + Number(res?.projected_tax_npr ?? 0)),
    taxDeltaNpr: round2(acc.taxDeltaNpr + Number(res?.tax_delta_npr ?? 0)),
    byTable,
  };
}

async function getUserRoles(context: { supabase: any; userId: string }): Promise<string[]> {
  const { data: roleRows, error } = await context.supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", context.userId);

  if (error || !roleRows || roleRows.length === 0) {
    throw new Error("Unauthorized: Access denied.");
  }
  return roleRows.map((r: any) => String(r.role));
}

async function assertRoleScope(
  context: { supabase: any; userId: string },
  allowedRoles: readonly string[],
  errorMessage: string,
): Promise<{ isGlobal: boolean; allowedCompanyIds: string[] | null }> {
  const userRoles = await getUserRoles(context);
  if (!userRoles.some((r) => allowedRoles.includes(r))) {
    throw new Error(errorMessage);
  }

  const isGlobal = userRoles.some((r) => ["admin", "supervisor", "auditor"].includes(r));
  if (isGlobal) {
    return { isGlobal: true, allowedCompanyIds: null };
  }

  const { data: accessRows } = await context.supabase
    .from("user_company_access")
    .select("company_id")
    .eq("user_id", context.userId);

  if (accessRows && accessRows.length > 0) {
    return {
      isGlobal: false,
      allowedCompanyIds: accessRows.map((r: any) => r.company_id).filter(Boolean),
    };
  }

  return { isGlobal: true, allowedCompanyIds: null };
}

async function assertClientsInScope(
  supabaseAdmin: any,
  clientIds: string[],
  scope: { isGlobal: boolean; allowedCompanyIds: string[] | null },
) {
  if (scope.isGlobal || clientIds.length === 0) return;
  if (!scope.allowedCompanyIds || scope.allowedCompanyIds.length === 0) {
    throw new Error("Forbidden: You do not have access to any companies.");
  }

  for (let i = 0; i < clientIds.length; i += 500) {
    const slice = clientIds.slice(i, i + 500);
    const { data: rows, error } = await supabaseAdmin
      .from("clients")
      .select("id, company_id")
      .in("id", slice);
    if (error) throw new Error(error.message);
    for (const row of rows ?? []) {
      if (!row.company_id || !scope.allowedCompanyIds.includes(row.company_id)) {
        throw new Error(
          "Forbidden: One or more selected clients belong to an unauthorized company.",
        );
      }
    }
  }
}

function validateBatchItems(items: ClassificationBatchItem[]): void {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Select at least one shareholder to preview or confirm.");
  }
  for (const item of items) {
    if (!item.clientId) throw new Error("Missing client ID in batch payload.");
    if (!CLASSIFICATIONS.includes(item.classification)) {
      throw new Error(`Invalid classification: ${item.classification}`);
    }
    if (item.segment && !(SEGMENTS as readonly string[]).includes(item.segment)) {
      throw new Error(`Invalid segment: ${item.segment}`);
    }
  }
}

function toRpcPayload(items: ClassificationBatchItem[]) {
  return items.map((item) => ({
    client_id: item.clientId,
    classification: item.classification,
    segment: item.segment ?? null,
    holder_type: item.holderType ?? null,
    rule_version: item.ruleVersion || "2083.1",
    evidence: item.evidence ?? {},
  }));
}

/**
 * List clients still awaiting classification confirmation (`REVIEW_REQUIRED` or `UNCLASSIFIED`)
 * with complete family lineage, IDs, and metadata for triage and explainability.
 */
export const adminListReviewClients = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<any[]> => {
    const scope = await assertRoleScope(
      context,
      ALLOWED_READ_ROLES,
      "You do not have permission to access payee classification review.",
    );
    if (!scope.isGlobal && (!scope.allowedCompanyIds || scope.allowedCompanyIds.length === 0)) {
      return [];
    }

    const { supabaseAdmin }: any = await import("@/integrations/supabase/client.server");
    let query = supabaseAdmin
      .from("clients")
      .select(
        "id, boid, full_name, father_name, grandfather_name, holder_type, payee_classification, payee_segment, classification_status, classification_source, classification_rule_version, classified_at, classification_evidence, pan_or_citizenship, pan_no, citizenship_no, date_of_birth, occupation, address, company_id, company:companies(company_name, company_code)",
      )
      .or("classification_status.eq.REVIEW_REQUIRED,payee_classification.eq.UNCLASSIFIED");

    if (!scope.isGlobal && scope.allowedCompanyIds && scope.allowedCompanyIds.length > 0) {
      query = query.in("company_id", scope.allowedCompanyIds);
    }

    const data = await fetchAllRows<any>((from, to) => query.order("full_name").range(from, to));
    return data ?? [];
  });

/**
 * Preview exact payables & tax impact before confirming a batch or single decision.
 */
export const adminPreviewClassificationImpact = createServerFn({ method: "POST" })
  .validator((d: { items: ClassificationBatchItem[] }) => d)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }): Promise<ClassificationImpactPreview> => {
    const scope = await assertRoleScope(
      context,
      ALLOWED_READ_ROLES,
      "You do not have permission to preview classification impact.",
    );
    validateBatchItems(data.items);

    const { supabaseAdmin }: any = await import("@/integrations/supabase/client.server");
    await assertClientsInScope(
      supabaseAdmin,
      data.items.map((i) => i.clientId),
      scope,
    );

    const dedupItems = Array.from(
      new Map(data.items.map((item) => [item.clientId, item])).values(),
    );
    let aggregated: ClassificationImpactPreview = {
      clientCount: 0,
      pendingPayablesCount: 0,
      lockedPaidPayablesCount: 0,
      manualTaxPreservedCount: 0,
      totalGrossNpr: 0,
      currentTaxNpr: 0,
      projectedTaxNpr: 0,
      taxDeltaNpr: 0,
      byTable: {},
    };

    for (let i = 0; i < dedupItems.length; i += PREVIEW_CHUNK_SIZE) {
      const slice = dedupItems.slice(i, i + PREVIEW_CHUNK_SIZE);
      const { data: res, error } = await supabaseAdmin.rpc("preview_classification_impact", {
        p_items: slice.map((item) => ({
          client_id: item.clientId,
          classification: item.classification,
          segment: item.segment ?? null,
        })),
      });
      if (error) throw new Error(error.message);
      aggregated = mergeImpactPreviewChunk(aggregated, res);
    }

    return aggregated;
  });

/**
 * Atomically confirm multiple shareholders in chunked transactional RPC calls
 * sharing one durable batch ID for audit traceability and rollback.
 */
export const adminBulkConfirmClassifications = createServerFn({ method: "POST" })
  .validator((d: { items: ClassificationBatchItem[]; source?: string }) => d)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }): Promise<BulkConfirmResult> => {
    const scope = await assertRoleScope(
      context,
      ALLOWED_MUTATE_ROLES,
      "Unauthorized: Auditors and read-only roles cannot modify payee classifications.",
    );
    validateBatchItems(data.items);

    const { supabaseAdmin }: any = await import("@/integrations/supabase/client.server");
    const crypto = await import("node:crypto");

    await assertClientsInScope(
      supabaseAdmin,
      data.items.map((i) => i.clientId),
      scope,
    );

    const batchId = crypto.randomUUID();
    let clientsConfirmed = 0;
    let payablesRecomputed = 0;
    let lockedPaidSkipped = 0;
    let taxBeforeNpr = 0;
    let taxAfterNpr = 0;

    for (let i = 0; i < data.items.length; i += BATCH_CHUNK_SIZE) {
      const slice = data.items.slice(i, i + BATCH_CHUNK_SIZE);
      const { data: res, error } = await supabaseAdmin.rpc("bulk_confirm_client_classifications", {
        p_items: toRpcPayload(slice),
        p_confirmed_by: context.userId,
        p_batch_id: batchId,
        p_source: data.source || "manual_review",
      });
      if (error) throw new Error(error.message);

      clientsConfirmed += Number(res?.clients_confirmed ?? 0);
      payablesRecomputed += Number(res?.payables_recomputed ?? 0);
      lockedPaidSkipped += Number(res?.locked_paid_skipped ?? 0);
      taxBeforeNpr = round2(taxBeforeNpr + Number(res?.tax_before_npr ?? 0));
      taxAfterNpr = round2(taxAfterNpr + Number(res?.tax_after_npr ?? 0));
    }

    return {
      ok: true,
      batchId,
      clientsConfirmed,
      payablesRecomputed,
      lockedPaidSkipped,
      taxBeforeNpr,
      taxAfterNpr,
      taxDeltaNpr: round2(taxAfterNpr - taxBeforeNpr),
    };
  });

/**
 * Confirm a single shareholder's classification via the same atomic Postgres RPC.
 */
export const adminConfirmClientClassification = createServerFn({ method: "POST" })
  .validator(
    (d: {
      clientId: string;
      classification: PayeeClassification | "UNCLASSIFIED";
      segment?: PayeeSegment;
      holderType?: string;
      ruleVersion?: string;
      evidence?: Record<string, unknown>;
    }) => d,
  )
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const scope = await assertRoleScope(
      context,
      ALLOWED_MUTATE_ROLES,
      "Unauthorized: Auditors and read-only roles cannot modify payee classifications.",
    );

    if (data.classification === "UNCLASSIFIED") {
      throw new Error("Confirming a client requires a real classification, not UNCLASSIFIED.");
    }

    const item: ClassificationBatchItem = {
      clientId: data.clientId,
      classification: data.classification,
      segment: data.segment ?? null,
      holderType: data.holderType ?? null,
      ruleVersion: data.ruleVersion,
      evidence: data.evidence,
    };
    validateBatchItems([item]);

    const { supabaseAdmin }: any = await import("@/integrations/supabase/client.server");
    const crypto = await import("node:crypto");

    await assertClientsInScope(supabaseAdmin, [data.clientId], scope);

    const { data: res, error } = await supabaseAdmin.rpc("bulk_confirm_client_classifications", {
      p_items: toRpcPayload([item]),
      p_confirmed_by: context.userId,
      p_batch_id: crypto.randomUUID(),
      p_source: "manual_review",
    });
    if (error) throw new Error(error.message);

    return {
      ok: true,
      batchId: String(res?.batch_id ?? ""),
      recomputed: Number(res?.payables_recomputed ?? 0),
    };
  });

/**
 * List recent confirmation batches from `classification_decision_history` for audit
 * visibility and safe un-paid batch reversal.
 */
export const adminListRecentClassificationBatches = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<RecentClassificationBatch[]> => {
    const scope = await assertRoleScope(
      context,
      ALLOWED_READ_ROLES,
      "You do not have permission to view classification batch history.",
    );
    if (!scope.isGlobal && (!scope.allowedCompanyIds || scope.allowedCompanyIds.length === 0)) {
      return [];
    }

    const { supabaseAdmin }: any = await import("@/integrations/supabase/client.server");
    let query = supabaseAdmin
      .from("classification_decision_history")
      .select(
        "id, client_id, company_id, new_classification, classification_source, rule_version, evidence, confirmed_by, created_at, client:clients(full_name)",
      )
      .order("created_at", { ascending: false })
      .limit(2000);

    if (!scope.isGlobal && scope.allowedCompanyIds && scope.allowedCompanyIds.length > 0) {
      query = query.in("company_id", scope.allowedCompanyIds);
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);

    const rolledBackBatchIds = new Set<string>();
    const batches = new Map<string, RecentClassificationBatch>();

    for (const row of data ?? []) {
      const ev = (row.evidence || {}) as Record<string, unknown>;
      const rbId = typeof ev.rolled_back_batch_id === "string" ? ev.rolled_back_batch_id : null;
      if (rbId) {
        rolledBackBatchIds.add(rbId);
      }
      const batchId = typeof ev.batch_id === "string" ? ev.batch_id : null;
      if (!batchId || row.classification_source === "batch_rollback") continue;

      let group = batches.get(batchId);
      if (!group) {
        if (batches.size >= 15) continue;
        group = {
          batchId,
          createdAt: row.created_at,
          confirmedBy: row.confirmed_by,
          clientCount: 0,
          source: row.classification_source,
          ruleVersion: row.rule_version,
          classifications: {},
          sampleNames: [],
          isRolledBack: false,
        };
        batches.set(batchId, group);
      }

      group.clientCount += 1;
      group.classifications[row.new_classification] =
        (group.classifications[row.new_classification] ?? 0) + 1;

      const rawName = row.client?.full_name;
      if (rawName && group.sampleNames.length < 3) {
        const clean = formatNepaliDisplayText(rawName);
        if (clean && !group.sampleNames.includes(clean)) {
          group.sampleNames.push(clean);
        }
      }
    }

    return Array.from(batches.values()).map((b) => ({
      ...b,
      isRolledBack: rolledBackBatchIds.has(b.batchId),
    }));
  });

/**
 * Append-only audited reversal of a confirmation batch while linked payables remain Pending.
 */
export const adminRollbackClassificationBatch = createServerFn({ method: "POST" })
  .validator((d: { batchId: string }) => d)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const scope = await assertRoleScope(
      context,
      ALLOWED_ROLLBACK_ROLES,
      "Unauthorized: Admin, Supervisor, Checker, or Approver privileges required to roll back a batch.",
    );
    if (!data.batchId) throw new Error("Batch ID is required.");

    const { supabaseAdmin }: any = await import("@/integrations/supabase/client.server");

    if (!scope.isGlobal) {
      const { data: histRows } = await supabaseAdmin
        .from("classification_decision_history")
        .select("client_id")
        .contains("evidence", { batch_id: data.batchId })
        .limit(500);
      await assertClientsInScope(
        supabaseAdmin,
        (histRows ?? []).map((r: any) => r.client_id),
        scope,
      );
    }

    const { data: res, error } = await supabaseAdmin.rpc("rollback_classification_batch", {
      p_batch_id: data.batchId,
      p_rolled_back_by: context.userId,
    });
    if (error) throw new Error(error.message);

    return {
      ok: true,
      rolledBackBatchId: String(res?.rolled_back_batch_id ?? data.batchId),
      clientsReverted: Number(res?.clients_reverted ?? 0),
      payablesReverted: Number(res?.payables_reverted ?? 0),
    };
  });

/**
 * Non-destructive "hard backstop": list any payable where the numbers fall out
 * of agreement with the rule (net !== gross - tax, zero TDS on a taxable class,
 * or tax !== gross * rate).
 */
export const adminListTaxExceptions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<any[]> => {
    const scope = await assertRoleScope(
      context,
      ALLOWED_READ_ROLES,
      "You do not have permission to access payee classification review.",
    );
    if (!scope.isGlobal && (!scope.allowedCompanyIds || scope.allowedCompanyIds.length === 0)) {
      return [];
    }

    const { supabaseAdmin }: any = await import("@/integrations/supabase/client.server");
    const out: any[] = [];

    for (const [table, meta] of Object.entries(PAYABLE_TABLES)) {
      let data: any[];
      try {
        data = await fetchAllRows<any>((from, to) => {
          let q = supabaseAdmin
            .from(table)
            .select(
              `id, ${meta.grossCol}, tax_amount, net_payable, tds_rate, payee_classification, company_id, client:clients(full_name, boid, payee_classification), company:companies(company_name)`,
            )
            .range(from, to);
          if (!scope.isGlobal && scope.allowedCompanyIds && scope.allowedCompanyIds.length > 0) {
            q = q.in("company_id", scope.allowedCompanyIds);
          }
          return q;
        });
      } catch {
        continue;
      }

      for (const row of data ?? []) {
        const gross = Number(row[meta.grossCol] ?? 0);
        const tax = Number(row.tax_amount ?? 0);
        const net = Number(row.net_payable ?? 0);
        const cls = row.payee_classification ?? "UNCLASSIFIED";
        const clientCls = row.client?.payee_classification ?? null;
        const rate = Number(row.tds_rate ?? 0);

        const effectiveRate = rate > 0 ? rate : 0;
        const expectedTax = round2(gross * effectiveRate);

        const netBad = Math.abs(gross - tax - net) > 0.011;
        const zeroTaxWithGross = expectedTax > 0 && tax === 0 && cls !== "TAX_EXEMPT";
        const taxBad = gross > 0.001 && tax > 0 && Math.abs(tax - expectedTax) > 0.51;
        const clientMismatch =
          clientCls != null &&
          clientCls !== "UNCLASSIFIED" &&
          cls !== "UNCLASSIFIED" &&
          cls !== clientCls;

        if (netBad || zeroTaxWithGross || taxBad || clientMismatch) {
          out.push({
            table,
            id: row.id,
            gross,
            tax,
            net,
            tds_rate: row.tds_rate,
            classification: cls,
            payee: row.client?.full_name ?? row.client?.boid ?? "(unknown)",
            boid: row.client?.boid ?? null,
            company: row.company?.company_name ?? null,
            reason: clientMismatch
              ? `payable classification (${cls}) ≠ client classification (${clientCls})`
              : netBad
                ? "net ≠ gross − tax"
                : zeroTaxWithGross
                  ? "zero tax on a taxable class"
                  : "tax ≠ gross × rate",
          });
        }
      }
    }

    return out;
  });

/**
 * Recompute a single flagged payable against its client classification.
 */
export const adminRecomputePayable = createServerFn({ method: "POST" })
  .validator((d: { table: string; id: string }) => d)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    await assertRoleScope(
      context,
      ["admin", "supervisor", "checker", "approver"],
      "You need Admin or Supervisor privileges to recompute payables.",
    );

    const meta = PAYABLE_TABLES[data.table];
    if (!meta) throw new Error("Invalid payable table.");

    const { supabaseAdmin }: any = await import("@/integrations/supabase/client.server");

    const { data: pay, error: payErr } = await supabaseAdmin
      .from(data.table)
      .select(`id, client_id, ${meta.grossCol}, payee_classification, payment_status`)
      .eq("id", data.id)
      .maybeSingle();
    if (payErr || !pay) throw new Error(payErr?.message ?? "Payable not found.");

    if (pay.payment_status && pay.payment_status !== "Pending") {
      throw new Error(
        `Cannot recompute payable with status '${pay.payment_status}'. Only Pending payables can be recalculated.`,
      );
    }

    const { data: client } = await supabaseAdmin
      .from("clients")
      .select("payee_classification")
      .eq("id", pay.client_id)
      .maybeSingle();
    const classification =
      client?.payee_classification ?? pay.payee_classification ?? "UNCLASSIFIED";

    if (classification === "UNCLASSIFIED") {
      throw new Error("Client is UNCLASSIFIED — confirm the classification first.");
    }

    const { data: rule, error: ruleErr } = await supabaseAdmin
      .from("payable_tax_rules")
      .select("tax_rate")
      .eq("payable_category", meta.category)
      .eq("payee_classification", classification)
      .eq("is_active", true)
      .maybeSingle();
    if (ruleErr || !rule) {
      throw new Error(`No active tax rule for ${meta.category} / ${classification}.`);
    }

    const { error } = await supabaseAdmin
      .from(data.table)
      .update({
        payee_classification: classification,
        classification_status: "CONFIRMED",
        tax_rate: Number(rule.tax_rate),
        tds_rate: null,
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);

    return { ok: true };
  });

/**
 * Batch recompute all flagged payables.
 */
export const adminRecomputeAllPayables = createServerFn({ method: "POST" })
  .validator((items: { table: string; id: string }[]) => items)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data: items, context }) => {
    await assertRoleScope(
      context,
      ["admin", "supervisor", "checker", "approver"],
      "You need Admin or Supervisor privileges to recompute payables.",
    );
    const { supabaseAdmin }: any = await import("@/integrations/supabase/client.server");

    const { data: rules } = await supabaseAdmin
      .from("payable_tax_rules")
      .select("payable_category, payee_classification, tax_rate")
      .eq("is_active", true);
    const ruleMap = new Map<string, number>();
    for (const r of rules ?? []) {
      ruleMap.set(`${r.payable_category}|${r.payee_classification}`, Number(r.tax_rate));
    }

    let successCount = 0;
    for (const item of items) {
      const meta = PAYABLE_TABLES[item.table];
      if (!meta) continue;

      const { data: pay } = await supabaseAdmin
        .from(item.table)
        .select(`id, client_id, ${meta.grossCol}, payee_classification, payment_status`)
        .eq("id", item.id)
        .maybeSingle();
      if (!pay) continue;
      if (pay.payment_status && pay.payment_status !== "Pending") continue;

      const { data: client } = await supabaseAdmin
        .from("clients")
        .select("payee_classification")
        .eq("id", pay.client_id)
        .maybeSingle();
      const classification =
        client?.payee_classification ?? pay.payee_classification ?? "UNCLASSIFIED";

      if (classification === "UNCLASSIFIED") continue;
      const rate = ruleMap.get(`${meta.category}|${classification}`);
      if (rate === undefined) continue;

      const { error } = await supabaseAdmin
        .from(item.table)
        .update({
          payee_classification: classification,
          classification_status: "CONFIRMED",
          tax_rate: rate,
          tds_rate: null,
        })
        .eq("id", item.id);
      if (!error) successCount++;
    }

    return { ok: true, count: successCount };
  });

/**
 * Decoded-aware Auto-Scan & Classification Sync:
 * Uses `smartClassify` (which automatically decodes legacy Preeti/PCS/garbled names
 * alongside family lineage and credentials) to restore natural persons, promote
 * unambiguous corporations/banks, flag missing-lineage rows for review, and sync
 * pending payables cleanly with full decision history.
 */
export const adminFixMisclassifiedNaturalPersons = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const scope = await assertRoleScope(
      context,
      ["admin", "supervisor", "checker", "approver"],
      "You need Admin or Supervisor privileges to auto-scan classifications.",
    );
    const { supabaseAdmin }: any = await import("@/integrations/supabase/client.server");
    const crypto = await import("node:crypto");

    const clients = await fetchAllRows<any>((from, to) => {
      let q = supabaseAdmin
        .from("clients")
        .select(
          "id, company_id, full_name, father_name, grandfather_name, citizenship_no, pan_or_citizenship, date_of_birth, payee_classification, payee_segment, classification_status, holder_type",
        )
        .neq("classification_status", "CONFIRMED")
        .range(from, to);
      if (!scope.isGlobal && scope.allowedCompanyIds && scope.allowedCompanyIds.length > 0) {
        q = q.in("company_id", scope.allowedCompanyIds);
      }
      return q;
    });

    const autoClassifyItems: ClassificationBatchItem[] = [];
    const unclassifiedToFlag: { id: string }[] = [];

    for (const c of clients || []) {
      const res = smartClassify({
        full_name: c.full_name,
        father_name: c.father_name,
        grandfather_name: c.grandfather_name,
        citizenship_no: c.citizenship_no,
        pan_or_citizenship: c.pan_or_citizenship,
        date_of_birth: c.date_of_birth,
        holder_type: c.holder_type,
      });

      const isPromotableClass =
        res.payee_classification === "NATURAL_PERSON" ||
        res.payee_classification === "COMPANY_INSTITUTION" ||
        res.payee_classification === "TAX_EXEMPT" ||
        res.payee_classification === "PUBLIC_LEGAL_PERSON";

      if (
        isPromotableClass &&
        res.classification_status !== "REVIEW_REQUIRED" &&
        c.payee_classification !== res.payee_classification
      ) {
        autoClassifyItems.push({
          clientId: c.id,
          classification: res.payee_classification as PayeeClassification,
          segment: (res.payee_segment as PayeeSegment) ?? null,
          holderType: res.holder_type ?? null,
          ruleVersion: "AUTO-SCAN-2.0",
          evidence: { ruleMatched: res.rule_matched, source: "auto_scan" },
        });
      } else if (
        res.payee_classification === "UNCLASSIFIED" &&
        (c.payee_classification !== "UNCLASSIFIED" || c.classification_status !== "REVIEW_REQUIRED")
      ) {
        unclassifiedToFlag.push({ id: c.id });
      }
    }

    let updatedCount = 0;
    let scanBatchId: string | null = null;
    const countsByClass: Record<string, number> = {};

    if (autoClassifyItems.length > 0) {
      scanBatchId = crypto.randomUUID();
      for (let i = 0; i < autoClassifyItems.length; i += BATCH_CHUNK_SIZE) {
        const slice = autoClassifyItems.slice(i, i + BATCH_CHUNK_SIZE);
        const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc(
          "bulk_confirm_client_classifications",
          {
            p_items: toRpcPayload(slice),
            p_confirmed_by: context.userId,
            p_batch_id: scanBatchId,
            p_source: "auto_scan_sync",
          },
        );
        if (rpcErr) throw new Error(rpcErr.message);
        updatedCount += Number(rpcRes?.clients_confirmed ?? 0);
      }
      for (const item of autoClassifyItems) {
        countsByClass[item.classification] = (countsByClass[item.classification] ?? 0) + 1;
      }
    }

    if (unclassifiedToFlag.length > 0) {
      for (let i = 0; i < unclassifiedToFlag.length; i += BATCH_CHUNK_SIZE) {
        const ids = unclassifiedToFlag.slice(i, i + BATCH_CHUNK_SIZE).map((u) => u.id);
        await supabaseAdmin
          .from("clients")
          .update({
            payee_classification: "UNCLASSIFIED",
            holder_type: null,
            classification_status: "REVIEW_REQUIRED",
            classification_source: "no_lineage_review_required",
          })
          .in("id", ids);
      }
      updatedCount += unclassifiedToFlag.length;
    }

    const details: string[] = [];
    if (countsByClass.NATURAL_PERSON) {
      details.push(`${countsByClass.NATURAL_PERSON} natural person(s)`);
    }
    if (countsByClass.COMPANY_INSTITUTION) {
      details.push(`${countsByClass.COMPANY_INSTITUTION} institution(s)`);
    }
    if (countsByClass.TAX_EXEMPT) {
      details.push(`${countsByClass.TAX_EXEMPT} mutual fund/tax-exempt scheme(s)`);
    }
    if (unclassifiedToFlag.length > 0) {
      details.push(`${unclassifiedToFlag.length} ambiguous entity(ies) queued for review`);
    }

    return {
      count: updatedCount,
      batchId: scanBatchId,
      message:
        updatedCount > 0
          ? `Classification scan applied: ${details.join(", ")}.`
          : "All shareholder classifications are already aligned.",
    };
  });
