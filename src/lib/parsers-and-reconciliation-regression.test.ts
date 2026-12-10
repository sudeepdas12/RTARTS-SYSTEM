import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { ExcelParser } from "./excel-parser";
import { SOFT_ERROR_TYPES, ValidationEngine } from "./validation-engine";
import { ImportService } from "./services/import.service";
import { BankParser } from "./bank-parser";
import { BankErrorProcessorService } from "./services/bank-error-processor.service";
import { smartClassify } from "./services/smart-classifier";
import { determineDebentureCategory } from "./services/debenture-summary-report.service";
import { mfSummaryType } from "./services/summary-report.service";
import { CdscBonusService } from "./services/cdsc-bonus.service";
import { ConnectIPSService } from "./services/connectips.service";
import { isIdentifierColumn } from "@/components/upload/import-preview";
import { PaymentService } from "./services/payment.service";
import { IpfService } from "./services/ipf.service";
import { ReconciliationEngine } from "./reconciliation-engine";
import { buildReconciliationResultsPayload } from "@/components/reconciliation/reconciliation-exports";
import { vi } from "vitest";

function makeXlsxBuffer(sheets: Record<string, any[][]>): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return XLSX.write(wb, { type: "array", bookType: "xlsx" });
}

function makeWorkbookFile(sheets: Record<string, any[][]>, fileName: string): File {
  const buf = makeXlsxBuffer(sheets);
  return new File([buf], fileName, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

describe("Stage 2: Real-World Parser, Classifier & Reconciliation Regressions", () => {
  it("P1: rejects bank statements uploaded as payable dividend files (RBB MF Electronic Account Statement pattern)", async () => {
    const buf = makeXlsxBuffer({
      Statement: [
        ["RASTRIYA BANIJYA BANK LIMITED"],
        ["ELECTRONIC ACCOUNT STATEMENT"],
        ["Account Holder Name:", "RBB MUTUAL FUND 1(CASH DIVIDEND)"],
        ["Account Number:", "1700100002650001"],
        ["Date", "Description", "Debit", "Credit", "Balance"],
        ["2026-08-01", "IPS Settlement", 50000, 0, 150000],
        ["2026-08-02", "Interest Credit", 0, 1200, 151200],
      ],
    });

    await expect(ExcelParser.parseBuffer(buf, "RBB MF 1 Cash Dividend.xlsx")).rejects.toThrow(
      /bank statement/i,
    );
  });

  it("P2: debenture sheet maps INT_AMT instead of AMOUNT (principal) and detects 8.5% coupon rate", async () => {
    const buf = makeXlsxBuffer({
      Public: [
        ["S.N.", "BOID", "NAME", "KITTA", "AMOUNT", "INT_AMT", "TAX", "NET_INT"],
        [1, "1301010000000001", "SITA RAM SHARMA", 1000, 1000000, 42500, 2550, 39950],
      ],
    });

    const parsed = await ExcelParser.parseBuffer(
      buf,
      "8.5% RBB DEBENTURE 2083 CALN ASAR END 2083_ORIGINAL.xlsx",
    );
    expect(parsed.fileType).toBe("debenture");
    expect(parsed.detectedRate).toBe(8.5);
    expect(parsed.sheets[0].totalAmount).toBe(42500);
    expect(parsed.sheets[0].totalNet).toBe(39950);
  });

  it("P3: protects TAX EXEMPTED retirement funds/trusts and classifies institutional suppliers at 15%", () => {
    const fund1 = smartClassify({
      full_name: "Nepal Bank Karmachari Awakash Kosh Byawasthapan Trust",
      sheetType: "TAX_EXEMPTED",
      lot_name: "TAX EXEMPTED",
    });
    expect(fund1.payee_classification).toBe("TAX_EXEMPT");
    expect(fund1.tds_rate_dividend).toBe(0);

    const fund2 = smartClassify({
      full_name: "RASTRIYA BANIJYA BANK RETIREMENT FUND",
      sheetType: "TAX_EXEMPTED",
      lot_name: "TAX EXEMPTED",
    });
    expect(fund2.payee_classification).toBe("TAX_EXEMPT");
    expect(fund2.tds_rate_dividend).toBe(0);

    const inst = smartClassify({
      full_name: "VALLEY VIEW SUPPLIER",
      sheetType: "INSTITUTION",
      lot_name: "INSTITUTION",
    });
    expect(inst.payee_classification).toBe("COMPANY_INSTITUTION");
    expect(inst.tds_rate_dividend).toBe(0.15);
  });

  it("P4: prioritizes shareholder NAME column over FATHER'S NAME on bonus calculation sheets", async () => {
    const buf = makeXlsxBuffer({
      "D-PROMOTER": [
        [
          "S.N.",
          "BOID",
          "FATHER'S NAME",
          "SHAREHOLDER NAME",
          "KITTA",
          "ACTUAL BONUS",
          "ISSUED BONUS",
        ],
        [1, "1301010000000002", "HARI BAHADUR THAPA", "KRISHNA THAPA", 100, 10, 10],
      ],
    });

    const parsed = await ExcelParser.parseBuffer(buf, "NLG BONUS CALCULATION LIST FY 2081-82.xlsx");
    const sheet = parsed.sheets[0];
    const mappedFullNameHeader = Object.entries(sheet.mapping).find(
      ([, field]) => field === "full_name",
    )?.[0];
    expect(mappedFullNameHeader?.toUpperCase()).toContain("SHAREHOLDER");
    expect(mappedFullNameHeader?.toUpperCase()).not.toContain("FATHER");
  });

  it("P5: ValidationEngine accounts for BON_TAX in net_mismatch verification", async () => {
    const mappings: Record<string, string> = {
      BOID: "boid",
      NAME: "full_name",
      GROSS: "cash_dividend",
      DIV_TAX: "div_tax",
      BON_TAX: "bon_tax",
      NET_PAY: "net_payable",
    };
    const rows = [
      {
        BOID: "1301010000000003",
        NAME: "GITA REGMI",
        GROSS: 10000,
        DIV_TAX: 500,
        BON_TAX: 250,
        NET_PAY: 9250,
      },
    ];

    const errors = await ValidationEngine.validateBatch(rows, mappings, undefined, "dividend", {
      isPreCalculated: false,
    });
    const mismatches = errors.filter((e) => e.type === "net_mismatch");
    expect(mismatches).toHaveLength(0);
  });

  it("P6: BankErrorProcessorService handles headerless sparse error rows and detects ACSC late returns", async () => {
    // 1. Headerless sparse ERROR REPORT with leading undefined/null cells
    const errFile = makeWorkbookFile(
      {
        Sheet1: [
          [undefined, null, "101", "AC_ERR_1", 5000, "FAILED", "Account closed"],
          [undefined, null, "102", "AC_ERR_2", 7500, "REJECTED", "Invalid account name"],
        ],
      },
      "ERROR REPORT 2026.10.05.xls",
    );
    const parsedErr = await BankErrorProcessorService.parseBankResponseFile(errFile);
    expect(parsedErr.errorRows.length).toBe(2);

    // 2. Late Return sheet where NCHL sets achStatus = ACSC
    const lateRtnFile = makeWorkbookFile(
      {
        "Late Return": [
          [
            "Instruction ID",
            "Account No",
            "Beneficiary Name",
            "Amount",
            "ACH Status",
            "Return Remarks",
          ],
          [
            "INS-LATE-1",
            "1002003004",
            "BIMAL ADHIKARI",
            4250,
            "ACSC - Accepted Settlement Completed",
            "Beneficiary A/C Dormant",
          ],
        ],
      },
      "20261005 late rtn.xlsx",
    );
    const parsedLate = await BankErrorProcessorService.parseBankResponseFile(lateRtnFile);
    expect(parsedLate.errorRows.length).toBe(1);
    expect(parsedLate.errorRows[0].amount).toBe(4250);
  });

  it("P7: BankParser validates reverse-chronological statement balance and recognizes Accepted Settlement Completed in CSV", async () => {
    const revChronFile = makeWorkbookFile(
      {
        Statement: [
          ["RASTRIYA BANIJYA BANK LIMITED"],
          ["Opening Balance:", "10000.00", "Closing Balance:", "8500.00"],
          ["Date", "Description", "Debit", "Credit", "Balance"],
          // Reverse chronological: newest first!
          ["2026-08-05", "IPS Payout 2", 1000, 0, 8500],
          ["2026-08-03", "IPS Payout 1", 500, 0, 9500],
        ],
      },
      "statement-2026-08-01-to-2026-08-10.xlsx",
    );
    const parsedMeta = await BankParser.parseBankStatementWithMetadata(revChronFile);
    expect(parsedMeta.metadata.isBalanced).toBe(true);

    const csvFile = new File(
      [
        "Instruction ID,Account Number,Beneficiary Name,Amount,Status,Remarks\n" +
          "CIPS-991,111222333,RAM THAPA,1500.00,Accepted Settlement Completed,Debenture Interest\n",
      ],
      "RBB DEBENTURE2026.10.06 ARKO 3.csv",
      { type: "text/csv" },
    );
    const csvTxns = await BankParser.parseBankStatement(csvFile);
    expect(csvTxns).toHaveLength(1);
    expect(csvTxns[0].status).toBe("ACSC");
  });

  it("P8: DebentureSummaryReportService does not misclassify BANK_FI (0% TDS) as MUTUAL FUND", () => {
    const cat = determineDebentureCategory({
      payee_classification: "BANK_FI",
      tds_rate: 0,
      client: { full_name: "RASTRIYA BANIJYA BANK LIMITED", holder_type: "Bank / FI" },
    });
    expect(cat).toBe("INSTITUTION");
  });

  it("P9: SummaryReportService.mfSummaryType routes UNCLASSIFIED to OTHERS and BANK_FI to INSTITUTION", () => {
    expect(mfSummaryType({ payee_classification: "UNCLASSIFIED", shares_held: 100 })).toBe(
      "OTHERS",
    );
    expect(mfSummaryType({ payee_classification: "BANK_FI", shares_held: 100 })).toBe(
      "INSTITUTION",
    );
    expect(mfSummaryType({ payee_classification: "TAX_EXEMPT", shares_held: 100 })).toBe(
      "MUTUAL FUND",
    );
  });

  it("P10: CdscBonusService generates CDSC RT tilde format (00~/01~/02~) alongside CAS fixed-width", () => {
    const rt = CdscBonusService.generateCdscRtTildeFile({
      companyId: "comp-1",
      companyName: "Test Hydro Ltd",
      companyCode: "THL",
      isin: "NP0000000001",
      fiscalYear: "2081/82",
      bonusRatio: 10,
      cashDividendRatio: 5,
      faceValue: 100,
      taxMode: "CASH_ADJUSTED",
      totalEligibleShareholders: 2,
      totalExistingKitta: 1000,
      totalGrossBonusShares: 100,
      totalCreditedBonusKitta: 100,
      totalFreeBonusKitta: 40,
      totalLockedBonusKitta: 60,
      totalFractionalKitta: 0,
      totalBonusShareTax: 500,
      totalFractionalGrossCash: 0,
      totalFractionalTaxAmount: 0,
      totalFractionalNetPayable: 0,
      totalInvestorTaxPayable: 0,
      validBoidCount: 2,
      invalidBoidCount: 0,
      rows: [
        {
          sn: 1,
          clientId: "c1",
          boid: "1301010000000001",
          shareholderName: "PUBLIC HOLDER",
          holderType: "Natural Person - Public",
          lockInCode: "00",
          lockInReason: "",
          lockInExpiryDate: "00000000",
          existingKitta: 400,
          bonusRatio: 10,
          cashDividendRatio: 5,
          grossBonusShares: 40,
          creditedBonusKitta: 40,
          fractionalKitta: 0,
          afterBonusKitta: 440,
          postBonusKitta: 440,
          faceValue: 100,
          bonusTaxRate: 0.05,
          bonusShareTaxPayable: 200,
          fractionalGrossCash: 0,
          fractionalTaxAmount: 0,
          fractionalNetPayable: 0,
          grossCashDividend: 2000,
          cashDividendTds: 100,
          netCashPayableCombined: 1700,
          taxPayableByInvestor: 0,
          validationStatus: "VALID",
        },
        {
          sn: 2,
          clientId: "c2",
          boid: "1301010000000002",
          shareholderName: "PROMOTER HOLDER",
          holderType: "Natural Person - Promoter",
          lockInCode: "01",
          lockInReason: "PROMOTER LOCKIN",
          lockInExpiryDate: "31122027",
          existingKitta: 600,
          bonusRatio: 10,
          cashDividendRatio: 5,
          grossBonusShares: 60,
          creditedBonusKitta: 60,
          fractionalKitta: 0,
          afterBonusKitta: 660,
          postBonusKitta: 660,
          faceValue: 100,
          bonusTaxRate: 0.05,
          bonusShareTaxPayable: 300,
          fractionalGrossCash: 0,
          fractionalTaxAmount: 0,
          fractionalNetPayable: 0,
          grossCashDividend: 3000,
          cashDividendTds: 150,
          netCashPayableCombined: 2550,
          taxPayableByInvestor: 0,
          validationStatus: "VALID",
        },
      ],
    });
    const lines = rt.trim().split(/\r?\n/);
    expect(lines[0]).toMatch(/^00~NP0000000001~THL~2~40\.000~60\.000/);
    expect(lines[1]).toBe("01~1301010000000001~40.000~10");
    expect(lines[2]).toBe("02~1301010000000002~60.000~01~31122027~PROMOTER LOCKIN");
  });

  it("P11: ImportPreview preserves BOID/PAN/Account identifiers without currency formatting and ConnectIPS refuses silent simulated PROD payout", async () => {
    expect(isIdentifierColumn("BOID", "boid")).toBe(true);
    expect(isIdentifierColumn("BANK A/C NO.", "bank_account_no")).toBe(true);
    expect(isIdentifierColumn("GROSS DIVIDEND", "cash_dividend")).toBe(false);

    const { SettingsService } = await import("./services/settings.service");
    const getSettingsSpy = vi.spyOn(SettingsService, "getSettings").mockResolvedValue({
      connectips_enabled: true,
      connectips_mode: "PRODUCTION",
      connectips_merchant_id: "M1",
      connectips_app_id: "A1",
    } as any);
    const exportSpy = vi
      .spyOn(PaymentService, "getAllLineItemsForExport")
      .mockResolvedValue([{ id: "item-1", net_amount: 500, bank_account_no: "12345" }] as any);

    await expect(ConnectIPSService.disbursePaymentBatch("batch-1")).rejects.toThrow(
      /PRODUCTION|mTLS|SANDBOX/i,
    );

    getSettingsSpy.mockRestore();
    exportSpy.mockRestore();
  });

  it("P12: IpfService includes interest_payables and PaymentService.getPayablesForPayment prevents double-proration on stored semi-annual coupons", async () => {
    const { supabase } = await import("@/integrations/supabase/client");
    const sampleInterestRow = {
      id: "int-183",
      company_id: "comp-1",
      client_id: "cli-1",
      gross_interest: 50000,
      tax_amount: 3000,
      net_payable: 47000,
      remaining_amount: 47000,
      days_count: 183,
      payment_status: "Pending",
      created_at: "2020-01-01T00:00:00Z",
      client: { id: "cli-1", full_name: "RAM SHARMA", boid: "1301010000000009" },
      company: { company_name: "RBB Debenture", company_code: "RBBD" },
    };

    const makeChain = (rows: any[]) => {
      const chain: any = {
        select: () => chain,
        in: () => chain,
        eq: () => chain,
        neq: () => chain,
        gte: () => chain,
        lte: () => chain,
        order: () => chain,
        range: () => chain,
        limit: () => chain,
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
        then: (resolve: any, reject?: any) =>
          Promise.resolve({ data: rows, error: null }).then(resolve, reject),
      };
      return chain;
    };

    const fromSpy = vi.spyOn(supabase, "from").mockImplementation((table: string) => {
      if (table === "interest_payables") return makeChain([sampleInterestRow]);
      return makeChain([]);
    });

    const ipf = await IpfService.getIpfAgingReport({ asOfDate: new Date("2026-06-01T00:00:00Z") });
    expect(ipf.totalUnclaimedCount).toBe(1);
    expect(ipf.items[0].paymentType).toBe("INTEREST");
    expect(ipf.items[0].netPayable).toBe(47000);

    const payableItems = await PaymentService.getPayablesForPayment("comp-1", "interest", {
      periodPreset: "6M",
      periodDays: 183,
    });
    expect(payableItems).toHaveLength(1);
    // Stored days_count=183 gross=50000 must stay 50000 (never re-divided by 365 * 183)
    expect(Number(payableItems[0].gross_interest)).toBe(50000);
    expect(Number(payableItems[0].tax_amount)).toBe(3000);
    expect(Number(payableItems[0].net_payable)).toBe(47000);

    fromSpy.mockRestore();
  });

  it("P13: parses comma-formatted NPR currency strings in dryRunImport and aligns SOFT_ERROR_TYPES", async () => {
    expect(SOFT_ERROR_TYPES.has("invalid_pan")).toBe(true);
    expect(SOFT_ERROR_TYPES.has("duplicate_boid_in_file")).toBe(true);

    const { supabase } = await import("@/integrations/supabase/client");
    const invokeSpy = vi
      .spyOn(supabase.functions, "invoke")
      .mockResolvedValue({ data: null, error: new Error("offline test fallback") } as any);

    const dryRunPublic = await ImportService.dryRunImport(
      [
        {
          boid: "1301010000242301",
          NAME: "SANDESH SHAKYA",
          "FATHER'S NAME": "SAPTA MUNI SHAKYA",
          shares_held: "10,000",
          cash_dividend: " 20,000.00 ",
          div_tax: " 1,000.00 ",
          net_payable: " 19,000.00 ",
        },
      ],
      "mutual_fund_payables",
      { isPreCalculated: true, sheetType: "PUBLIC" },
    );

    expect(dryRunPublic.computedGross).toBe(20000);
    expect(dryRunPublic.computedTax).toBe(1000);
    expect(dryRunPublic.computedNet).toBe(19000);

    const dryRunExempt = await ImportService.dryRunImport(
      [
        {
          boid: "1301570000078697",
          NAME: "Nepal Bank Karmachari Awakash Kosh Byawasthapan Trust",
          shares_held: "1,000,000",
          cash_dividend: " 2,000,000.00 ",
          net_payable: " 2,000,000.00 ",
        },
      ],
      "mutual_fund_payables",
      { isPreCalculated: true, sheetType: "TAX_EXEMPTED" },
    );

    expect(dryRunExempt.computedGross).toBe(2000000);
    expect(dryRunExempt.computedTax).toBe(0);
    expect(dryRunExempt.computedNet).toBe(2000000);

    invokeSpy.mockRestore();
  });

  it("P14: matches post-fiscal-year ConnectIPS payouts (e.g. July 2026 for FY 2081/82 Asar-end debenture interest) and still blocks pre-FY dates", async () => {
    const makeMockDb = (interestRows: any[]) => {
      const makeChain = (rows: any[]) => {
        let rangeFrom = 0;
        const chain: any = {
          select: () => chain,
          in: () => chain,
          eq: () => chain,
          or: () => chain,
          neq: () => chain,
          gte: () => chain,
          lte: () => chain,
          order: () => chain,
          range: (from: number) => {
            rangeFrom = from;
            return chain;
          },
          limit: () => chain,
          then: (resolve: any, reject?: any) =>
            Promise.resolve({ data: rangeFrom === 0 ? rows : [], error: null }).then(
              resolve,
              reject,
            ),
        };
        return chain;
      };
      return {
        from: (table: string) => {
          if (table === "interest_payables") return makeChain(interestRows);
          if (table === "companies") {
            return makeChain([
              {
                id: "comp-rbb85",
                company_type: "Debenture",
                company_code: "RBB85",
                company_name: "8.5% RBB Debenture 2083",
              },
            ]);
          }
          return makeChain([]);
        },
      };
    };

    const interestRows = [
      {
        id: "int-1",
        company_id: "comp-rbb85",
        client_id: "cli-1",
        net_payable: 1402.08,
        gross_interest: 1491.57,
        days_count: 183,
        payment_status: "Pending",
        fiscal_year: "2081/82",
        bank_name: "Rastriya Banijya Bank",
        bank_account_no: "1010100001234567",
        paid_amount: 0,
        remaining_amount: 1402.08,
        clients: {
          id: "cli-1",
          boid: "1301010000001001",
          full_name: "HARI BAHADUR THAPA",
          bank_name: "Rastriya Banijya Bank",
          bank_account_no: "1010100001234567",
        },
      },
      {
        id: "int-2",
        company_id: "comp-rbb85",
        client_id: "cli-2",
        net_payable: 10000.0,
        gross_interest: 10638.3,
        days_count: 183,
        payment_status: "Pending",
        fiscal_year: "2081/82",
        bank_name: "Rastriya Banijya Bank",
        bank_account_no: "1010100009999999",
        paid_amount: 0,
        remaining_amount: 10000.0,
        clients: {
          id: "cli-2",
          boid: "1301010000002002",
          full_name: "SITA DEVI SHRESTHA",
          bank_name: "Rastriya Banijya Bank",
          bank_account_no: "1010100009999999",
        },
      },
    ];

    const report = await ReconciliationEngine.analyzeBankStatement(
      [
        {
          id: "txn-post-fy-2026",
          date: "2026-07-20",
          description: "8.5% RBB DEBENTURE 2083 INTEREST ASAR 2083",
          debit: 1402.09, // +0.01 NPR bank rounding diff vs 1402.08
          credit: 0,
          balance: 0,
          beneficiaryName: "HARI BAHADUR THAPA",
          accountNo: "1010100001234567",
          status: "ACSC",
          category: "PAYOUT_DEBIT",
          instructionId: "IPS-LOT2-0001",
        },
        {
          id: "txn-before-fy-2024",
          date: "2024-05-01", // BEFORE FY 2081/82 started (2024-07-01) — must NOT match
          description: "HISTORICAL PAYOUT",
          debit: 10000.0,
          credit: 0,
          balance: 0,
          beneficiaryName: "SITA DEVI SHRESTHA",
          accountNo: "1010100009999999",
          status: "ACSC",
          category: "PAYOUT_DEBIT",
          instructionId: "IPS-OLD-0002",
        },
      ],
      {
        companyId: "comp-rbb85",
        fileName: "IPS REPORT LOT 2 PUBLIC.xls",
        client: makeMockDb(interestRows),
      },
    );

    const postFyMatch = report.matches.find((m) => m.instructionId === "IPS-LOT2-0001");
    expect(postFyMatch?.status).toBe("Matched");
    expect(postFyMatch?.payableId).toBe("int-1");
    expect(postFyMatch?.matchMethod).toBe("bank_account_and_amount");

    const preFyMatch = report.matches.find((m) => m.instructionId === "IPS-OLD-0002");
    expect(preFyMatch?.status).not.toBe("Matched");
    expect(preFyMatch?.payableId ?? null).toBeNull();
  });

  it("P15: forwards back-dated bank transactionDate as payment_date in buildReconciliationResultsPayload", () => {
    const payload = buildReconciliationResultsPayload(
      {
        fileType: "bank_statement",
        sourceType: "bank_statement",
        fileName: "IPS_2024_BACKDATED.xls",
        categories: [],
        matches: [
          {
            id: "m-backdated-1",
            boid: "1301010000001001",
            shareholderName: "HARI BAHADUR THAPA",
            category: "ConnectIPS (ACSC)",
            kitta: 100,
            excelAmount: 1001.48,
            systemAmount: 1001.49,
            difference: -0.01,
            status: "Matched",
            clientId: "11111111-1111-4111-8111-111111111111",
            companyId: "22222222-2222-4222-8222-222222222222",
            payableType: "interest",
            payableId: "33333333-3333-4333-8333-333333333333",
            fiscalYear: "2080/81",
            transactionDate: "2024-08-15",
            instructionId: "IPS-HIST-001",
          },
        ],
        grandTotal: {
          totalRecords: 1,
          totalKitta: 100,
          totalGrossAmount: 1001.48,
          totalTaxAmount: 0,
          totalNetPayable: 1001.48,
          matchedRecords: 1,
          discrepancyCount: 0,
          pledgedCount: 0,
          rejectedCount: 0,
        },
        summary: {
          matchedFromPayable: 1,
          matchedFromPayment: 0,
          matchedFromBank: 0,
          partialMatches: 0,
          missingInSystem: 0,
          unmatchedBankTransactions: 0,
        },
      },
      undefined,
      "22222222-2222-4222-8222-222222222222",
      "interest",
    );

    expect(payload).toHaveLength(1);
    expect(payload[0].payment_date).toBe("2024-08-15");
    expect(payload[0].transaction_date).toBe("2024-08-15");
  });
});
