import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { BankParser, classifyReconciliationFile } from "./bank-parser";

// Helper to create a browser-compatible File mock
function createMockFile(content: string, name: string): File {
  return new File([content], name, { type: "text/plain" });
}

describe("BankParser Comprehensive Unit Tests", () => {
  it("parses standard CSV bank statement correctly", async () => {
    const csvContent = [
      "Date,Description,Debit,Credit,Balance,Account No,Beneficiary Name,Status",
      "2026-01-15,Dividend Payout Batch 1,50000.00,0.00,1000000.00,00100100234,Ram Bahadur Shrestha,Success",
      "2026-01-16,Dividend Payout Batch 1,25000.00,0.00,975000.00,00100100567,Sita Kumari KC,Success",
    ].join("\n");

    const file = createMockFile(csvContent, "statement.csv");
    const txs = await BankParser.parseBankStatement(file);

    expect(txs).toHaveLength(2);
    expect(txs[0].date).toBe("2026-01-15");
    expect(txs[0].debit).toBe(50000);
    expect(txs[0].credit).toBe(0);
    expect(txs[0].balance).toBe(1000000);
    expect(txs[0].accountNo).toBe("00100100234");
    expect(txs[0].beneficiaryName).toBe("Ram Bahadur Shrestha");
    expect(txs[0].category).toBe("PAYOUT_DEBIT");

    expect(txs[1].debit).toBe(25000);
    expect(txs[1].beneficiaryName).toBe("Sita Kumari KC");
  });

  it("handles Nepal-specific currency strings and parentheses for negative values", async () => {
    const csvContent = [
      "Date,Particulars,Withdrawal,Deposit,Balance",
      '2026-02-01,Fund Inward,0,"NPRs 500,000.00",500000',
      '2026-02-02,Return of Unpaid Dividend,0,"12,345.50",512345.50',
    ].join("\n");

    const file = createMockFile(csvContent, "rbb_statement.csv");
    const txs = await BankParser.parseBankStatement(file);

    expect(txs).toHaveLength(2);
    expect(txs[0].credit).toBe(500000);
    expect(txs[1].credit).toBe(12345.5);
  });

  it("correctly identifies REJECT_RETURN transactions", async () => {
    const csvContent = [
      "Date,Description,Debit,Credit,Balance",
      "2026-03-01,ACH RET INCORRECT A/C NUMBER,0,1500.00,101500.00",
      "2026-03-02,ACH REJECT BOID MISMATCH,0,2500.00,104000.00",
    ].join("\n");

    const file = createMockFile(csvContent, "rejects.csv");
    const txs = await BankParser.parseBankStatement(file);

    expect(txs).toHaveLength(2);
    expect(txs[0].category).toBe("REJECT_RETURN");
    expect(txs[0].status).toBe("Rejected");
    expect(txs[1].category).toBe("REJECT_RETURN");
  });

  it("filters out NRB circular sweep entries when includeCircularSweeps is false", async () => {
    const csvContent = [
      "Date,Description,Debit,Credit,Balance",
      "2026-03-05,NRB CIRCULAR SWEEP TO POOL,100000,0,0",
      "2026-03-05,NORMAL DIVIDEND PAYOUT,5000,0,95000",
    ].join("\n");

    const file = createMockFile(csvContent, "circular.csv");
    const txsFiltered = await BankParser.parseBankStatement(file, { includeCircularSweeps: false });
    expect(txsFiltered).toHaveLength(1);
    expect(txsFiltered[0].description).toBe("NORMAL DIVIDEND PAYOUT");

    const txsIncluded = await BankParser.parseBankStatement(file, { includeCircularSweeps: true });
    expect(txsIncluded).toHaveLength(2);
    expect(txsIncluded[0].category).toBe("NRB_CIRCULAR");
  });

  it("skips summary and header rows gracefully", async () => {
    const csvContent = [
      "Transaction Date,Narration,Withdraw,Deposit,Balance",
      "2026-04-01,OPENING BALANCE,0,0,100000",
      "2026-04-02,Valid Payout,4500,0,95500",
      "2026-04-03,CLOSING BALANCE,0,0,95500",
      "TOTAL,,,4500,",
    ].join("\n");

    const file = createMockFile(csvContent, "with_totals.csv");
    const txs = await BankParser.parseBankStatement(file);

    expect(txs).toHaveLength(1);
    expect(txs[0].description).toBe("Valid Payout");
    expect(txs[0].debit).toBe(4500);
  });

  it("handles dates in DD/MM/YYYY format and converts to ISO standard", async () => {
    const csvContent = [
      "Date,Description,Debit,Credit,Balance",
      "15/04/2026,Coupon Payout,1000,0,99000",
    ].join("\n");

    const file = createMockFile(csvContent, "dates.csv");
    const txs = await BankParser.parseBankStatement(file);

    expect(txs).toHaveLength(1);
    expect(txs[0].date).toBe("2026-04-15");
  });

  it("handles amounts with CR / DR suffixes cleanly", async () => {
    const csvContent = [
      "Date,Description,Debit,Credit,Balance",
      "2026-04-15,Dividend Payout,1500.00 DR,0.00,50000.00 CR",
    ].join("\n");

    const file = createMockFile(csvContent, "cr_dr.csv");
    const txs = await BankParser.parseBankStatement(file);

    expect(txs).toHaveLength(1);
    expect(txs[0].debit).toBe(1500);
    expect(txs[0].balance).toBe(50000);
  });

  it("preserves identical payouts within the same file and deduplicates across files", async () => {
    // File 1 has two identical dividend amounts to different people or multiple payouts
    const file1Content = [
      "Date,Description,Debit,Credit,Balance,Account No",
      "2026-04-15,Dividend Payout,1000,0,50000,001001",
      "2026-04-15,Dividend Payout,1000,0,49000,001002",
    ].join("\n");

    // File 2 has an instructionId that matches an existing transaction
    const file2Content = [
      "Date,Description,Debit,Credit,Balance,Instruction ID",
      "2026-04-15,Dividend Payout,1000,0,48000,INST-9999",
      "2026-04-15,Dividend Payout,1000,0,48000,INST-9999", // duplicate instruction in file 2
    ].join("\n");

    const file1 = createMockFile(file1Content, "batch1.csv");
    const file2 = createMockFile(file2Content, "batch2.csv");

    const txs = await BankParser.parseMultipleFiles([file1, file2]);

    // File 1 must keep BOTH rows (no false intra-file deduplication)
    expect(txs.filter((t) => t.fileName === "batch1.csv")).toHaveLength(2);
    // File 2 must have deduplicated the duplicate instructionId across rows
    expect(txs.filter((t) => t.fileName === "batch2.csv")).toHaveLength(1);
    expect(txs).toHaveLength(3);
  });

  it("maps single amount column payout settlement to debit", async () => {
    const csvContent = [
      "Date,Particulars,Amount,Account No,Beneficiary Name,Status",
      "2026-04-15,Dividend Payout Batch 2,2500.00,00100100777,Hari Prasad,ACSC",
    ].join("\n");

    const file = createMockFile(csvContent, "connectips_settlement.csv");
    const txs = await BankParser.parseBankStatement(file);

    expect(txs).toHaveLength(1);
    expect(txs[0].debit).toBe(2500);
    expect(txs[0].credit).toBe(0);
    expect(txs[0].category).toBe("PAYOUT_DEBIT");
  });

  it("prioritizes ConnectIPS transId when transId matches NCHL pattern", async () => {
    const csvContent = [
      "statusId,achStatus.description,transId,endtoEndID,amount,instructionID",
      ",Accepted Settlement Completed,02012610030097PR,82-83-DIV-RMF2,8550,RBB MUTUAL FUND 2",
    ].join("\n");

    const file = createMockFile(csvContent, "nchl_export.csv");
    const txs = await BankParser.parseBankStatement(file);

    expect(txs).toHaveLength(1);
    expect(txs[0].instructionId).toBe("02012610030097PR");
    expect(txs[0].debit).toBe(8550);
  });

  it("extracts statement metadata and verifies opening + credit - debit = closing", async () => {
    const csvContent = [
      "Bank: Rastriya Banijya Bank",
      "Account No: 1090100000001001",
      "Opening Balance: 100000.00",
      "Closing Balance: 85000.00",
      "Date,Description,Debit,Credit,Balance",
      "2026-04-10,Payout 1,10000.00,0.00,90000.00",
      "2026-04-11,Payout 2,10000.00,0.00,80000.00",
      "2026-04-12,Bounce Credit,0.00,5000.00,85000.00",
    ].join("\n");

    const file = createMockFile(csvContent, "statement_with_header.csv");
    const res = await BankParser.parseBankStatementWithMetadata(file);

    expect(res.transactions).toHaveLength(3);
    expect(res.metadata.bankName).toBe("Rastriya Banijya Bank Ltd.");
    expect(res.metadata.accountNo).toBe("1090100000001001");
    expect(res.metadata.openingBalance).toBe(100000);
    expect(res.metadata.closingBalance).toBe(85000);
    expect(res.metadata.totalDebit).toBe(20000);
    expect(res.metadata.totalCredit).toBe(5000);
    expect(res.metadata.calculatedClosingBalance).toBe(85000);
    expect(res.metadata.isBalanced).toBe(true);
    expect(res.metadata.balanceDifference).toBe(0);
  });

  it("multi-file provenance tracks individual files and consolidates metadata", async () => {
    const csv1 = [
      "Bank: RBB",
      "Opening Balance: 50000",
      "Closing Balance: 40000",
      "Date,Description,Debit,Credit,Balance",
      "2026-04-10,Lot 1 Debit,10000,0,40000",
    ].join("\n");

    const csv2 = [
      "Date,Description,Debit,Credit,Balance",
      "2026-04-11,Lot 2 Debit,5000,0,35000",
    ].join("\n");

    const file1 = createMockFile(csv1, "file1.csv");
    const file2 = createMockFile(csv2, "file2.csv");

    const provenance = await BankParser.parseMultipleFilesWithProvenance([file1, file2]);
    expect(provenance.transactions).toHaveLength(2);
    expect(provenance.fileStatuses).toHaveLength(2);
    expect(provenance.hasFailures).toBe(false);
    expect(provenance.statementMetadata?.totalDebit).toBe(15000);
  });

  it("preserves repeating multi-day NRB circular sweeps with identical account reference inside one statement", async () => {
    const csv = [
      "Bank: RBB",
      "Opening Balance: 3000",
      "Closing Balance: 3000",
      "Date,Description,Debit,Credit,Balance",
      "2026-07-02,: 1700100000019006 NRB CIRCULAR,1952928.80,0,3000",
      "2026-07-02,: 1700100000019006 NRB CIRCULAR,0,1952928.80,1955928.80",
      "2026-07-03,: 1700100000019006 NRB CIRCULAR,1952928.80,0,3000",
      "2026-07-03,: 1700100000019006 NRB CIRCULAR,0,1952928.80,1955928.80",
    ].join("\n");

    const file = createMockFile(csv, "rbb_circular_multi_day.csv");
    const provenance = await BankParser.parseMultipleFilesWithProvenance([file], {
      includeCircularSweeps: true,
    });
    expect(provenance.transactions).toHaveLength(4);
    expect(provenance.statementMetadata?.isBalanced).toBe(true);
    expect(provenance.statementMetadata?.balanceDifference).toBe(0);
  });

  it("classifies RBB MF Electronic Account Statement named Cash Dividend as bank_statement and skips Excel SUM footers", async () => {
    const stmtWb = XLSX.utils.book_new();
    const stmtSheet = XLSX.utils.aoa_to_sheet([
      ["", "", "ELECTRONIC ACCOUNT STATEMENT", "", "", "", "", ""],
      [],
      [],
      ["", "Account Holder's Name:", "RBB MUTUAL FUND 2(CASH DIVIDEND)", "From:", "2026-07-17"],
      ["", "Account Number:", "1700100002651001", "To:", "2026-10-27"],
      [],
      ["", "Account Interest Rate:", "0.0%", "Opening Balance:", "3,000.00"],
      ["", "Accrued Interest:", "0.00", "Closing Balance:", "2,723,860.34"],
      ["", "Currency Code:", "NPR"],
      [],
      [],
      ["ID", "TRANSACTION DATE", "DESC 1", "DESC 2", "DESC 3", "WITHDRAW", "DEPOSIT", "BALANCE"],
      ["", "2026-07-17", "Opening Balance", "-", "-", "-", "-", "3,000.00"],
      [
        "1",
        "2026-10-27 00:00:00",
        ": 1700100000037006",
        "-",
        "NRB CIRCULAR",
        "-",
        "2,720,860.34",
        "2,723,860.34",
      ],
    ]);
    XLSX.utils.book_append_sheet(stmtWb, stmtSheet, "Statement");
    const stmtFile = new File(
      [XLSX.write(stmtWb, { type: "array", bookType: "xlsx" })],
      "RBB MF 2 Cash Dividend.xlsx",
    );
    expect(await classifyReconciliationFile(stmtFile)).toBe("bank_statement");

    // Verify NCHL late return: dot date, endToEndId, A/c Status vs IPS Status, and SUM footer skip
    const lateWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      lateWb,
      XLSX.utils.aoa_to_sheet([
        [
          "File Id",
          "Settlement Date",
          "Txn Id",
          "endtoEndID",
          "Txn Amt",
          "Acct No",
          "AcctName",
          "A/c Status",
          "IPS Status",
        ],
        [
          1,
          "2026.10.05",
          "02012610050052WD",
          "82-83_DIV_RMF1",
          101.88,
          "9011050001761",
          "BISHNUDHAKAL",
          "115",
          "ACSC",
        ],
        ["", "", "", "", 101.88, "", "", "", ""], // Excel SUM footer row
      ]),
      "RBB LATE RTN",
    );
    const lateFile = new File(
      [XLSX.write(lateWb, { type: "array", bookType: "xlsx" })],
      "20261005 late rtn.xlsx",
    );
    const parsedLate = await BankParser.parseBankStatement(lateFile);
    expect(parsedLate).toHaveLength(1);
    expect(parsedLate[0].date).toBe("2026-10-05");
    expect(parsedLate[0].accountNo).toBe("9011050001761");
    expect(parsedLate[0].beneficiaryName).toBe("BISHNUDHAKAL");
    expect(parsedLate[0].status).toBe("ACSC");
    expect(parsedLate[0].endToEndId).toBe("82-83_DIV_RMF1");
  });

  it("keeps statementMetadata balanced when NRB circular sweeps are excluded from payout transactions", async () => {
    const csv = [
      "Bank: RBB",
      "Opening Balance: 3000.00",
      "Closing Balance: 1955928.80",
      "Date,Description,Debit,Credit,Balance",
      "2026-08-13,: 1700100000019006 NRB CIRCULAR,0,1952928.80,1955928.80",
      "2026-08-12,: 1700100000019006 NRB CIRCULAR,1952928.80,0,3000.00",
      "2026-08-12,: 1700100000019006 NRB CIRCULAR,0,1952928.80,1955928.80",
      "2026-08-10,DIVIDEND PAYOUT,1000.00,0,1954928.80",
      "2026-08-10,FUNDING CREDIT,0,1000.00,1955928.80",
    ].join("\n");

    const file = createMockFile(csv, "rbb_statement_with_sweeps.csv");
    const provenance = await BankParser.parseMultipleFilesWithProvenance([file]);

    expect(provenance.transactions).toHaveLength(2);
    expect(provenance.statementMetadata?.isBalanced).toBe(true);
    expect(provenance.statementMetadata?.balanceDifference).toBe(0);
    expect(provenance.statementMetadata?.calculatedClosingBalance).toBeCloseTo(1955928.8, 2);
  });
});
