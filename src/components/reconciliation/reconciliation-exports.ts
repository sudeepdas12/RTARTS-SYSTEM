import * as XLSX from "xlsx";
import { toast } from "sonner";
import { formatNepaliDisplayText } from "@/lib/nepali-display";
import type {
  ComprehensiveReconciliationReport,
  ReconciliationExceptionItem,
  ReconciliationMatch,
} from "@/lib/reconciliation-engine";
import type {
  ReconciliationExceptionRow,
  ReconciliationGroupedLot,
} from "@/lib/services/reconciliation.service";

const isUUID = (str: unknown): str is string =>
  typeof str === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);

export function buildReconciliationResultsPayload(
  report: ComprehensiveReconciliationReport | null,
  targetMatches?: ReconciliationMatch[],
  fallbackCompanyId?: string | null,
  fallbackPayableType?: "dividend" | "interest" | "mutual_fund" | null,
) {
  const matchesToConvert = targetMatches || report?.matches || [];
  if (!matchesToConvert.length) return [];
  const today = new Date().toISOString().slice(0, 10);
  const validFallbackCompanyId = isUUID(fallbackCompanyId) ? fallbackCompanyId : null;

  return matchesToConvert.map((match) => {
    const isBankStatement = report?.sourceType === "bank_statement";
    const clientId = isUUID(match.clientId) ? match.clientId : null;
    const companyId = isUUID(match.companyId) ? match.companyId : validFallbackCompanyId;
    const payableId = isUUID(match.payableId) ? match.payableId : null;
    const paymentId = isUUID(match.paymentId) ? match.paymentId : null;
    const batchId = isUUID(match.batchId) ? match.batchId : null;
    const isBatch = Boolean(batchId) || match.matchSources?.includes("payment_batch");
    const sourceBId = isBankStatement ? paymentId || batchId || payableId : payableId;
    const sourceBType = isBankStatement
      ? paymentId
        ? "payment"
        : isBatch
          ? "batch"
          : "payable"
      : "payable";

    const fileNamePrefix = report?.fileName ? `File: ${report.fileName}` : "";
    const lotPrefix = match.lotName ? `Lot: ${match.lotName}` : "";
    const holderPrefix = match.shareholderName
      ? `Holder: ${match.shareholderName}${match.boid ? ` | BOID: ${match.boid}` : ""}`
      : "";
    const contextPrefix = [fileNamePrefix, lotPrefix, holderPrefix].filter(Boolean).join(" | ");

    const normalizedTxnDate =
      match.transactionDate && /^\d{4}-\d{2}-\d{2}/.test(String(match.transactionDate).trim())
        ? String(match.transactionDate).trim().slice(0, 10)
        : null;

    return {
      reconciliation_date: today,
      transaction_date: normalizedTxnDate,
      payment_date: normalizedTxnDate,
      source_a_type: isBankStatement ? "bank_statement" : "excel",
      source_a_id: null,
      source_b_type: sourceBType,
      source_b_id: sourceBId,
      client_id: clientId,
      company_id: companyId,
      fiscal_year: match.fiscalYear || null,
      payable_type:
        match.payableType ||
        fallbackPayableType ||
        (/\bRMF\d*\b|mutual\s*fund/i.test(report?.fileName || "")
          ? "mutual_fund"
          : /debenture|interest/i.test(report?.fileName || "")
            ? "interest"
            : isBankStatement
              ? "interest"
              : "dividend"),
      payable_id: payableId,
      payment_id: paymentId,
      batch_id: batchId,
      expected_amount: match.systemAmount,
      actual_amount: match.excelAmount,
      difference: match.difference,
      result: match.status,
      notes:
        `${contextPrefix ? `[${contextPrefix}] ` : ""}Category: ${match.category}${isBankStatement ? ` / Bank Transaction ${match.transactionDate ?? ""}` : ""}${match.matchSources ? ` / Sources: ${match.matchSources.join(", ")}` : ""}${match.transactionDescription ? ` / Remarks: ${match.transactionDescription}` : ""}`.trim(),
      matched_by: null,
      matched_at: null,
      reference_id:
        (match as any).referenceId ||
        (match as any).instructionId ||
        (match as any).instruction_id ||
        null,
      payment_reference:
        (match as any).paymentReference ||
        (match as any).referenceId ||
        (match as any).instructionId ||
        (match as any).instruction_id ||
        null,
      instruction_id:
        (match as any).instructionId ||
        (match as any).instruction_id ||
        (match as any).referenceId ||
        null,
      connectips_ref:
        (match as any).instructionId ||
        (match as any).instruction_id ||
        (match as any).referenceId ||
        null,
      bank_name: match.bankName || null,
      bank_account_no: match.bankAccountNo || null,
      lot_name: match.lotName || null,
      match_method: match.matchMethod || "instruction_id",
      match_confidence: match.confidenceScore || 80,
      candidate_count: match.candidateCount || 1,
      rejected_candidates: match.rejectedCandidates || [],
      rule_version: match.ruleVersion || "2.0.0",
      requires_manual_approval: match.requiresManualApproval || false,
      transaction_fingerprint: match.transactionFingerprint || undefined,
    };
  });
}

