import { describe, it, expect, vi } from "vitest";
import * as XLSX from "xlsx";
import { BankErrorProcessorService, BankErrorRow } from "./bank-error-processor.service";

describe("BankErrorProcessorService", () => {
  it("should segregate bank rejection rows from bank response file", async () => {
    // Construct sample bank response data containing 1 success and 2 rejections
    const sampleHeaders = [
      "Instruction ID",
      "Beneficiary Name",
      "Account No",
      "Bank Name",
      "Amount",
      "Status",
      "Reject Remarks",
    ];
    const sampleRows = [
      [
        "0201260721JWX461",
        "Ram Bahadur Shrestha",
        "0123456789012345",
        "Nabil Bank",
        5000,
        "ACSC",
        "Success",
      ],
      [
        "0201260721JWX462",
        "Sita Devi Sharma",
        "0987654321098765",
        "Global IME Bank",
        3500,
        "RJCT",
        "Account Closed",
      ],
      [
        "0201260721JWX463",
        "Hari Prasad Thapa",
        "1122334455667788",
        "NIC Asia Bank",
        12000,
        "FAILED",
        "Invalid Account Number",
      ],
    ];

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([sampleHeaders, ...sampleRows]);
    XLSX.utils.book_append_sheet(wb, ws, "Returns");
    const buffer = XLSX.write(wb, { type: "array", bookType: "xlsx" });

    const file = new File([buffer], "ConnectIPS_Return_Batch.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    const parsed = await BankErrorProcessorService.parseBankResponseFile(file);

    expect(parsed.allRowsCount).toBe(3);
    expect(parsed.errorRows.length).toBe(2);

    // Verify first segregated error
    expect(parsed.errorRows[0].beneficiaryName).toBe("Sita Devi Sharma");
    expect(parsed.errorRows[0].instructionId).toBe("0201260721JWX462");
    expect(parsed.errorRows[0].amount).toBe(3500);
    expect(parsed.errorRows[0].errorReason).toBe("Account Closed");

    // Verify second segregated error
    expect(parsed.errorRows[1].beneficiaryName).toBe("Hari Prasad Thapa");
    expect(parsed.errorRows[1].instructionId).toBe("0201260721JWX463");
    expect(parsed.errorRows[1].amount).toBe(12000);
    expect(parsed.errorRows[1].errorReason).toBe("Invalid Account Number");
  });

  it("should handle error reports where status is headerless or named reason", async () => {
    const sampleHeaders = ["Client Name", "Account", "Payable Amount", "Error Message"];
    const sampleRows = [
      ["Krishna Bahadur", "5544332211009988", "15000.50", "Beneficiary Name Mismatch"],
    ];

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([sampleHeaders, ...sampleRows]);
    XLSX.utils.book_append_sheet(wb, ws, "Errors");
    const buffer = XLSX.write(wb, { type: "array", bookType: "xlsx" });

    const file = new File([buffer], "Bank_Rejections.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    const parsed = await BankErrorProcessorService.parseBankResponseFile(file);
    expect(parsed.errorRows.length).toBe(1);
    expect(parsed.errorRows[0].amount).toBe(15000.5);
    expect(parsed.errorRows[0].errorReason).toBe("Beneficiary Name Mismatch");
  });

  it("parses NCHL headerless 23-col ERROR REPORT, dot-dated late return, and CBS mismatch files cleanly", async () => {
    // 1. NCHL headerless 23-col BIFF structure
    const row = new Array(23).fill("");
    row[0] = "RBB MUTUAL FUND 1";
    row[1] = "82-83-DIV-RMF1";
    row[2] = 26.12;
    row[4] = "0333";
    row[6] = "SHANKAR PRASAD KHANAL";
    row[7] = "5207010008021";
    row[14] = "RBB MUTUAL FUND 1 ( CASH DIVIDEND )";
    row[15] = "1700100002650001";
    row[22] = "RBB MUTUAL FUND 1#8283#2026-10-05#RBB MUTUAL FUND 1#RBB";

    const errWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(errWb, XLSX.utils.aoa_to_sheet([row]), "Sheet1");
    const errFile = new File(
      [XLSX.write(errWb, { type: "array", bookType: "xlsx" })],
      "ERROR REPORT 2026.10.05.xlsx",
    );
    const errParsed = await BankErrorProcessorService.parseBankResponseFile(errFile);
    expect(errParsed.errorRows).toHaveLength(1);
    expect(errParsed.errorRows[0].beneficiaryName).toBe("SHANKAR PRASAD KHANAL");
    expect(errParsed.errorRows[0].accountNumber).toBe("5207010008021");
    expect(errParsed.errorRows[0].referenceId).toBe("82-83-DIV-RMF1");
    expect(errParsed.errorRows[0].amount).toBe(26.12);
    expect(errParsed.errorRows[0].errorReason).not.toContain("#");
    expect(errParsed.errorRows[0].errorReason).toContain("CIPS Error Report Rejection");

    // 2. Late return with Acct No / AcctName / CbsAcctName / A/c Status / IPS Status
    const lateWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      lateWb,
      XLSX.utils.aoa_to_sheet([
        [
          "File Id",
          "Session#",
          "Settlement Date",
          "Batch Id",
          "Txn Id",
          "Currency",
          "Txn Amt",
          "Acct No",
          "AcctName",
          "CbsAcctName",
          "Dr Bank Code",
          "Purpose",
          "A/c Status",
          "ISO Status",
          "IPS Status",
        ],
        [
          1235053,
          59879,
          46300,
          "261005X007LX",
          "02012610050052WD",
          "NPR",
          101.88,
          "9011050001761",
          "BISHNUDHAKAL",
          "BISHNUBHATTA",
          201,
          "DIVI",
          115,
          0,
          "ACSC",
        ],
      ]),
      "Sheet1",
    );
    const lateFile = new File(
      [XLSX.write(lateWb, { type: "array", bookType: "xlsx" })],
      "late return 1.xlsx",
    );
    const lateParsed = await BankErrorProcessorService.parseBankResponseFile(lateFile);
    expect(lateParsed.allRowsCount).toBe(1);
    expect(lateParsed.errorRows).toHaveLength(1);
    expect(lateParsed.errorRows[0].instructionId).toBe("02012610050052WD");
    expect(lateParsed.errorRows[0].accountNumber).toBe("9011050001761");
    expect(lateParsed.errorRows[0].beneficiaryName).toBe("BISHNUDHAKAL");
    expect(lateParsed.errorRows[0].amount).toBe(101.88);
    expect(lateParsed.errorRows[0].status).toBe("LATE_RETURN (ACSC)");
    expect(lateParsed.errorRows[0].errorReason).toContain("BISHNUBHATTA");
  });
});
