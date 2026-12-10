import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL =
  process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "http://127.0.0.1:54321";
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  "";

const isLiveDb = Boolean(SUPABASE_URL && SERVICE_ROLE_KEY && ANON_KEY);

const adminClient = isLiveDb
  ? createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : (null as any);

describe.skipIf(!isLiveDb)("Batch Classification Review RPCs (Live DB)", () => {
  const runId = `CRB_${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  let companyId: string;
  let clientNatId: string;
  let clientInstId: string;
  let clientExemptId: string;
  let clientLockedPaidId: string;
  let paidDivId: string;
  let pendingDivId: string;
  let pendingIntId: string;
  let pendingManualDivId: string;
  let actorUserId: string;

  beforeAll(async () => {
    const { data: users } = await adminClient.auth.admin.listUsers({ perPage: 5 });
    actorUserId = users?.users?.[0]?.id || "00000000-0000-0000-0000-000000000001";

    const { data: comp, error: compErr } = await adminClient
      .from("companies")
      .insert({
        company_name: `Batch Review Test Co ${runId}`,
        company_code: `BRT_${runId}`,
        company_type: "Insurance",
        fiscal_year: "2081/82",
      })
      .select("id")
      .single();
    if (compErr) throw compErr;
    companyId = comp.id;

    const { data: insertedClients, error: clErr } = await adminClient
      .from("clients")
      .insert([
        {
          company_id: companyId,
          client_code: `${runId}_N1`,
          boid: `130199${runId.slice(0, 4)}000001`.slice(0, 16),
          full_name: "Prabin Pathak",
          payee_classification: "UNCLASSIFIED",
          classification_status: "REVIEW_REQUIRED",
        },
        {
          company_id: companyId,
          client_code: `${runId}_I1`,
          boid: `130199${runId.slice(0, 4)}000002`.slice(0, 16),
          full_name: "Himalayan Test Holdings Limited",
          payee_classification: "UNCLASSIFIED",
          classification_status: "REVIEW_REQUIRED",
        },
        {
          company_id: companyId,
          client_code: `${runId}_E1`,
          boid: `130199${runId.slice(0, 4)}000003`.slice(0, 16),
          full_name: "Nabil Equity Fund Test",
          payee_classification: "NATURAL_PERSON",
          holder_type: "Natural Person - Public",
          classification_status: "REVIEW_REQUIRED",
        },
        {
          company_id: companyId,
          client_code: `${runId}_L1`,
          boid: `130199${runId.slice(0, 4)}000004`.slice(0, 16),
          full_name: "Settled Test Shareholder",
          payee_classification: "UNCLASSIFIED",
          classification_status: "REVIEW_REQUIRED",
        },
      ])
      .select("id, client_code");
    if (clErr) throw clErr;

    clientNatId = insertedClients.find((c: any) => c.client_code === `${runId}_N1`).id;
    clientInstId = insertedClients.find((c: any) => c.client_code === `${runId}_I1`).id;
    clientExemptId = insertedClients.find((c: any) => c.client_code === `${runId}_E1`).id;
    clientLockedPaidId = insertedClients.find((c: any) => c.client_code === `${runId}_L1`).id;

    // Seed pending dividend (with bonus_tax) + manual-tax dividend + pending debenture + Paid dividend
    const { data: divRows, error: divErr } = await adminClient
      .from("dividend_payables")
      .insert([
        {
          company_id: companyId,
          client_id: clientNatId,
          shares_held: 100,
          dividend_rate: 10,
          gross_dividend: 1000,
          tax_amount: 0,
          tax_rate: null,
          tds_rate: null,
          is_tax_manual: false,
          bonus_tax: 20,
          bonus_tax_mode: "CASH_ADJUSTED",
          net_payable: 980,
          paid_amount: 0,
          remaining_amount: 980,
          payment_status: "Pending",
          fiscal_year: "2081/82",
        },
        {
          company_id: companyId,
          client_id: clientExemptId,
          shares_held: 200,
          dividend_rate: 10,
          gross_dividend: 2000,
          tax_amount: 100,
          tax_rate: 0.05,
          tds_rate: 0.05,
          is_tax_manual: false,
          bonus_tax: 0,
          bonus_tax_mode: "CASH_ADJUSTED",
          net_payable: 1900,
          paid_amount: 0,
          remaining_amount: 1900,
          payment_status: "Pending",
          fiscal_year: "2081/82",
        },
        {
          company_id: companyId,
          client_id: clientInstId,
          shares_held: 100,
          dividend_rate: 10,
          gross_dividend: 1000,
          tax_amount: 77,
          tax_rate: null,
          tds_rate: null,
          is_tax_manual: true,
          bonus_tax: 0,
          bonus_tax_mode: "CASH_ADJUSTED",
          net_payable: 923,
          paid_amount: 0,
          remaining_amount: 923,
          payment_status: "Pending",
          fiscal_year: "2081/82",
        },
        {
          company_id: companyId,
          client_id: clientLockedPaidId,
          shares_held: 100,
          dividend_rate: 10,
          gross_dividend: 1000,
          tax_amount: 0,
          tax_rate: null,
          tds_rate: null,
          is_tax_manual: false,
          bonus_tax: 0,
          bonus_tax_mode: "CASH_ADJUSTED",
          net_payable: 1000,
          paid_amount: 1000,
          remaining_amount: 0,
          payment_status: "Paid",
          fiscal_year: "2081/82",
        },
      ])
      .select("id, client_id, payment_status");
    if (divErr) throw divErr;

    pendingDivId = divRows.find((d: any) => d.client_id === clientNatId).id;
    pendingManualDivId = divRows.find((d: any) => d.client_id === clientInstId).id;
    paidDivId = divRows.find((d: any) => d.client_id === clientLockedPaidId).id;

    const { data: intRow, error: intErr } = await adminClient
      .from("interest_payables")
      .insert({
        company_id: companyId,
        client_id: clientInstId,
        gross_interest: 1000,
        tax_amount: 0,
        net_payable: 1000,
        payment_status: "Pending",
        fiscal_year: "2081/82",
      })
      .select("id")
      .single();
    if (intErr) throw intErr;
    pendingIntId = intRow.id;
  });

  afterAll(async () => {
    if (!isLiveDb || !companyId) return;
    await adminClient.from("dividend_payables").delete().eq("company_id", companyId);
    await adminClient.from("interest_payables").delete().eq("company_id", companyId);
    await adminClient.from("classification_decision_history").delete().eq("company_id", companyId);
    await adminClient.from("clients").delete().eq("company_id", companyId);
    await adminClient.from("companies").delete().eq("id", companyId);
  });

  it("previews tax delta accurately, confirms atomically, protects Paid/manual rows, and supports safe rollback", async () => {
    const batchItems = [
      {
        client_id: clientNatId,
        classification: "NATURAL_PERSON",
        segment: "PUBLIC",
        rule_version: "TEST-BATCH",
        evidence: { test: "nat" },
      },
      {
        client_id: clientInstId,
        classification: "COMPANY_INSTITUTION",
        segment: null,
        rule_version: "TEST-BATCH",
        evidence: { test: "inst" },
      },
      {
        client_id: clientExemptId,
        classification: "TAX_EXEMPT",
        segment: null,
        rule_version: "TEST-BATCH",
        evidence: { test: "exempt" },
      },
    ];

    // 1. Pre-commit preview
    const { data: prev, error: prevErr } = await adminClient.rpc("preview_classification_impact", {
      p_items: batchItems,
    });
    expect(prevErr).toBeNull();
    expect(prev.client_count).toBe(3);
    expect(prev.pending_payables_count).toBe(4);
    expect(prev.manual_tax_preserved_count).toBe(1);
    // Nat div: 0 -> 50 (+50); Inst int: 0 -> 150 (+150); Inst manual div: 77 -> 77 (0); Exempt div: 100 -> 0 (-100)
    expect(Number(prev.current_tax_npr)).toBe(177);
    expect(Number(prev.projected_tax_npr)).toBe(277);
    expect(Number(prev.tax_delta_npr)).toBe(100);

    // 2. Atomic confirm
    const { data: conf, error: confErr } = await adminClient.rpc(
      "bulk_confirm_client_classifications",
      {
        p_items: batchItems,
        p_confirmed_by: actorUserId,
        p_batch_id: null,
        p_source: "test_batch",
      },
    );
    expect(confErr).toBeNull();
    expect(conf.clients_confirmed).toBe(3);
    expect(conf.payables_recomputed).toBe(4);
    expect(Number(conf.tax_after_npr)).toBe(277);

    // Verify canonical holder_type + CONFIRMED status
    const { data: updatedClients } = await adminClient
      .from("clients")
      .select("id, holder_type, payee_classification, classification_status")
      .in("id", [clientNatId, clientInstId, clientExemptId]);

    const natCl = updatedClients.find((c: any) => c.id === clientNatId);
    const instCl = updatedClients.find((c: any) => c.id === clientInstId);
    const exCl = updatedClients.find((c: any) => c.id === clientExemptId);
    expect(natCl.holder_type).toBe("Natural Person - Public");
    expect(instCl.holder_type).toBe("Legal Person");
    expect(exCl.holder_type).toBe("Mutual Fund");
    expect(instCl.classification_status).toBe("CONFIRMED");

    // Verify dividend with bonus_tax preserves bonus_tax & recomputes tax/net cleanly: 1000 - 50 - 20 = 930
    const { data: divNat } = await adminClient
      .from("dividend_payables")
      .select("tax_amount, net_payable, classification_status")
      .eq("id", pendingDivId)
      .single();
    expect(Number(divNat.tax_amount)).toBe(50);
    expect(Number(divNat.net_payable)).toBe(930);
    expect(divNat.classification_status).toBe("CONFIRMED");

    // Verify manual tax dividend preserved 77.00 instead of overwriting with 15%
    const { data: divManual } = await adminClient
      .from("dividend_payables")
      .select("tax_amount, net_payable")
      .eq("id", pendingManualDivId)
      .single();
    expect(Number(divManual.tax_amount)).toBe(77);
    expect(Number(divManual.net_payable)).toBe(923);

    // Verify TAX_EXEMPT cleared legacy tax_rate = 0.05 -> 0.00 tax even with calc_dividend_payable_safe trigger
    const { data: divExempt } = await adminClient
      .from("dividend_payables")
      .select("tax_amount, tax_rate, tds_rate, net_payable")
      .eq("client_id", clientExemptId)
      .single();
    expect(Number(divExempt.tax_amount)).toBe(0);
    expect(Number(divExempt.net_payable)).toBe(2000);

    // Verify interest payable recomputed to 15% (150 tax, 850 net)
    const { data: intInst } = await adminClient
      .from("interest_payables")
      .select("tax_amount, net_payable")
      .eq("id", pendingIntId)
      .single();
    expect(Number(intInst.tax_amount)).toBe(150);
    expect(Number(intInst.net_payable)).toBe(850);

    // 3. Roll back the pending batch cleanly
    const { data: rb, error: rbErr } = await adminClient.rpc("rollback_classification_batch", {
      p_batch_id: conf.batch_id,
      p_rolled_back_by: actorUserId,
    });
    expect(rbErr).toBeNull();
    expect(rb.clients_reverted).toBe(3);

    const { data: revertedNat } = await adminClient
      .from("clients")
      .select("payee_classification, classification_status")
      .eq("id", clientNatId)
      .single();
    expect(revertedNat.payee_classification).toBe("UNCLASSIFIED");
    expect(revertedNat.classification_status).toBe("REVIEW_REQUIRED");

    const { data: revertedDiv } = await adminClient
      .from("dividend_payables")
      .select("tax_amount, net_payable")
      .eq("id", pendingDivId)
      .single();
    expect(Number(revertedDiv.tax_amount)).toBe(0);
    expect(Number(revertedDiv.net_payable)).toBe(980);

    // 4. Paid payable client: confirm succeeds without altering Paid amount, and rollback is BLOCKED
    const { data: paidConf, error: paidConfErr } = await adminClient.rpc(
      "bulk_confirm_client_classifications",
      {
        p_items: [
          {
            client_id: clientLockedPaidId,
            classification: "COMPANY_INSTITUTION",
            segment: null,
            rule_version: "TEST-PAID",
            evidence: {},
          },
        ],
        p_confirmed_by: actorUserId,
        p_batch_id: null,
        p_source: "test_paid",
      },
    );
    expect(paidConfErr).toBeNull();
    expect(paidConf.locked_paid_skipped).toBe(1);
    expect(paidConf.payables_recomputed).toBe(0);

    const { data: paidDiv } = await adminClient
      .from("dividend_payables")
      .select("tax_amount, net_payable, payment_status")
      .eq("id", paidDivId)
      .single();
    expect(paidDiv.payment_status).toBe("Paid");
    expect(Number(paidDiv.tax_amount)).toBe(0);
    expect(Number(paidDiv.net_payable)).toBe(1000);

    const { error: blockedRbErr } = await adminClient.rpc("rollback_classification_batch", {
      p_batch_id: paidConf.batch_id,
      p_rolled_back_by: actorUserId,
    });
    expect(blockedRbErr).not.toBeNull();
  });

  it("blocks unauthenticated/anon callers from invoking classification RPCs", async () => {
    const anonClient = createClient(SUPABASE_URL, ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await anonClient.rpc("bulk_confirm_client_classifications", {
      p_items: [{ client_id: clientNatId, classification: "NATURAL_PERSON" }],
    });
    expect(error).not.toBeNull();
  });
});