export function exportReconciliationLotWorkbook(lot: ReconciliationGroupedLot) {
  const classRows: any[] = [
    [
      "S.N.",
      "Lot / Settlement Batch",
      "Company",
      "Payable Type",
      "Date",
      "Total Records",
      "Matched Count",
      "Rejected Count",
      "Discrepancy Count",
      "Total Settled Amount (NPR)",
      "Matched Amount (NPR)",
      "Rejected Amount (NPR)",
    ],
    [
      1,
      lot.lotName,
      lot.companyName,
      lot.payableType,
      lot.date,
      lot.totalRecords,
      lot.matchedCount,
      lot.rejectedCount,
      lot.discrepancyCount,
      Number(lot.totalAmount.toFixed(2)),
      Number(lot.matchedAmount.toFixed(2)),
      Number(lot.rejectedAmount.toFixed(2)),
    ],
  ];

  const matchRows: any[] = [
    [
      "S.N.",
      "BOID",
      "Shareholder Name",
      "Company",
      "Payable Type",
      "Reconciliation Status",
      "Expected System Amount (NPR)",
      "Actual Settled Amount (NPR)",
      "Difference (NPR)",
      "Bank Name",
      "Account Number",
      "Notes / Remarks",
    ],
  ];

  lot.records.forEach((r, idx) => {
    matchRows.push([
      idx + 1,
      r.client?.boid || "",
      formatNepaliDisplayText(r.client?.full_name) || "Shareholder",
      r.company?.company_name || lot.companyName || "",
      r.payable_type || lot.payableType,
      r.result,
      Number(Number(r.expected_amount || 0).toFixed(2)),
      Number(Number(r.actual_amount || 0).toFixed(2)),
      Number(Number(r.difference || 0).toFixed(2)),
      formatNepaliDisplayText(r.client?.bank_name || (r as any).bank_name),
      r.client?.bank_account_no || (r as any).bank_account_no || "",
      r.notes || "",
    ]);
  });

  const wb = XLSX.utils.book_new();
  const wsClass = XLSX.utils.aoa_to_sheet(classRows);
  const wsMatches = XLSX.utils.aoa_to_sheet(matchRows);

  wsClass["!cols"] = [
    { wch: 6 },
    { wch: 28 },
    { wch: 28 },
    { wch: 16 },
    { wch: 14 },
    { wch: 15 },
    { wch: 15 },
    { wch: 15 },
    { wch: 18 },
    { wch: 26 },
    { wch: 24 },
    { wch: 24 },
  ];

  wsMatches["!cols"] = [
    { wch: 6 },
    { wch: 20 },
    { wch: 30 },
    { wch: 28 },
    { wch: 16 },
    { wch: 20 },
    { wch: 26 },
    { wch: 26 },
    { wch: 16 },
    { wch: 25 },
    { wch: 22 },
    { wch: 40 },
  ];

  XLSX.utils.book_append_sheet(wb, wsClass, "Classification Summary");
  XLSX.utils.book_append_sheet(wb, wsMatches, "Shareholder List");

  const safeLotName = lot.lotName.replace(/[^a-zA-Z0-9_-]/g, "_");
  XLSX.writeFile(wb, `Reconciliation_Lot_${safeLotName}.xlsx`);
  toast.success(`Exported Excel workbook (${lot.records.length} records) for ${lot.lotName}`);
}

