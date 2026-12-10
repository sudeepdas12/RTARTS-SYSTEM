import * as XLSX from "xlsx";
import { computeSha256 } from "./crypto-hash";
import {
  detectStandardBankFormat,
  parseIso20022Xml,
  parseSwiftMt940,
} from "./bank-standard-parsers";

const parseCsvRow = (row: string): string[] => {
  const values: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < row.length; i += 1) {
    const char = row[i];
    if (char === '"') {
      if (inQuotes && i + 1 < row.length && row[i + 1] === '"') {
        current += '"';
        i += 1; // skip second quote in escaped pair ""
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (char === "," && !inQuotes) {
      values.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  values.push(current.trim());
  return values;
};

const normalizeAmount = (value: string | number | undefined | null): number => {
  if (value === undefined || value === null) return 0;
  if (typeof value === "number") return value;
  let str = String(value).trim();
  // Detect DR/CR suffix before stripping so we can negate debits
  const isDr = /DR$/i.test(str);
  str = str
    .replace(/[,\s]/g, "")
    .replace(/\(\s*([\d.]+)\s*\)/, "-$1")
    .replace(/(?:CR|DR)$/i, "");
  // Handle "NPRs 25679.85" format
  const nprMatch = str.match(/NPRs?\s*([\d.]+)/i);
  const num = Number(nprMatch ? nprMatch[1] : str);
  if (Number.isNaN(num)) return 0;
  // DR = debit = money out = negative; CR = credit = money in = positive
  return isDr ? -Math.abs(num) : num;
};

const formatDateParts = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

const normalizeDate = (raw: string | number | undefined | null | Date): string => {
  if (!raw) return "";
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return "";
    return formatDateParts(raw.getFullYear(), raw.getMonth() + 1, raw.getDate());
  }
  if (typeof raw === "number") {
    // Handle 5-digit Excel serial dates (approx 1954 to 2077)
    if (raw >= 20000 && raw <= 70000) {
      const excelEpoch = new Date(Date.UTC(1899, 11, 30));
      const date = new Date(excelEpoch.getTime() + raw * 86400000);
      return formatDateParts(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
    }
  }
  const str = String(raw).trim();
  if (/^\d{5}$/.test(str)) {
    const serial = Number(str);
    if (serial >= 20000 && serial <= 70000) {
      const excelEpoch = new Date(Date.UTC(1899, 11, 30));
      const date = new Date(excelEpoch.getTime() + serial * 86400000);
      return formatDateParts(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
    }
  }
  // Handle named months e.g. "15-Aug-2024", "15-AUG-24", "15 Aug 2024"
  const MONTH_MAP: Record<string, string> = {
    jan: "01",
    feb: "02",
    mar: "03",
    apr: "04",
    may: "05",
    jun: "06",
    jul: "07",
    aug: "08",
    sep: "09",
    oct: "10",
    nov: "11",
    dec: "12",
  };
  const monMatch = str.match(/^(\d{1,2})[-/\s]([A-Za-z]{3,9})[-/\s](\d{2,4})$/);
  if (monMatch) {
    const d = monMatch[1].padStart(2, "0");
    const mStr = monMatch[2].slice(0, 3).toLowerCase();
    const m = MONTH_MAP[mStr];
    let y = monMatch[3];
    if (y.length === 2) y = `20${y}`;
    if (m) return `${y}-${m}-${d}`;
  }

  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(str)) {
    const parts = str.split(/[-/.]/);
    return `${parts[0]}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
  }
  if (/^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$/.test(str)) {
    const parts = str.split(/[-/.]/);
    const n1 = parseInt(parts[0], 10);
    const n2 = parseInt(parts[1], 10);
    const y = parts[2];
    if (n1 > 12 && n2 <= 12) {
      // Unambiguously DD/MM/YYYY
      return `${y}-${String(n2).padStart(2, "0")}-${String(n1).padStart(2, "0")}`;
    } else if (n2 > 12 && n1 <= 12) {
      // Unambiguously MM/DD/YYYY
      return `${y}-${String(n1).padStart(2, "0")}-${String(n2).padStart(2, "0")}`;
    } else {
      // Default to DD/MM/YYYY (standard in Nepal banking / NCHL / ConnectIPS)
      return `${y}-${String(n2).padStart(2, "0")}-${String(n1).padStart(2, "0")}`;
    }
  }
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return formatDateParts(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate());
  }
  return str;
};

const cleanPattern = (str: string) => str.toLowerCase().replace(/[^a-z0-9]/g, "");

const findColumnIndexByPriority = (
  header: string[],
  patternGroups: string[][],
  excludePatterns: string[] = [],
): number => {
  const cleanExcludes = excludePatterns.map((ex) => cleanPattern(ex));
  for (const group of patternGroups) {
    const idx = header.findIndex((col) => {
      const cleanCol = cleanPattern(col);
      const lowerCol = col.toLowerCase().trim();
      if (
        cleanExcludes.some((ex) => cleanCol === ex || cleanCol.includes(ex)) ||
        excludePatterns.some((ex) => lowerCol === ex || lowerCol.includes(ex))
      ) {
        return false;
      }
      return group.some((pattern) => {
        const cleanPat = cleanPattern(pattern);
        const lowerPat = pattern.toLowerCase().trim();
        if (cleanCol === cleanPat || lowerCol === lowerPat) return true;
        // Avoid short substrings (<= 3 chars, e.g. "ac", "a/c", "amt") matching inside words like "transactiondate"
        if (cleanPat.length <= 3) {
          const regex = new RegExp(`\\b${cleanPat}\\b|\\ba/c\\b`, "i");
          return regex.test(col);
        }
        return cleanCol.includes(cleanPat) || lowerCol.includes(lowerPat);
      });
    });
    if (idx >= 0) return idx;
  }
  return -1;
};

const findColumnIndex = (header: string[], patterns: string[]): number => {
  return findColumnIndexByPriority(header, [patterns]);
};

export interface BankTransaction {
  id: string;
  date: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
  bankName?: string;
  accountNo?: string;
  boid?: string;
  beneficiaryName?: string;
  status?: string; // e.g. 'ACSC', 'RJCT', 'Success', 'Rejected'
  referenceId?: string;
  endToEndId?: string;
  batchId?: string;
  instructionId?: string;
  fileName?: string;
  category?:
    | "PAYOUT_DEBIT"
    | "REJECT_RETURN"
    | "FUNDING_DEPOSIT"
    | "BANK_CHARGES"
    | "NRB_CIRCULAR"
    | "OTHER";
  isLiquiditySweep?: boolean;
  accountHolder?: string;
  transactionFingerprint?: string;
}

export interface StatementMetadata {
  bankName?: string;
  accountNo?: string;
  accountHolder?: string;
  openingBalance?: number;
  closingBalance?: number;
  fromDate?: string;
  toDate?: string;
  currency?: string;
  totalDebit?: number;
  totalCredit?: number;
  ledgerDebit?: number;
  ledgerCredit?: number;
  calculatedClosingBalance?: number;
  balanceDifference?: number;
  isBalanced?: boolean;
}

export interface FileParseStatus {
  file: File;
  fileName: string;
  fileHash: string;
  status: "parsed" | "empty" | "failed" | "duplicate";
  transactionCount: number;
  rejectedCount: number;
  acceptedCount: number;
  selectedSheet?: string;
  availableSheets?: string[];
  metadata?: StatementMetadata;
  error?: string;
}

export interface FileVariantWarning {
  fileA: string;
  fileB: string;
  countA: number;
  countB: number;
  reason: string;
}

export interface ParseMultipleFilesResult {
  transactions: BankTransaction[];
  perFileTransactions: Map<File, BankTransaction[]>;
  fileStatuses: FileParseStatus[];
  hasFailures: boolean;
  duplicateCount: number;
  variantWarnings: FileVariantWarning[];
  statementMetadata?: StatementMetadata;
}

/**
 * Classifies a file as either a bank settlement / statement report, a shareholder payable registry,
 * or ambiguous (fails closed to prevent misinterpretation).
 */
export async function classifyReconciliationFile(
  file: File,
): Promise<"bank_statement" | "shareholder_registry" | "ambiguous"> {
  const name = file.name.toLowerCase();
  const isSpreadsheet = /\.(xlsx|xls|csv|xlsm)$/i.test(file.name);

  if (/\.(xml|mt940|sta|940|txt)$/i.test(name)) {
    try {
      const sampleText = await file.slice(0, 8192).text();
      if (detectStandardBankFormat(sampleText, file.name)) {
        return "bank_statement";
      }
    } catch {
      // fall through to standard inspection
    }
  }

  // 1. Inspect first 25 rows across up to 3 sheets - content inspection is the most deterministic classifier
  try {
    const buffer = await file.arrayBuffer();
    const wb = XLSX.read(buffer, { type: "array", sheetRows: 25, dense: true });
    if (!wb.SheetNames || wb.SheetNames.length === 0) {
      if (isSpreadsheet) {
        return "ambiguous";
      }
    } else {
      let hasBankHeaders = false;
      let hasRegistryHeaders = false;

      for (const sheetName of wb.SheetNames.slice(0, 3)) {
        const sheet = wb.Sheets[sheetName];
        if (!sheet) continue;
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 }) as any[][];
        const headerStr = rows
          .slice(0, 24)
          .flat()
          .map((v) => String(v || "").toLowerCase())
          .join(" ");

        const firstRow = rows[0];
        const isHeaderlessCipsReject =
          Array.isArray(firstRow) &&
          firstRow.length >= 8 &&
          typeof firstRow[2] === "number" &&
          (String(firstRow[0] || "")
            .toUpperCase()
            .includes("MUTUAL FUND") ||
            String(firstRow[1] || "")
              .toUpperCase()
              .includes("DIV") ||
            String(firstRow[1] || "")
              .toUpperCase()
              .includes("INT"));

        if (
          isHeaderlessCipsReject ||
          headerStr.includes("electronic account statement") ||
          (headerStr.includes("account statement") && headerStr.includes("balance")) ||
          (headerStr.includes("opening balance") && headerStr.includes("closing balance")) ||
          headerStr.includes("instruction") ||
          headerStr.includes("transid") ||
          headerStr.includes("transaction id") ||
          headerStr.includes("creditor") ||
          headerStr.includes("waive fee") ||
          headerStr.includes("batch id") ||
          headerStr.includes("batch.sessionid") ||
          headerStr.includes("endtoendid") ||
          headerStr.includes("achstatus") ||
          headerStr.includes("ips status") ||
          headerStr.includes("cbsacctname") ||
          headerStr.includes("nchl") ||
          headerStr.includes("connectips") ||
          headerStr.includes("late rtn") ||
          headerStr.includes("late return") ||
          (/\bdebit\b/.test(headerStr) && /\bcredit\b/.test(headerStr)) ||
          (/\bwithdraw\b/.test(headerStr) &&
            /\bdeposit\b/.test(headerStr) &&
            /\bbalance\b/.test(headerStr))
        ) {
          hasBankHeaders = true;
        }

        if (
          headerStr.includes("boid") ||
          headerStr.includes("shareholder") ||
          headerStr.includes("unit holder") ||
          headerStr.includes("unitholder") ||
          headerStr.includes("kitta") ||
          headerStr.includes("folio") ||
          headerStr.includes("units held") ||
          headerStr.includes("gross dividend") ||
          headerStr.includes("gross interest") ||
          headerStr.includes("distribution amount")
        ) {
          hasRegistryHeaders = true;
        }
      }

      if (hasBankHeaders && !hasRegistryHeaders) {
        return "bank_statement";
      }
      if (hasRegistryHeaders && !hasBankHeaders) {
        return "shareholder_registry";
      }
    }
  } catch {
    // If workbook inspection fails on a spreadsheet file, fail closed
    if (isSpreadsheet) {
      return "ambiguous";
    }
  }

  // 2. Strict filename heuristics (WITHOUT "debenture", which belongs to registries/instruments)
  const bankKeywords = [
    "ips",
    "nchl",
    "connectips",
    "settlement",
    "late rtn",
    "late return",
    "late_rtn",
    "error report",
    "mer",
    "statement",
    "payout",
  ];

  const registryKeywords = [
    "registry",
    "shareholder",
    "dividend",
    "interest payable",
    "payable",
    "boid",
    "kitta",
    "demat",
  ];

  const matchesBank = bankKeywords.some((kw) => name.includes(kw));
  const matchesRegistry = registryKeywords.some((kw) => name.includes(kw));

  if (matchesBank && !matchesRegistry) {
    return "bank_statement";
  }
  if (matchesRegistry && !matchesBank) {
    return "shareholder_registry";
  }

  // 3. Fail closed if indeterminate
  return "ambiguous";
}

function normalizeTxnStatus(
  rawStatus?: string,
  isReject?: boolean,
  defaultRejectStatus: "RJCT" | "Rejected" = "RJCT",
): string | undefined {
  const clean = String(rawStatus || "").trim();
  const upper = clean.toUpperCase();
  if (/ACCEPTED\s*SETTLEMENT\s*COMPLETED/.test(upper) || upper === "ACSC") {
    return "ACSC";
  }
  if (upper === "RJCT" || upper === "REJECTED" || upper === "FAILED") {
    return clean.toUpperCase() === "RJCT" ? "RJCT" : clean;
  }
  if (!clean) return isReject ? defaultRejectStatus : undefined;
  return clean;
}

export const BankParser = {
  /**
   * Parse a bank statement or ACH payment settlement report.
   * Supports:
   *  - CSV/TXT bank statements (date, description, debit, credit, balance)
   *  - Excel (.xls/.xlsx) ACH settlement reports & ConnectIPS files
   *  - RBB and commercial bank Electronic Account Statements (with header metadata, circular sweep filtering)
   */
  /**
   * Parse a bank statement or ACH payment settlement report and return transactions with balance metadata.
   */
  async parseBankStatementWithMetadata(
    file: File,
    options: { includeCircularSweeps?: boolean } = {},
  ): Promise<{ transactions: BankTransaction[]; metadata: StatementMetadata }> {
    const fileName = file.name.toLowerCase();
    const isExcel =
      fileName.endsWith(".xls") || fileName.endsWith(".xlsx") || fileName.endsWith(".xlsm");

    if (isExcel) {
      return this.parseExcelSettlementWithMetadata(file, options);
    }

    if (/\.(xml|mt940|sta|940|txt)$/i.test(fileName)) {
      const rawText = await file.text();
      const stdFormat = detectStandardBankFormat(rawText, file.name);
      if (stdFormat === "iso20022") {
        return parseIso20022Xml(rawText, file.name);
      }
      if (stdFormat === "mt940") {
        return parseSwiftMt940(rawText, file.name);
      }
    }

    return this.parseCsvStatementWithMetadata(file, options);
  },

  /**
   * Parse a bank statement or ACH payment settlement report.
   * Supports:
   *  - CSV/TXT bank statements (date, description, debit, credit, balance)
   *  - Excel (.xls/.xlsx) ACH settlement reports & ConnectIPS files
   *  - RBB and commercial bank Electronic Account Statements (with header metadata, circular sweep filtering)
   */
  async parseBankStatement(
    file: File,
    options: { includeCircularSweeps?: boolean } = {},
  ): Promise<BankTransaction[]> {
    const { transactions } = await this.parseBankStatementWithMetadata(file, options);
    return transactions;
  },

  /**
   * Parse CSV/TXT bank statements with multi-row metadata extraction and balance calculations.
   */
  async parseCsvStatementWithMetadata(
    file: File,
    options: { includeCircularSweeps?: boolean } = {},
  ): Promise<{ transactions: BankTransaction[]; metadata: StatementMetadata }> {
    const text = await file.text();
    const lines = text.split(/\r?\n/).filter((line) => line.trim());
    if (!lines.length) {
      return {
        transactions: [],
        metadata: {
          bankName: "Commercial Bank",
          accountNo: "Statement Account",
          totalDebit: 0,
          totalCredit: 0,
          isBalanced: true,
        },
      };
    }

    let headerRowIndex = 0;
    let detectedAccountHolder = "";
    let detectedAccountNo = "";
    let detectedOpeningBalance: number | undefined = undefined;
    let detectedClosingBalance: number | undefined = undefined;
    let detectedFromDate: string | undefined = undefined;
    let detectedToDate: string | undefined = undefined;
    const detectedCurrency = "NPR";
    let detectedBankName = "";

    // Scan the first 25 lines for metadata and locate the actual table header row
    for (let i = 0; i < Math.min(25, lines.length); i++) {
      const lineStr = lines[i];
      const cols = parseCsvRow(lineStr);
      const textRow = cols.join(" ").trim();
      const upperRow = textRow.toUpperCase();

      if (upperRow.includes("ACCOUNT HOLDER") || upperRow.includes("ACCOUNT NAME")) {
        const m = textRow.match(
          /Account\s*(?:Holder's\s*)?Name:\s*([^,;:]+?)(?:\s+From:|\s+To:|$)/i,
        );
        if (m && m[1]) detectedAccountHolder = m[1].trim();
      }
      if (upperRow.includes("ACCOUNT NO") || upperRow.includes("ACCOUNT NUMBER")) {
        const m = textRow.match(/Account\s*(?:Number|No):\s*([0-9A-Za-z]+)/i);
        if (m && m[1]) detectedAccountNo = m[1].trim();
      }
      if (upperRow.includes("OPENING BALANCE")) {
        const m = textRow.match(/Opening\s*Balance:\s*([0-9,.]+)/i);
        if (m && m[1]) detectedOpeningBalance = normalizeAmount(m[1]);
      }
      if (upperRow.includes("CLOSING BALANCE")) {
        const m = textRow.match(/Closing\s*Balance:\s*([0-9,.]+)/i);
        if (m && m[1]) detectedClosingBalance = normalizeAmount(m[1]);
      }
      if (upperRow.includes("FROM:")) {
        const m = textRow.match(/From:\s*([0-9\-/.]+)/i);
        if (m && m[1]) detectedFromDate = normalizeDate(m[1]);
      }
      if (upperRow.includes("TO:")) {
        const m = textRow.match(/To:\s*([0-9\-/.]+)/i);
        if (m && m[1]) detectedToDate = normalizeDate(m[1]);
      }
      if (/RBB|Rastriya Banijya/i.test(textRow)) {
        detectedBankName = "Rastriya Banijya Bank Ltd.";
      } else if (/Sanima/i.test(textRow)) {
        detectedBankName = "Sanima Bank Ltd.";
      } else if (/Nabil/i.test(textRow)) {
        detectedBankName = "Nabil Bank Ltd.";
      } else if (/Global IME/i.test(textRow)) {
        detectedBankName = "Global IME Bank Ltd.";
      } else if (/ConnectIPS|NCHL/i.test(textRow)) {
        detectedBankName = "Nepal Clearing House Ltd. (ConnectIPS)";
      }

      // Check if this row is the table header
      const cleanCols = cols.map((c) => cleanPattern(c));
      const hasDateCol = cleanCols.some(
        (c) => c.includes("date") || c.includes("txndate") || c.includes("settlement"),
      );
      const hasStatusOrInstrCol = cleanCols.some(
        (c) => c.includes("status") || c.includes("instruction") || c.includes("beneficiary"),
      );
      const hasAmtOrDesc = cleanCols.some(
        (c) =>
          c.includes("desc") ||
          c.includes("particular") ||
          c.includes("withdraw") ||
          c.includes("debit") ||
          c.includes("amount") ||
          c.includes("deposit") ||
          c.includes("credit") ||
          c.includes("balance") ||
          c.includes("txnamt") ||
          c.includes("amt"),
      );
      if ((hasDateCol || hasStatusOrInstrCol) && hasAmtOrDesc) {
        headerRowIndex = i;
        break;
      }
    }

    const headerRow = parseCsvRow(lines[headerRowIndex]);
    const indices = {
      date: findColumnIndexByPriority(headerRow, [
        ["settlementdt", "settlement date", "created on", "transaction date", "date"],
      ]),
      description: findColumnIndexByPriority(headerRow, [
        [
          "remarks",
          "particulars",
          "instructionid",
          "instruction id",
          "description",
          "narration",
          "endtoendid",
        ],
      ]),
      debit: findColumnIndexByPriority(headerRow, [["debit", "withdrawal", "withdraw", "payment"]]),
      credit: findColumnIndexByPriority(headerRow, [
        ["transaction amount", "transactionamount", "amt"],
        ["credit", "deposit", "amount", "net amount"],
      ]),
      amount: findColumnIndexByPriority(headerRow, [
        ["transaction amount", "transactionamount", "amt", "txnamt", "txn amt"],
        ["amount", "net amount"],
      ]),
      balance: findColumnIndexByPriority(headerRow, [["balance"]]),
      bankName: findColumnIndexByPriority(headerRow, [
        ["creditor bank", "creditorbank", "creditor agent", "creditoragent", "instgbranch"],
        ["dr bank code", "bank code", "bank name", "bank"],
      ]),
      accountNo: findColumnIndexByPriority(
        headerRow,
        [
          ["creditor account", "creditoraccount", "beneficiary account", "acct no", "acctno"],
          ["account no", "account number", "a/c", "account"],
          ["debtor account", "debtoraccount"],
        ],
        ["a/c status", "ac status", "account status", "acct status"],
      ),
      beneficiaryName: findColumnIndexByPriority(headerRow, [
        ["creditor name", "creditorname", "beneficiary name", "payee name"],
        ["name", "shareholder name", "beneficiary"],
        ["acctname", "acct name", "cbsacctname", "account name"],
        ["debtor name", "debtorname"],
      ]),
      debtorName: findColumnIndexByPriority(headerRow, [["debtor name", "debtorname"]]),
      status: findColumnIndexByPriority(
        headerRow,
        [
          [
            "ips status",
            "credit status",
            "creditstatus",
            "achstatus.description",
            "ach status",
            "achstatus",
            "tx status",
            "txn status",
          ],
          ["status"],
        ],
        ["a/c status", "ac status", "iso status", "statusid", "status id", "replystatus"],
      ),
      transId: findColumnIndexByPriority(headerRow, [
        ["transid", "transaction id", "transactionid", "txn id", "txnid"],
      ]),
      instructionId: findColumnIndexByPriority(headerRow, [
        ["instruction id", "instructionid"],
        ["reference id", "referenceid", "endtoendid"],
        ["transaction id", "transid", "txn id", "txnid"],
      ]),
      endToEndId: findColumnIndexByPriority(headerRow, [["endtoendid", "end to end id"]]),
      batchId: findColumnIndexByPriority(headerRow, [
        ["batch id", "batchid", "batch.sessionid", "batch"],
      ]),
      referenceId: findColumnIndexByPriority(headerRow, [
        [
          "reference / txn id",
          "reference/txn id",
          "txn ref",
          "reference id",
          "referenceid",
          "ref no",
          "ref id",
          "reference",
        ],
      ]),
      reason: findColumnIndexByPriority(headerRow, [
        [
          "achmainadditionalinfo",
          "creditorreplyreason",
          "creditorreplyadditionalinfo",
          "return reason",
          "returnreason",
          "rejection reason",
          "rejectionreason",
          "reject remarks",
          "error message",
          "errormessage",
          "status remarks",
        ],
        ["reason", "achmainreason"],
      ]),
    };

    const transactions: BankTransaction[] = [];
    let ledgerDebit = 0;
    let ledgerCredit = 0;
    for (let rowIndex = headerRowIndex + 1; rowIndex < lines.length; rowIndex += 1) {
      const line = lines[rowIndex];
      const columns = parseCsvRow(line);
      if (!columns.length) continue;

      const rowText = columns.join(" ").toUpperCase();
      if (
        rowText.includes("TOTAL") ||
        rowText.includes("SUMMARY") ||
        rowText.includes("CLOSING BALANCE")
      ) {
        continue;
      }

      if (rowText.includes("OPENING BALANCE")) {
        const bal = indices.balance >= 0 ? normalizeAmount(columns[indices.balance]) : 0;
        if (detectedOpeningBalance === undefined && bal !== 0) {
          detectedOpeningBalance = bal;
        }
        continue;
      }

      let debit = indices.debit >= 0 ? Math.abs(normalizeAmount(columns[indices.debit])) : 0;
      let credit = indices.credit >= 0 ? Math.abs(normalizeAmount(columns[indices.credit])) : 0;
      const rawAmt = indices.amount >= 0 ? normalizeAmount(columns[indices.amount]) : 0;
      const balance = indices.balance >= 0 ? normalizeAmount(columns[indices.balance]) : 0;

      // Handle single amount column where negative or DR represents debit, positive represents credit
      if (indices.debit < 0 && indices.credit < 0 && indices.amount >= 0) {
        if (rawAmt < 0) {
          debit = Math.abs(rawAmt);
          credit = 0;
        } else {
          credit = Math.abs(rawAmt);
          debit = 0;
        }
      }

      const rawDateStr = indices.date >= 0 ? String(columns[indices.date] || "").trim() : "";
      const rawStatusCsv = indices.status >= 0 ? String(columns[indices.status] || "").trim() : "";
      const rawBenCsv =
        indices.beneficiaryName >= 0 ? String(columns[indices.beneficiaryName] || "").trim() : "";
      const rawAcctCsv =
        indices.accountNo >= 0 ? String(columns[indices.accountNo] || "").trim() : "";
      const rawDescCsv =
        indices.description >= 0 ? String(columns[indices.description] || "").trim() : "";
      const rawRefCsv =
        indices.referenceId >= 0 ? String(columns[indices.referenceId] || "").trim() : "";
      const rawInstrCsv =
        indices.instructionId >= 0 ? String(columns[indices.instructionId] || "").trim() : "";

      if (
        !rawDateStr &&
        !rawStatusCsv &&
        !rawBenCsv &&
        !rawAcctCsv &&
        !rawDescCsv &&
        !rawRefCsv &&
        !rawInstrCsv
      ) {
        continue;
      }

      if (debit === 0 && credit === 0 && balance === 0 && !rawDescCsv) {
        continue;
      }

      const status = rawStatusCsv || undefined;
      const beneficiaryName = rawBenCsv || undefined;
      let instructionId = rawInstrCsv || undefined;
      // If transId matches ConnectIPS pattern (/^0201\d{6}[A-Za-z0-9]+$/), prioritize it over static scheme name in instructionId
      if (indices.transId >= 0 && columns[indices.transId]) {
        const transVal = String(columns[indices.transId] || "").trim();
        if (/^0201\d{6}[A-Za-z0-9]+$/i.test(transVal)) {
          instructionId = transVal;
        }
      }
      const rawReason = indices.reason >= 0 ? String(columns[indices.reason] || "").trim() : "";
      let desc =
        indices.description >= 0
          ? columns[indices.description]
          : beneficiaryName || columns.slice(1, 4).join(" ");
      if (
        rawReason &&
        !String(desc || "")
          .toUpperCase()
          .includes(rawReason.toUpperCase())
      ) {
        desc = desc ? `${desc} [Reason: ${rawReason}]` : `[Reason: ${rawReason}]`;
      }

      const upperDesc = String(desc || "").toUpperCase();
      const isCircular = upperDesc.includes("NRB CIRCULAR");
      ledgerDebit += debit;
      ledgerCredit += credit;
      if (isCircular && !options.includeCircularSweeps) {
        continue;
      }

      const isReject =
        upperDesc.includes("REJECT") ||
        upperDesc.includes("RETURN") ||
        upperDesc.includes("INCORRECT A/C") ||
        upperDesc.includes("BOID MISMATCH") ||
        (status && (status.toUpperCase() === "REJECTED" || status.toUpperCase() === "RJCT"));

      const isFunding =
        credit > 0 &&
        (upperDesc.includes("FUND") ||
          upperDesc.includes("DEPOSIT") ||
          upperDesc.includes("INWARD"));

      const isPayoutByStatus =
        Boolean(status) &&
        /ACCEPTED\s*SETTLEMENT|\bACSC\b|\bSUCCESS\b|\bCOMPLETED\b/i.test(status || "");

      const category: BankTransaction["category"] = isCircular
        ? "NRB_CIRCULAR"
        : isReject
          ? "REJECT_RETURN"
          : isFunding
            ? "FUNDING_DEPOSIT"
            : isPayoutByStatus || debit > 0
              ? "PAYOUT_DEBIT"
              : "PAYOUT_DEBIT";

      let finalDebit = debit;
      let finalCredit = credit;
      if (indices.debit < 0 && finalDebit === 0 && finalCredit > 0 && category === "PAYOUT_DEBIT") {
        finalDebit = finalCredit;
        finalCredit = 0;
      }

      const resolvedStatus = normalizeTxnStatus(status, Boolean(isReject), "Rejected");
      const csvDescBoid = String(desc || "").match(/\b(130\d{13})\b/)?.[1];
      const csvRefId =
        indices.referenceId >= 0 ? String(columns[indices.referenceId] || "").trim() : undefined;
      const csvEndToEndId =
        indices.endToEndId >= 0 ? String(columns[indices.endToEndId] || "").trim() : undefined;
      const csvDebtorName =
        indices.debtorName >= 0 ? String(columns[indices.debtorName] || "").trim() : undefined;

      transactions.push({
        id: `txn-${rowIndex}`,
        date: indices.date >= 0 ? normalizeDate(columns[indices.date]) : "",
        description: desc,
        debit: finalDebit,
        credit: finalCredit,
        balance,
        bankName: indices.bankName >= 0 ? columns[indices.bankName] : undefined,
        accountNo: indices.accountNo >= 0 ? columns[indices.accountNo] : undefined,
        boid: csvDescBoid || undefined,
        beneficiaryName,
        status: resolvedStatus,
        instructionId,
        referenceId: csvRefId || undefined,
        endToEndId: csvEndToEndId || undefined,
        batchId: indices.batchId >= 0 ? String(columns[indices.batchId] || "").trim() : undefined,
        fileName: file.name,
        isLiquiditySweep: isCircular,
        category,
        accountHolder: detectedAccountHolder || csvDebtorName || undefined,
      });

      // Capture final row balance only when explicit Closing Balance wasn't already read
      if (balance !== 0 && detectedClosingBalance === undefined) {
        // Defer fallback closing balance assignment until chronological orientation is checked
      }
    }

    const totalDebit = transactions.reduce((sum, t) => sum + (t.debit || 0), 0);
    const totalCredit = transactions.reduce((sum, t) => sum + (t.credit || 0), 0);
    const effectiveLedgerDebit = ledgerDebit > 0 || ledgerCredit > 0 ? ledgerDebit : totalDebit;
    const effectiveLedgerCredit = ledgerDebit > 0 || ledgerCredit > 0 ? ledgerCredit : totalCredit;
    const txnsWithBal = transactions.filter((t) => t.balance !== 0);
    const isReverseChron =
      txnsWithBal.length >= 2 &&
      Boolean(txnsWithBal[0].date && txnsWithBal[txnsWithBal.length - 1].date) &&
      txnsWithBal[0].date > txnsWithBal[txnsWithBal.length - 1].date;
    const oldestBalTxn = isReverseChron ? txnsWithBal[txnsWithBal.length - 1] : txnsWithBal[0];
    const newestBalTxn = isReverseChron ? txnsWithBal[0] : txnsWithBal[txnsWithBal.length - 1];

    if (detectedOpeningBalance === undefined && oldestBalTxn) {
      detectedOpeningBalance = oldestBalTxn.balance + oldestBalTxn.debit - oldestBalTxn.credit;
    }
    if (detectedClosingBalance === undefined && newestBalTxn) {
      detectedClosingBalance = newestBalTxn.balance;
    }
    const calculatedClosingBalance =
      (detectedOpeningBalance ?? 0) + effectiveLedgerCredit - effectiveLedgerDebit;
    const balanceDifference =
      detectedClosingBalance !== undefined
        ? Math.abs(calculatedClosingBalance - detectedClosingBalance)
        : 0;
    const isBalanced = detectedClosingBalance !== undefined ? balanceDifference <= 0.05 : true;

    if (!detectedBankName) {
      const firstBank = transactions.find((t) => t.bankName)?.bankName;
      if (firstBank) detectedBankName = firstBank;
      else if (/RBB/i.test(file.name)) detectedBankName = "Rastriya Banijya Bank Ltd.";
      else if (/IPS|NCHL|LOT/i.test(file.name))
        detectedBankName = "Nepal Clearing House Ltd. (ConnectIPS)";
      else detectedBankName = "Commercial Bank";
    }

    const metadata: StatementMetadata = {
      bankName: detectedBankName,
      accountNo: detectedAccountNo || transactions[0]?.accountNo || "Statement Account",
      accountHolder: detectedAccountHolder || transactions[0]?.accountHolder || undefined,
      openingBalance: detectedOpeningBalance,
      closingBalance: detectedClosingBalance,
      fromDate: detectedFromDate,
      toDate: detectedToDate,
      currency: detectedCurrency,
      totalDebit,
      totalCredit,
      ledgerDebit: effectiveLedgerDebit,
      ledgerCredit: effectiveLedgerCredit,
      calculatedClosingBalance,
      balanceDifference,
      isBalanced,
    };

    return { transactions, metadata };
  },

  /**
   * Parse Excel ACH settlement reports, ConnectIPS status files, and Electronic Bank Statements.
   */
  async parseExcelSettlement(
    file: File,
    options: { includeCircularSweeps?: boolean } = {},
  ): Promise<BankTransaction[]> {
    const { transactions } = await this.parseExcelSettlementWithMetadata(file, options);
    return transactions;
  },

  async parseExcelSettlementWithMetadata(
    file: File,
    options: { includeCircularSweeps?: boolean } = {},
  ): Promise<{ transactions: BankTransaction[]; metadata: StatementMetadata }> {
    let rawBuffer: ArrayBuffer;
    if (typeof file.arrayBuffer === "function") {
      rawBuffer = await file.arrayBuffer();
    } else {
      rawBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target?.result as ArrayBuffer);
        reader.onerror = () => reject(new Error("Failed to read file"));
        reader.readAsArrayBuffer(file);
      });
    }

    const data = new Uint8Array(rawBuffer);
    const workbook = XLSX.read(data, { type: "array", cellDates: true, dense: true });
    const transactions: BankTransaction[] = [];

    // Choose sheets to process based on semantic priority
    let sheetsToProcess: string[];
    const isMultiBankLateRtn = workbook.SheetNames.some((s) => /LATE\s*RTN/i.test(s));
    const isMultiLotWorkbook =
      workbook.SheetNames.every((s) => /^Sheet\d+$/i.test(s)) && workbook.SheetNames.length > 1;

    if (isMultiBankLateRtn || isMultiLotWorkbook) {
      // Process all sheets in multi-bank late return or pure multi-lot files (Sheet1, Sheet2...)
      sheetsToProcess = workbook.SheetNames;
    } else {
      // Prioritize semantic settlement & transaction data sheets
      const semanticSheets = workbook.SheetNames.filter((s) => {
        const lower = s.toLowerCase();
        return (
          lower.includes("accept") ||
          lower.includes("credit_transaction") ||
          lower.includes("credittransaction") ||
          lower.includes("transaction") ||
          lower.includes("thapathali") ||
          lower.includes("nchl") ||
          lower.includes("bankcentral") ||
          lower.includes("statement") ||
          lower.includes("settlement") ||
          lower.includes("report") ||
          /late\s*rtn/i.test(s)
        );
      });

      if (semanticSheets.length > 0) {
        // Exclude generic phantom sheets like "Sheet1" when semantic sheets are present
        sheetsToProcess = semanticSheets;
      } else {
        // No explicit semantic name; select the first sheet that actually has content
        const nonPhantomSheets = workbook.SheetNames.filter((name) => {
          const s = workbook.Sheets[name];
          if (!s || !s["!ref"]) return false;
          const range = XLSX.utils.decode_range(s["!ref"]);
          return range.e.r > 0 || range.e.c > 0;
        });
        sheetsToProcess =
          nonPhantomSheets.length > 0 ? [nonPhantomSheets[0]] : [workbook.SheetNames[0]];
      }
    }

    const seenWorkbookTxnKeys = new Set<string>();
    const seenSheetFingerprints = new Set<string>();
    let ledgerDebit = 0;
    let ledgerCredit = 0;

    let detectedAccountHolder = "";
    let detectedAccountNo = "";
    let detectedOpeningBalance: number | undefined = undefined;
    let detectedClosingBalance: number | undefined = undefined;
    let detectedFromDate: string | undefined = undefined;
    let detectedToDate: string | undefined = undefined;
    let detectedCurrency = "NPR";
    let detectedBankName = "";

    for (const sheetName of sheetsToProcess) {
      const sheet = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: "" });
      if (!rows.length) continue;

      // Duplicate-sheet suppression: check fingerprint of sheet contents
      const sheetSample = rows
        .slice(0, 15)
        .map((r) => (Array.isArray(r) ? r.join("|") : ""))
        .join(";;;");
      if (seenSheetFingerprints.has(sheetSample) && rows.length > 5) {
        continue;
      }
      seenSheetFingerprints.add(sheetSample);

      // 1. Scan metadata in the first 25 rows (Account Holder, Account Number, Balances, Dates)
      let headerRowIndex = 0;

      for (let i = 0; i < Math.min(25, rows.length); i++) {
        const r = rows[i];
        if (!Array.isArray(r)) continue;
        const lineText = r.map((c) => String(c).trim()).join(" ");

        if (lineText.includes("Account Holder's Name:") || lineText.includes("Account Name:")) {
          const m = lineText.match(
            /Account\s*(?:Holder's\s*)?Name:\s*([^:]+?)(?:\s+From:|\s+To:|$)/i,
          );
          if (m && m[1]) detectedAccountHolder = m[1].trim();
        }
        if (lineText.includes("Account Number:") || lineText.includes("Account No:")) {
          const m = lineText.match(/Account\s*(?:Number|No):\s*([0-9A-Za-z]+)/i);
          if (m && m[1]) detectedAccountNo = m[1].trim();
        }
        if (lineText.includes("Opening Balance:")) {
          const m = lineText.match(/Opening\s*Balance:\s*([0-9,.]+)/i);
          if (m && m[1]) detectedOpeningBalance = normalizeAmount(m[1]);
        }
        if (lineText.includes("Closing Balance:")) {
          const m = lineText.match(/Closing\s*Balance:\s*([0-9,.]+)/i);
          if (m && m[1]) detectedClosingBalance = normalizeAmount(m[1]);
        }
        if (lineText.includes("From:")) {
          const m = lineText.match(/From:\s*([0-9\-/.]+)/i);
          if (m && m[1]) detectedFromDate = normalizeDate(m[1]);
        }
        if (lineText.includes("To:")) {
          const m = lineText.match(/To:\s*([0-9\-/.]+)/i);
          if (m && m[1]) detectedToDate = normalizeDate(m[1]);
        }
        if (lineText.includes("Currency Code:") || lineText.includes("Currency:")) {
          const m = lineText.match(/Currency(?:\s*Code)?:\s*([A-Za-z]{3})/i);
          if (m && m[1]) detectedCurrency = m[1].toUpperCase();
        }
        if (/RBB|Rastriya Banijya/i.test(lineText)) {
          detectedBankName = "Rastriya Banijya Bank Ltd.";
        } else if (/Sanima/i.test(lineText)) {
          detectedBankName = "Sanima Bank Ltd.";
        } else if (/Nabil/i.test(lineText)) {
          detectedBankName = "Nabil Bank Ltd.";
        } else if (/Global IME/i.test(lineText)) {
          detectedBankName = "Global IME Bank Ltd.";
        } else if (/Prabhu/i.test(lineText)) {
          detectedBankName = "Prabhu Bank Ltd.";
        } else if (/ConnectIPS|NCHL/i.test(lineText)) {
          detectedBankName = "Nepal Clearing House Ltd. (ConnectIPS)";
        }

        // Check if this row is the actual table header row
        const cleanCells = r.map((c) => cleanPattern(String(c)));
        const hasDateCol = cleanCells.some(
          (c) => c.includes("date") || c.includes("txndate") || c.includes("settlement"),
        );
        const hasAmountOrDesc = cleanCells.some(
          (c) =>
            c.includes("desc") ||
            c.includes("particular") ||
            c.includes("withdraw") ||
            c.includes("debit") ||
            c.includes("amount") ||
            c.includes("deposit") ||
            c.includes("txnamt") ||
            c.includes("amt"),
        );

        if (hasDateCol && hasAmountOrDesc) {
          headerRowIndex = i;
          break;
        }
      }

      // Check for specialized headerless reject file (e.g. ERROR REPORT with Scheme, Batch, Amount, BankCode, Name, Account)
      const firstRow = rows[0];
      const isHeaderlessCipsReject =
        Array.isArray(firstRow) &&
        firstRow.length >= 8 &&
        typeof firstRow[2] === "number" &&
        (String(firstRow[0]).toUpperCase().includes("MUTUAL FUND") ||
          String(firstRow[1]).toUpperCase().includes("DIV")) &&
        String(firstRow[7]).replace(/[^0-9A-Za-z]/g, "").length >= 6;

      if (isHeaderlessCipsReject) {
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          if (!r || !Array.isArray(r) || r.length < 8) continue;
          const scheme = String(r[0] || "").trim();
          const batchId = String(r[1] || "").trim();
          const amount = normalizeAmount(r[2]);
          if (amount === 0) continue;
          const beneficiaryName = String(r[6] || "").trim();
          const accountNo = String(r[7] || "").trim();
          const bankCode = String(r[4] || "").trim();
          const debtorName = String(r[14] || "").trim();
          const debtorAccount = r[15] ? String(r[15]).trim() : undefined;
          const metadata = r[22] ? String(r[22]).trim() : "";
          const dateMatch = metadata.match(/\b(20\d{2}[-/.]\d{1,2}[-/.]\d{1,2})\b/);
          const date = dateMatch ? normalizeDate(dateMatch[1]) : "";

          transactions.push({
            id: `txn-${sheetName}-${i}`,
            date,
            description: `${scheme} Reject: ${beneficiaryName} (${batchId})`,
            debit: amount,
            credit: 0,
            balance: 0,
            bankName: bankCode || undefined,
            accountNo: accountNo || undefined,
            beneficiaryName: beneficiaryName || undefined,
            status: "RJCT",
            endToEndId: batchId || undefined,
            batchId: batchId || undefined,
            fileName: file.name,
            category: "REJECT_RETURN",
            isLiquiditySweep: false,
            accountHolder: debtorName || debtorAccount,
          });
        }
        continue;
      }

      // If sheet contains a BOID or Shareholder Registry column, it is a payee list / ConnectIPS lot file, not an account statement.
      const rawHeaderStrings = rows[headerRowIndex].map((h: any) => cleanPattern(String(h)));
      const isShareholderLotSheet = rawHeaderStrings.some(
        (c) =>
          c === "boid" ||
          c === "beneficiaryid" ||
          c === "clientid" ||
          c === "kitta" ||
          c === "sharesheld",
      );
      if (isShareholderLotSheet) {
        console.info(
          `[BankParser] Skipping sheet "${sheetName}": detected shareholder/BOID registry column. File should be processed by ExcelParser.`,
        );
        continue;
      }

      const headerRow = rows[headerRowIndex].map((h: any) => String(h).trim().toLowerCase());
      const indices = {
        amount: findColumnIndexByPriority(headerRow, [
          ["transaction amount", "transactionamount", "amt", "txnamt", "txn amt"],
          ["amount", "net amount"],
        ]),
        date: findColumnIndexByPriority(headerRow, [
          [
            "created on",
            "settlementdt",
            "settlement date",
            "transaction date",
            "txndate",
            "date",
            "creationdate",
          ],
        ]),
        description: findColumnIndexByPriority(headerRow, [
          ["particulars", "narration", "description"],
          ["remarks"],
          ["instructionid", "instruction id", "endtoendid"],
        ]),
        debit: findColumnIndexByPriority(headerRow, [
          ["withdraw", "withdrawal", "debit", "payment"],
        ]),
        credit: findColumnIndexByPriority(headerRow, [
          ["transaction amount", "transactionamount", "amt"],
          ["deposit", "credit", "amount", "net amount"],
        ]),
        balance: findColumnIndexByPriority(headerRow, [["balance"]]),
        bankName: findColumnIndexByPriority(headerRow, [
          ["creditor bank", "creditorbank", "creditor agent", "creditoragent", "instgbranch"],
          ["dr bank code", "bank code", "bank name", "bank"],
        ]),
        accountNo: findColumnIndexByPriority(
          headerRow,
          [
            ["creditor account", "creditoraccount", "beneficiary account", "acct no", "acctno"],
            ["account no", "account number", "a/c", "account"],
            ["debtor account", "debtoraccount"],
          ],
          ["a/c status", "ac status", "account status", "acct status"],
        ),
        creditorName: findColumnIndexByPriority(headerRow, [
          ["creditor name", "creditorname", "beneficiary name", "payee name"],
          ["name", "shareholder name", "beneficiary"],
          ["acctname", "acct name", "cbsacctname", "account name"],
          ["debtor name", "debtorname"],
        ]),
        debtorName: findColumnIndexByPriority(headerRow, [["debtor name", "debtorname"]]),
        status: findColumnIndexByPriority(
          headerRow,
          [
            [
              "ips status",
              "credit status",
              "creditstatus",
              "achstatus.description",
              "ach status",
              "achstatus",
              "tx status",
              "txn status",
            ],
            ["status"],
          ],
          ["a/c status", "ac status", "iso status", "statusid", "status id", "replystatus"],
        ),
        transId: findColumnIndexByPriority(headerRow, [
          ["transid", "transaction id", "transactionid", "txn id", "txnid"],
        ]),
        instructionId: findColumnIndexByPriority(headerRow, [
          ["instruction id", "instructionid"],
          ["reference id", "referenceid", "endtoendid"],
          ["transaction id", "transid", "txn id", "txnid"],
        ]),
        endToEndId: findColumnIndexByPriority(headerRow, [["endtoendid", "end to end id"]]),
        batchId: findColumnIndexByPriority(headerRow, [["batch id", "batchid", "batch.sessionid"]]),
        referenceId: findColumnIndexByPriority(headerRow, [
          [
            "reference / txn id",
            "reference/txn id",
            "txn ref",
            "reference id",
            "referenceid",
            "ref no",
            "ref id",
            "reference",
          ],
        ]),
        reason: findColumnIndexByPriority(headerRow, [
          [
            "achmainadditionalinfo",
            "creditorreplyreason",
            "creditorreplyadditionalinfo",
            "return reason",
            "returnreason",
            "rejection reason",
            "rejectionreason",
            "error message",
            "errormessage",
            "reject remarks",
            "status remarks",
          ],
          ["reason", "achmainreason"],
        ]),
      };

      // Detect multiple description columns (e.g., DESC 1, DESC 2, DESC 3 in RBB electronic statements)
      const descIndices: number[] = [];
      headerRow.forEach((col: string, idx: number) => {
        const norm = col.trim().toLowerCase();
        if (
          norm.startsWith("desc") ||
          norm.startsWith("narration") ||
          norm.startsWith("particular")
        ) {
          descIndices.push(idx);
        }
      });

      const sheetSeenKeys: string[] = [];
      for (let i = headerRowIndex + 1; i < rows.length; i++) {
        const row = rows[i];
        if (
          !row ||
          (Array.isArray(row) && row.every((c) => c === "" || c === null || c === undefined))
        )
          continue;

        const rowValues = Array.isArray(row) ? row : Object.values(row);
        const rowText = rowValues.map(String).join(" ").toUpperCase();
        if (
          rowText.includes("TOTAL") ||
          rowText.includes("SUMMARY") ||
          rowText.includes("OPENING BALANCE") ||
          rowText.includes("CLOSING BALANCE")
        ) {
          continue;
        }

        const rawReason =
          indices.reason >= 0 && row[indices.reason]
            ? String(row[indices.reason] || "").trim()
            : "";
        let rawDesc = "";
        if (descIndices.length > 1) {
          const parts = descIndices
            .map((idx) => String(row[idx] || "").trim())
            .filter((p) => p && p !== "-");
          rawDesc = parts.join(" ");
        } else if (indices.description >= 0 && row[indices.description]) {
          rawDesc = String(row[indices.description] || "").trim();
        }
        if (rawReason && !rawDesc.toUpperCase().includes(rawReason.toUpperCase())) {
          rawDesc = rawDesc ? `${rawDesc} [Reason: ${rawReason}]` : `[Reason: ${rawReason}]`;
        }
        const withdrawVal = indices.debit >= 0 ? Math.abs(normalizeAmount(row[indices.debit])) : 0;
        const depositVal =
          indices.credit >= 0
            ? Math.abs(normalizeAmount(row[indices.credit]))
            : indices.amount >= 0
              ? Math.abs(normalizeAmount(row[indices.amount]))
              : 0;
        const balanceVal = indices.balance >= 0 ? normalizeAmount(row[indices.balance]) : 0;

        const hasIdentityOrStatusXlsx = Boolean(
          rawDesc ||
          rawReason ||
          (indices.date >= 0 && row[indices.date]) ||
          (indices.accountNo >= 0 && row[indices.accountNo]) ||
          (indices.creditorName >= 0 && row[indices.creditorName]) ||
          (indices.instructionId >= 0 && row[indices.instructionId]) ||
          (indices.transId >= 0 && row[indices.transId]) ||
          (indices.referenceId >= 0 && row[indices.referenceId]) ||
          (indices.endToEndId >= 0 && row[indices.endToEndId]) ||
          (indices.status >= 0 && row[indices.status]),
        );
        if (!hasIdentityOrStatusXlsx) {
          continue;
        }

        if (
          withdrawVal === 0 &&
          depositVal === 0 &&
          !row[indices.accountNo] &&
          !row[indices.creditorName]
        ) {
          continue;
        }

        // Intelligent Classification
        const upperDesc = rawDesc.toUpperCase();
        const upperFileName = file.name.toUpperCase();
        const upperSheetName = sheetName.toUpperCase();
        const rowStatus =
          indices.status >= 0 && row[indices.status]
            ? String(row[indices.status]).trim().toUpperCase()
            : "";
        const isCircular = upperDesc.includes("NRB CIRCULAR");

        // Track full statement ledger totals before circular sweep filtering so Closing Balance verification matches statement reality
        ledgerDebit += withdrawVal;
        ledgerCredit += depositVal;

        // If options specify to exclude circular sweeps, skip them
        if (isCircular && !options.includeCircularSweeps) {
          continue;
        }

        let category: BankTransaction["category"] = "OTHER";
        let autoStatus: string | undefined = undefined;

        const isLateReturnDoc =
          upperFileName.includes("LATE RTN") ||
          upperFileName.includes("LATE_RTN") ||
          upperFileName.includes("LATE RETURN") ||
          upperSheetName.includes("LATE RTN") ||
          upperSheetName.includes("LATE_RTN") ||
          upperSheetName.includes("LATERETURN");

        const isSettlementReport =
          !isLateReturnDoc &&
          (indices.creditorName >= 0 ||
            indices.batchId >= 0 ||
            upperFileName.includes("IPS") ||
            upperFileName.includes("SETTLEMENT") ||
            upperFileName.includes("LOT"));

        const isReject =
          isLateReturnDoc ||
          rowStatus === "RJCT" ||
          rowStatus.includes("REJECT") ||
          rowStatus.includes("FAIL") ||
          upperDesc.includes("INCORRECT A/C") ||
          upperDesc.includes("INCORRECT ACCOUNT") ||
          upperDesc.includes("REJECT") ||
          upperDesc.includes("RETURN") ||
          upperDesc.includes("BOUNCE") ||
          upperDesc.includes("RJCT") ||
          upperDesc.includes("SUTRA REV") ||
          upperDesc.includes("REV(") ||
          upperDesc.includes("REVERSAL") ||
          upperDesc.includes("LATE RTN");

        // Detect ConnectIPS returned deposits (e.g. 16868722 0201260721JWX461... deposit) in bank statements
        const isConnectIpsReturn =
          !isSettlementReport &&
          depositVal > 0 &&
          withdrawVal === 0 &&
          (isReject ||
            upperDesc.includes("REV") ||
            upperDesc.includes("RTN") ||
            /\b0201\d{6}[A-Z0-9]+\s+0201\d{6}/i.test(rawDesc));

        const isIssuerFundingOrBatch =
          upperDesc.includes("TRF FROM") ||
          upperDesc.includes("TRF TO") ||
          upperDesc.includes("NET INTEREST AMOUNT") ||
          upperDesc.includes("NET INT ") ||
          upperDesc.includes("INTEREST SHRAWAN") ||
          upperDesc.includes("INTEREST ASAR") ||
          upperDesc.includes("DIVIDEND REVERSAL") ||
          upperDesc.includes("RECTIFIED") ||
          (depositVal > 10000000 && !rawDesc.includes("0201"));

        if (isCircular) {
          category = "NRB_CIRCULAR";
        } else if (isSettlementReport) {
          if (isReject) {
            category = "REJECT_RETURN";
            autoStatus = "RJCT";
          } else {
            category = "PAYOUT_DEBIT";
            autoStatus = rowStatus || "ACSC";
          }
        } else if (
          isReject ||
          isConnectIpsReturn ||
          (!isSettlementReport &&
            rowStatus !== "ACSC" &&
            depositVal > 0 &&
            withdrawVal === 0 &&
            rawDesc.includes("0201") &&
            !isIssuerFundingOrBatch)
        ) {
          category = "REJECT_RETURN";
          autoStatus = "RJCT";
        } else if (isIssuerFundingOrBatch && depositVal > 0) {
          category = "FUNDING_DEPOSIT";
        } else if (
          (upperDesc.includes("INTEREST") ||
            upperDesc.includes("DEBENTURE") ||
            upperDesc.includes("DIVIDEND") ||
            upperDesc.includes("MUTUAL FUND") ||
            upperDesc.includes("IPS DR") ||
            upperDesc.includes("CHQ") ||
            upperDesc.includes("REINSURANCE") ||
            upperDesc.includes("KOSH") ||
            upperDesc.includes("FUND")) &&
          withdrawVal > 0
        ) {
          category = "PAYOUT_DEBIT";
          autoStatus = "ACSC";
        } else if (
          upperDesc.includes("CHG") ||
          upperDesc.includes("COMMISSION") ||
          upperDesc.includes("FEE")
        ) {
          category = "BANK_CHARGES";
        } else if (depositVal > 0 && withdrawVal === 0) {
          category = "FUNDING_DEPOSIT";
        } else if (withdrawVal > 0) {
          category = "PAYOUT_DEBIT";
        }

        let finalDebit = withdrawVal;
        let finalCredit = depositVal;

        // If settlement report or payout with a single amount column, map amount to debit
        if (
          indices.debit < 0 &&
          finalDebit === 0 &&
          finalCredit > 0 &&
          (category === "PAYOUT_DEBIT" || isSettlementReport)
        ) {
          finalDebit = finalCredit;
          finalCredit = 0;
        }

        // Extract BOID and bank account number from description without misclassifying 16-digit CDS BOIDs as accountNo
        const extractedBoid = rawDesc.match(/\b(130\d{13})\b/)?.[1] || "";
        let extractedAccountNo =
          indices.accountNo >= 0 ? String(row[indices.accountNo] || "").trim() : "";
        if (!extractedAccountNo) {
          const explicitAcctMatch = rawDesc.match(
            /(?:A\/C|AC|ACC|ACCOUNT)\s*[:.]?\s*([0-9A-Za-z]{8,20})/i,
          );
          if (explicitAcctMatch?.[1] && !/^130\d{13}$/.test(explicitAcctMatch[1])) {
            extractedAccountNo = explicitAcctMatch[1];
          } else {
            const genericNumMatch = rawDesc.match(/\b([0-9]{10,20})\b/);
            if (genericNumMatch?.[1] && !/^130\d{13}$/.test(genericNumMatch[1])) {
              extractedAccountNo = genericNumMatch[1];
            }
          }
        }

        // Extract beneficiary / institutional name from description
        let extractedName =
          indices.creditorName >= 0 ? String(row[indices.creditorName] || "").trim() : "";
        if (!extractedName) {
          if (
            upperDesc.includes("NEPAL REINSURANCE") ||
            upperDesc.includes("NEPAL RE INSURANCE") ||
            upperDesc.includes("0129218139") ||
            upperDesc.includes("0079175657")
          )
            extractedName = "NEPAL RE INSURANCE COMPANY LIMITED";
          else if (
            upperDesc.includes("CONTRIBUTION FUND") ||
            upperDesc.includes("CITIZEN INVESTMENT")
          )
            extractedName = "CITIZEN INVESTMENT TRUST (CONTRIBUTION FUND)";
          else if (upperDesc.includes("SAINIK KALYANKARI"))
            extractedName = "SAINIK KALYANKARI KOSH";
          else if (upperDesc.includes("LAXMI SUNRISE CAPITAL"))
            extractedName = "LAXMI SUNRISE CAPITAL LTD";
          else if (upperDesc.includes("SOCIAL SECURITY FUND") || upperDesc.includes("SSF"))
            extractedName = "SOCIAL SECURITY FUND";
          else if (upperDesc.includes("NEA RETIREMENT FUND"))
            extractedName = "NEA RETIREMENT FUND MGMT SECT";
          else if (upperDesc.includes("NIC ASIA BALANCED"))
            extractedName = "NIC ASIA BALANCED FUND";
          else if (upperDesc.includes("HIMALAYAN LIFE"))
            extractedName = "HIMALAYAN LIFE INSURANCE LIMITED";
          else if (upperDesc.includes("CITIZEN LIFE"))
            extractedName = "CITIZEN LIFE INSURANCE CO.LTD";
        }

        const rawRowStatus =
          indices.status >= 0 && row[indices.status]
            ? String(row[indices.status]).trim()
            : autoStatus;
        const status = normalizeTxnStatus(rawRowStatus, isReject);

        // Extract ConnectIPS instruction ID or reference ID from description if not in dedicated column
        let instructionId =
          indices.instructionId >= 0 ? String(row[indices.instructionId] || "").trim() : undefined;
        // If static text or scheme name ended up in instructionId, ignore it
        if (instructionId && !/\d/.test(instructionId)) {
          instructionId = undefined;
        }

        // If transId exists, prioritize it over static scheme names, restoring stripped leading 0 if needed
        if (indices.transId >= 0 && row[indices.transId]) {
          let transVal = String(row[indices.transId] || "").trim();
          if (/^201\d{6}[A-Za-z0-9]+$/i.test(transVal)) {
            transVal = "0" + transVal;
          }
          if (/^0201\d{6}[A-Za-z0-9]+$/i.test(transVal) || /^[0-9A-Za-z]{10,25}$/i.test(transVal)) {
            instructionId = transVal;
          }
        }
        if (!instructionId && rawDesc) {
          const cipsMatch =
            rawDesc.match(/\b(0201\d{6}[A-Za-z0-9]{3,20})\b/) ||
            rawDesc.match(/\b([0-9]{4,}[A-Za-z0-9]{8,24})\b/);
          if (cipsMatch && !/^130\d{13}$/.test(cipsMatch[1])) {
            instructionId = cipsMatch[1];
          }
        }

        // Extract ConnectIPS batch ID from description or instruction ID
        let batchId = indices.batchId >= 0 ? String(row[indices.batchId] || "").trim() : undefined;
        if (!batchId && rawDesc) {
          const batchMatch =
            rawDesc.match(/BATCH\s*(?:ID)?\s*([0-9A-Za-z_-]+)/i) ||
            rawDesc.match(/\b(0201\d{6}[A-Za-z]{3})\b/);
          if (batchMatch) {
            batchId = batchMatch[1];
          }
        }

        const referenceId =
          indices.referenceId >= 0 ? String(row[indices.referenceId] || "").trim() : undefined;
        const endToEndIdVal =
          indices.endToEndId >= 0 ? String(row[indices.endToEndId] || "").trim() : undefined;
        const rowDebtorName =
          indices.debtorName >= 0 ? String(row[indices.debtorName] || "").trim() : undefined;

        const description =
          rawDesc ||
          extractedName ||
          (finalDebit > 0 ? `Debit Payment ${finalDebit}` : `Credit Settlement ${finalCredit}`);

        const uniqueTxnKey =
          instructionId?.trim().toUpperCase() ||
          referenceId?.trim().toUpperCase() ||
          `${indices.date >= 0 ? normalizeDate(row[indices.date]) : ""}_${extractedAccountNo}_${finalDebit}_${finalCredit}_${description}`;

        const hasUniqueBankRef = Boolean(instructionId || referenceId);
        // On bank statements without unique transaction refs, two identical amounts on the same sheet are separate real transactions — only deduplicate identical refs across copy sheets
        if (hasUniqueBankRef && seenWorkbookTxnKeys.has(uniqueTxnKey)) {
          continue;
        }
        if (hasUniqueBankRef) {
          sheetSeenKeys.push(uniqueTxnKey);
        }

        transactions.push({
          id: `txn-${sheetName}-${i}`,
          date: indices.date >= 0 ? normalizeDate(row[indices.date]) : "",
          description,
          debit: finalDebit,
          credit: finalCredit,
          balance: balanceVal,
          bankName: indices.bankName >= 0 ? String(row[indices.bankName] || "").trim() : undefined,
          accountNo: extractedAccountNo || undefined,
          boid: extractedBoid || undefined,
          beneficiaryName: extractedName || undefined,
          status,
          instructionId,
          referenceId,
          endToEndId: endToEndIdVal || undefined,
          batchId,
          fileName: file.name,
          category,
          isLiquiditySweep: isCircular,
          accountHolder: detectedAccountHolder || rowDebtorName || undefined,
        });
      }
      sheetSeenKeys.forEach((k) => seenWorkbookTxnKeys.add(k));
    }

    const totalDebit = transactions.reduce((sum, t) => sum + (t.debit || 0), 0);
    const totalCredit = transactions.reduce((sum, t) => sum + (t.credit || 0), 0);
    const effectiveLedgerDebit = ledgerDebit > 0 || ledgerCredit > 0 ? ledgerDebit : totalDebit;
    const effectiveLedgerCredit = ledgerDebit > 0 || ledgerCredit > 0 ? ledgerCredit : totalCredit;
    const txnsWithBal = transactions.filter((t) => t.balance !== 0);
    const isReverseChron =
      txnsWithBal.length >= 2 &&
      Boolean(txnsWithBal[0].date && txnsWithBal[txnsWithBal.length - 1].date) &&
      txnsWithBal[0].date > txnsWithBal[txnsWithBal.length - 1].date;
    const oldestBalTxn = isReverseChron ? txnsWithBal[txnsWithBal.length - 1] : txnsWithBal[0];
    const newestBalTxn = isReverseChron ? txnsWithBal[0] : txnsWithBal[txnsWithBal.length - 1];

    if (detectedOpeningBalance === undefined && oldestBalTxn) {
      detectedOpeningBalance = oldestBalTxn.balance + oldestBalTxn.debit - oldestBalTxn.credit;
    }
    if (detectedClosingBalance === undefined && newestBalTxn) {
      detectedClosingBalance = newestBalTxn.balance;
    }
    const calculatedClosingBalance =
      (detectedOpeningBalance ?? 0) + effectiveLedgerCredit - effectiveLedgerDebit;
    const balanceDifference =
      detectedClosingBalance !== undefined
        ? Math.abs(calculatedClosingBalance - detectedClosingBalance)
        : 0;
    const isBalanced = detectedClosingBalance !== undefined ? balanceDifference <= 0.05 : true;

    if (!detectedBankName) {
      const firstBank = transactions.find((t) => t.bankName)?.bankName;
      if (firstBank) detectedBankName = firstBank;
      else if (/RBB/i.test(file.name)) detectedBankName = "Rastriya Banijya Bank Ltd.";
      else if (/IPS|NCHL|LOT/i.test(file.name))
        detectedBankName = "Nepal Clearing House Ltd. (ConnectIPS)";
      else detectedBankName = "Commercial Bank";
    }

    const metadata: StatementMetadata = {
      bankName: detectedBankName,
      accountNo: detectedAccountNo || transactions[0]?.accountNo || "Statement Account",
      accountHolder: detectedAccountHolder || transactions[0]?.accountHolder || undefined,
      openingBalance: detectedOpeningBalance,
      closingBalance: detectedClosingBalance,
      fromDate: detectedFromDate,
      toDate: detectedToDate,
      currency: detectedCurrency,
      totalDebit,
      totalCredit,
      ledgerDebit: effectiveLedgerDebit,
      ledgerCredit: effectiveLedgerCredit,
      calculatedClosingBalance,
      balanceDifference,
      isBalanced,
    };

    return { transactions, metadata };
  },

  /**
   * Parse multiple bank statement or ACH settlement files concurrently/sequentially,
   * attach fileName, deduplicate, and combine into a unified transaction list,
   * while also retaining per-file parsed transaction sets for accurate ledger ingestion provenance.
   */
  async parseMultipleFilesWithProvenance(
    files: File[],
    options: {
      includeCircularSweeps?: boolean;
      onProgress?: (current: number, total: number, fileName: string) => void;
    } = {},
  ): Promise<ParseMultipleFilesResult> {
    const perFileTransactions = new Map<File, BankTransaction[]>();
    const fileStatuses: FileParseStatus[] = [];
    if (!files.length) {
      return {
        transactions: [],
        perFileTransactions,
        fileStatuses,
        hasFailures: false,
        duplicateCount: 0,
        variantWarnings: [],
      };
    }

    const allTransactions: BankTransaction[] = [];
    const seenInstructionIds = new Set<string>();
    const seenFileSignatures = new Set<string>();
    const seenCrossFileLedger = new Set<string>();
    let duplicateCount = 0;
    let hasFailures = false;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const fileHash = await computeSha256(file);
      const isDuplicateFile = seenFileSignatures.has(fileHash);
      seenFileSignatures.add(fileHash);

      options.onProgress?.(i + 1, files.length, file.name);
      await new Promise((resolve) => setTimeout(resolve, 5));

      if (isDuplicateFile) {
        duplicateCount++;
        perFileTransactions.set(file, []);
        fileStatuses.push({
          file,
          fileName: file.name,
          fileHash,
          status: "duplicate",
          transactionCount: 0,
          rejectedCount: 0,
          acceptedCount: 0,
        });
        continue; // Fast skip: do NOT parse duplicate workbook!
      }

      try {
        const { transactions: txns, metadata: fileMeta } =
          await this.parseBankStatementWithMetadata(file, options);
        perFileTransactions.set(file, txns);

        const rejected = txns.filter(
          (t) =>
            t.category === "REJECT_RETURN" ||
            t.status === "RJCT" ||
            String(t.status || "")
              .toLowerCase()
              .includes("reject"),
        ).length;
        const accepted = txns.length - rejected;

        fileStatuses.push({
          file,
          fileName: file.name,
          fileHash,
          status: txns.length === 0 ? "empty" : "parsed",
          transactionCount: txns.length,
          rejectedCount: rejected,
          acceptedCount: accepted,
          metadata: fileMeta,
        });

        const fileInstKeys = new Set<string>();
        const fileLedgerKeys = new Set<string>();

        for (const t of txns) {
          const idRef = t.instructionId || t.referenceId;
          if (idRef && idRef.trim()) {
            const instKey = `${idRef.trim().toUpperCase()}_${t.category || ""}_${t.date || ""}_${t.debit}_${t.credit}_${t.balance ?? 0}`;
            const isIntraFileDuplicate = t.category !== "NRB_CIRCULAR" && fileInstKeys.has(instKey);
            if (isIntraFileDuplicate || (i > 0 && seenInstructionIds.has(instKey))) {
              continue;
            }
            fileInstKeys.add(instKey);
          } else if (t.balance !== 0 && t.accountNo) {
            const ledgerKey = `${t.accountNo}_${t.date}_${t.debit}_${t.credit}_${t.balance}_${t.description.trim()}`;
            if (i > 0 && seenCrossFileLedger.has(ledgerKey)) {
              continue;
            }
            fileLedgerKeys.add(ledgerKey);
          }

          allTransactions.push(t);
        }

        for (const k of fileInstKeys) seenInstructionIds.add(k);
        for (const k of fileLedgerKeys) seenCrossFileLedger.add(k);
      } catch (err: any) {
        console.error(`Failed to parse file ${file.name}:`, err);
        hasFailures = true;
        perFileTransactions.set(file, []);
        fileStatuses.push({
          file,
          fileName: file.name,
          fileHash,
          status: "failed",
          transactionCount: 0,
          rejectedCount: 0,
          acceptedCount: 0,
          error: err?.message || String(err),
        });
      }
    }

    // Detect variant files with differing transaction populations (Finding 6)
    const variantWarnings: FileVariantWarning[] = [];
    for (let j = 0; j < fileStatuses.length; j++) {
      for (let k = j + 1; k < fileStatuses.length; k++) {
        const a = fileStatuses[j];
        const b = fileStatuses[k];
        if (a.status !== "parsed" || b.status !== "parsed") continue;

        const normA = a.fileName
          .toLowerCase()
          .replace(/[\s_\-()]/g, "")
          .replace(/\.[^.]+$/, "");
        const normB = b.fileName
          .toLowerCase()
          .replace(/[\s_\-()]/g, "")
          .replace(/\.[^.]+$/, "");

        const isRelated =
          normA.includes(normB) ||
          normB.includes(normA) ||
          (normA.slice(0, 15) === normB.slice(0, 15) && normA.length > 10);

        if (isRelated && a.transactionCount !== b.transactionCount) {
          variantWarnings.push({
            fileA: a.fileName,
            fileB: b.fileName,
            countA: a.transactionCount,
            countB: b.transactionCount,
            reason: `Files appear to be variants of the same reporting batch but have differing transaction counts (${a.transactionCount} vs ${b.transactionCount}).`,
          });
        }
      }
    }

    const parsedWithMeta = fileStatuses.filter((s) => s.status === "parsed" && s.metadata);
    const primaryStatus = parsedWithMeta[0];
    const closingStatus = parsedWithMeta[parsedWithMeta.length - 1];
    const allDebits = allTransactions.reduce((sum, t) => sum + (t.debit || 0), 0);
    const allCredits = allTransactions.reduce((sum, t) => sum + (t.credit || 0), 0);
    const allLedgerDebits = parsedWithMeta.reduce(
      (sum, s) => sum + (s.metadata?.ledgerDebit ?? s.metadata?.totalDebit ?? 0),
      0,
    );
    const allLedgerCredits = parsedWithMeta.reduce(
      (sum, s) => sum + (s.metadata?.ledgerCredit ?? s.metadata?.totalCredit ?? 0),
      0,
    );
    const hasLedgerTotals = parsedWithMeta.some(
      (s) => s.metadata?.ledgerDebit !== undefined || s.metadata?.ledgerCredit !== undefined,
    );
    const initialOpening = primaryStatus?.metadata?.openingBalance;
    const finalClosing =
      closingStatus?.metadata?.closingBalance ?? primaryStatus?.metadata?.closingBalance;
    const calculatedClosingBalance =
      parsedWithMeta.length === 1 && primaryStatus?.metadata?.calculatedClosingBalance !== undefined
        ? primaryStatus.metadata.calculatedClosingBalance
        : initialOpening !== undefined
          ? initialOpening +
            (hasLedgerTotals ? allLedgerCredits : allCredits) -
            (hasLedgerTotals ? allLedgerDebits : allDebits)
          : undefined;

    const statementMetadata: StatementMetadata | undefined = primaryStatus?.metadata
      ? {
          ...primaryStatus.metadata,
          totalDebit: allDebits,
          totalCredit: allCredits,
          ledgerDebit: hasLedgerTotals ? allLedgerDebits : undefined,
          ledgerCredit: hasLedgerTotals ? allLedgerCredits : undefined,
          calculatedClosingBalance,
          balanceDifference:
            finalClosing !== undefined && calculatedClosingBalance !== undefined
              ? Math.abs(calculatedClosingBalance - finalClosing)
              : 0,
          isBalanced:
            finalClosing !== undefined && calculatedClosingBalance !== undefined
              ? Math.abs(calculatedClosingBalance - finalClosing) <= 0.05
              : true,
        }
      : undefined;

    return {
      transactions: allTransactions,
      perFileTransactions,
      fileStatuses,
      hasFailures,
      duplicateCount,
      variantWarnings,
      statementMetadata,
    };
  },

  /**
   * Parse multiple bank statement or ACH settlement files concurrently/sequentially,
   * attach fileName, deduplicate, and combine into a unified transaction list.
   */
  async parseMultipleFiles(
    files: File[],
    options: {
      includeCircularSweeps?: boolean;
      onProgress?: (current: number, total: number, fileName: string) => void;
    } = {},
  ): Promise<BankTransaction[]> {
    const { transactions } = await this.parseMultipleFilesWithProvenance(files, options);
    return transactions;
  },
};