export function exportReconciliationReportWorkbook(
  report: ComprehensiveReconciliationReport,
  filteredMatches: ReconciliationMatch[],
) {
  const classificationRows: any[] = [
    [
      "S.N.",
      "Classification / Category",
      "Total Records",
      "Total Kitta",
      "Gross Amount (NPR)",
      "TDS Tax (NPR)",
      "Net Payable (NPR)",
      "Exact Matched",
      "Partial / Discrepancy",
      "Reconciliation Status",
    ],
  ];

  if (report.categories && report.categories.length > 0) {
    report.categories.forEach((cat, idx) => {
      classificationRows.push([
        idx + 1,
        cat.categoryName,
        cat.rowCount,
        cat.totalKitta || 0,
        Number((cat.totalGrossAmount || 0).toFixed(2)),
        Number((cat.totalTaxAmount || 0).toFixed(2)),
        Number((cat.totalNetPayable || 0).toFixed(2)),
        cat.matchedCount || 0,
        cat.mismatchedCount || 0,
        cat.matchedCount === cat.rowCount
          ? "Fully Reconciled"
          : cat.matchedCount > 0
            ? "Partially Reconciled"
            : "Pending Reconciliation",
      ]);
    });
  }

  const matchRows: any[] = [
    [
      "S.N.",
      "BOID",
      "Shareholder Name",
      "Classification / Category",
      "Reconciliation Status",
      "Expected System Amount (NPR)",
      "Actual Excel/Bank Amount (NPR)",
      "Variance (NPR)",
      "Bank Name",
      "Account Number",
      "Payable Type",
      "Fiscal Year",
      "Match Sources",
      "Confidence Score (%)",
      "Narration / Notes",
    ],
  ];

  filteredMatches.forEach((m, idx) => {
    matchRows.push([
      idx + 1,
      m.boid || "",
      m.shareholderName || "Shareholder",
      m.category || "",
      m.status || "",
      Number(Number(m.systemAmount ?? 0).toFixed(2)),
      Number(Number(m.excelAmount ?? 0).toFixed(2)),
      Number(Number(m.difference ?? 0).toFixed(2)),
      m.bankName || "",
      m.bankAccountNo || "",
      m.payableType || "",
      m.fiscalYear || "",
      m.matchSources?.join(", ") || "None",
      m.confidenceScore ?? 0,
      m.transactionDescription || "",
    ]);
  });

  const wb = XLSX.utils.book_new();
  const wsClass = XLSX.utils.aoa_to_sheet(classificationRows);
  const wsMatches = XLSX.utils.aoa_to_sheet(matchRows);

  wsClass["!cols"] = [
    { wch: 6 },
    { wch: 32 },
    { wch: 15 },
    { wch: 15 },
    { wch: 20 },
    { wch: 16 },
    { wch: 20 },
    { wch: 15 },
    { wch: 22 },
    { wch: 24 },
  ];

  wsMatches["!cols"] = [
    { wch: 6 },
    { wch: 20 },
    { wch: 30 },
    { wch: 25 },
    { wch: 18 },
    { wch: 22 },
    { wch: 24 },
    { wch: 16 },
    { wch: 25 },
    { wch: 22 },
    { wch: 16 },
    { wch: 14 },
    { wch: 20 },
    { wch: 18 },
    { wch: 40 },
  ];

  XLSX.utils.book_append_sheet(wb, wsClass, "Classification Summary");
  XLSX.utils.book_append_sheet(wb, wsMatches, "Shareholder List");

  const safeFileName = (report.fileName || "reconciliation-report").replace(/[^a-zA-Z0-9_-]/g, "_");
  XLSX.writeFile(
    wb,
    `Reconciliation_${safeFileName}_${new Date().toISOString().split("T")[0]}.xlsx`,
  );
  toast.success("Excel report exported with Classification Summary & Shareholder List");
}

export function exportSelectedMatchesWorkbook(toExport: ReconciliationMatch[]) {
  if (toExport.length === 0) return;

  const categoryMap = new Map<
    string,
    { count: number; expected: number; actual: number; matched: number }
  >();
  toExport.forEach((m) => {
    const cat = m.category || "General";
    if (!categoryMap.has(cat)) {
      categoryMap.set(cat, { count: 0, expected: 0, actual: 0, matched: 0 });
    }
    const entry = categoryMap.get(cat)!;
    entry.count += 1;
    entry.expected += Number(m.systemAmount || 0);
    entry.actual += Number(m.excelAmount || 0);
    if (m.status === "Matched") entry.matched += 1;
  });

  const classificationRows: any[] = [
    [
      "S.N.",
      "Classification / Category",
      "Selected Records",
      "Expected System Amount (NPR)",
      "Actual Settled Amount (NPR)",
      "Variance (NPR)",
      "Matched Count",
    ],
  ];

  Array.from(categoryMap.entries()).forEach(([catName, stats], idx) => {
    classificationRows.push([
      idx + 1,
      catName,
      stats.count,
      Number(stats.expected.toFixed(2)),
      Number(stats.actual.toFixed(2)),
      Number((stats.expected - stats.actual).toFixed(2)),
      stats.matched,
    ]);
  });

  const matchRows: any[] = [
    [
      "S.N.",
      "BOID",
      "Shareholder Name",
      "Classification / Category",
      "Reconciliation Status",
      "Expected System Amount (NPR)",
      "Actual Excel/Bank Amount (NPR)",
      "Variance (NPR)",
      "Bank Name",
      "Account Number",
      "Payable Type",
      "Fiscal Year",
      "Match Sources",
      "Confidence Score (%)",
      "Narration / Notes",
    ],
  ];

  toExport.forEach((m, idx) => {
    matchRows.push([
      idx + 1,
      m.boid || "",
      m.shareholderName || "Shareholder",
      m.category || "",
      m.status || "",
      Number(Number(m.systemAmount ?? 0).toFixed(2)),
      Number(Number(m.excelAmount ?? 0).toFixed(2)),
      Number(Number(m.difference ?? 0).toFixed(2)),
      m.bankName || "",
      m.bankAccountNo || "",
      m.payableType || "",
      m.fiscalYear || "",
      m.matchSources?.join(", ") || "None",
      m.confidenceScore ?? 0,
      m.transactionDescription || "",
    ]);
  });

  const wb = XLSX.utils.book_new();
  const wsClass = XLSX.utils.aoa_to_sheet(classificationRows);
  const wsMatches = XLSX.utils.aoa_to_sheet(matchRows);

  wsClass["!cols"] = [
    { wch: 6 },
    { wch: 30 },
    { wch: 18 },
    { wch: 25 },
    { wch: 25 },
    { wch: 16 },
    { wch: 15 },
  ];

  wsMatches["!cols"] = [
    { wch: 6 },
    { wch: 20 },
    { wch: 30 },
    { wch: 25 },
    { wch: 18 },
    { wch: 22 },
    { wch: 24 },
    { wch: 16 },
    { wch: 25 },
    { wch: 22 },
    { wch: 16 },
    { wch: 14 },
    { wch: 20 },
    { wch: 18 },
    { wch: 40 },
  ];

  XLSX.utils.book_append_sheet(wb, wsClass, "Classification Summary");
  XLSX.utils.book_append_sheet(wb, wsMatches, "Selected Shareholder List");

  XLSX.writeFile(
    wb,
    `Reconciliation_Selected_${toExport.length}_${new Date().toISOString().split("T")[0]}.xlsx`,
  );
  toast.success(`Exported Excel workbook with ${toExport.length} selected records`);
}

export function exportExceptionsQueueWorkbook(exceptions: ReconciliationExceptionItem[]) {
  if (!exceptions.length) {
    toast.error("No exceptions to export");
    return;
  }

  const rows: (string | number)[][] = [
    [
      "#",
      "Exception ID",
      "Type",
      "Severity",
      "BOID",
      "Bank Reference",
      "System Reference",
      "Shareholder / Counterparty",
      "Amount (NPR)",
      "Variance (NPR)",
      "Action Required",
      "Status",
      "Description",
    ],
  ];

  exceptions.forEach((exc, idx) => {
    rows.push([
      idx + 1,
      exc.id || "",
      exc.type || "",
      exc.severity || "",
      exc.boid || "",
      exc.bankReference || "",
      exc.systemReference || "",
      exc.shareholderName || "",
      Number(Number(exc.amount ?? 0).toFixed(2)),
      Number(Number(exc.varianceAmount ?? 0).toFixed(2)),
      exc.actionRequired || "",
      exc.status || "",
      exc.description || "",
    ]);
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [
    { wch: 6 },
    { wch: 24 },
    { wch: 24 },
    { wch: 12 },
    { wch: 20 },
    { wch: 22 },
    { wch: 22 },
    { wch: 28 },
    { wch: 16 },
    { wch: 16 },
    { wch: 18 },
    { wch: 14 },
    { wch: 44 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, "Exceptions Queue");
  XLSX.writeFile(wb, `Reconciliation_Exceptions_${new Date().toISOString().split("T")[0]}.xlsx`);
  toast.success(`Exported ${exceptions.length} reconciliation exception(s)`);
}

export function exportDurableExceptionsWorkbook(
  exceptions: ReconciliationExceptionRow[],
  profilesMap: Record<string, { id: string; full_name: string; email: string }> = {},
) {
  if (!exceptions.length) {
    toast.error("No durable exceptions to export");
    return;
  }

  const rows: (string | number)[][] = [
    [
      "#",
      "Created At",
      "Reference",
      "Payable Type",
      "Exception Reason",
      "Notes",
      "Amount (NPR)",
      "Status",
      "Assigned To",
      "SLA Deadline",
      "Resolution Notes",
    ],
  ];

  exceptions.forEach((exc, idx) => {
    const assignee = exc.assigned_to
      ? profilesMap[exc.assigned_to]?.full_name || exc.assigned_to
      : "Unassigned";
    rows.push([
      idx + 1,
      exc.created_at ? new Date(exc.created_at).toISOString().split("T")[0] : "",
      exc.source_reference || exc.id,
      exc.payable_type || "",
      exc.exception_reason || "",
      exc.notes || "",
      Number(Number(exc.amount ?? 0).toFixed(2)),
      exc.status || "",
      assignee,
      exc.deadline ? String(exc.deadline).slice(0, 10) : "",
      exc.resolution_notes || "",
    ]);
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [
    { wch: 6 },
    { wch: 14 },
    { wch: 24 },
    { wch: 16 },
    { wch: 36 },
    { wch: 32 },
    { wch: 16 },
    { wch: 14 },
    { wch: 24 },
    { wch: 14 },
    { wch: 36 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, "Durable Exceptions");
  XLSX.writeFile(wb, `Durable_Exceptions_${new Date().toISOString().split("T")[0]}.xlsx`);
  toast.success(`Exported ${exceptions.length} durable exception(s)`);
}

export function exportVarianceApprovalsWorkbook(varianceRows: any[]) {
  if (!varianceRows.length) {
    toast.error("No variance approvals to export");
    return;
  }

  const rows: (string | number)[][] = [
    [
      "#",
      "Reconciliation Date",
      "Reference",
      "Payable Type",
      "Shareholder",
      "BOID",
      "Expected Amount (NPR)",
      "Actual Amount (NPR)",
      "Difference (NPR)",
      "Result",
      "Matched By",
      "Notes",
    ],
  ];

  varianceRows.forEach((row, idx) => {
    rows.push([
      idx + 1,
      row.reconciliation_date || "",
      row.source_reference || row.id || "",
      row.payable_type || "",
      formatNepaliDisplayText(row.client?.full_name),
      row.client?.boid || "",
      Number(Number(row.expected_amount ?? 0).toFixed(2)),
      Number(Number(row.actual_amount ?? 0).toFixed(2)),
      Number(Number(row.difference ?? 0).toFixed(2)),
      row.result || "",
      row.matched_by || "",
      row.notes || "",
    ]);
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [
    { wch: 6 },
    { wch: 16 },
    { wch: 24 },
    { wch: 16 },
    { wch: 28 },
    { wch: 20 },
    { wch: 20 },
    { wch: 20 },
    { wch: 16 },
    { wch: 14 },
    { wch: 18 },
    { wch: 40 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, "Variance Approvals");
  XLSX.writeFile(wb, `Variance_Approvals_${new Date().toISOString().split("T")[0]}.xlsx`);
  toast.success(`Exported ${varianceRows.length} variance approval record(s)`);
}
