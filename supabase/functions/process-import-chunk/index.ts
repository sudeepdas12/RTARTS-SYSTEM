// Follow this setup guide to integrate with Supabase:
// https://supabase.com/docs/guides/functions

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function parseCleanNumber(val: unknown): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (val === undefined || val === null) return 0;
  const cleaned = String(val)
    .replace(/[,\s]/g, "")
    .replace(/^(?:NPRs?|Rs\.?)/i, "");
  if (!cleaned) return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

interface ChunkPayload {
  uploadId: string;
  chunkData: any[];
  targetTable: string;
  companyId?: string;
  companyName?: string;
  companyIsin?: string;
  fiscalYear?: string;
  declarationId?: string;
  bonusTaxMode?: "CASH_ADJUSTED" | "COMPANY_PAID" | "INVESTOR_PAID";
  dividendRate?: number;
  bonusRate?: number;
  tdsRate?: number;
  dividendType?: "Cash" | "Stock" | "Bonus" | "Right";
  sheetType?: string;
  fileName?: string;
  fileSize?: number;
  fileType?: string;
  sheetName?: string;
  totalRows?: number;
  userId?: string;
  daysCount?: number;
  dayCountConvention?: string;
  isPreCalculated?: boolean;
  faceValue?: number;
  dryRun?: boolean;
}

/**
 * Ensure the upload_history record exists before inserting payables.
 * The edge function uses the service_role key which bypasses RLS,
 * so it can create the record even when the frontend client (subject to RLS) cannot.
 * Binds strictly to the authenticated user ID from JWT verification.
 */
async function ensureUploadRecord(
  supabase: any,
  uploadId: string,
  payload: ChunkPayload,
  authenticatedUserId: string,
): Promise<void> {
  // Check if the record already exists
  const { data: existing, error: checkErr } = await supabase
    .from("upload_history")
    .select("id")
    .eq("id", uploadId)
    .maybeSingle();

  if (checkErr) {
    console.warn("Could not check upload_history (continuing):", checkErr.message);
    return;
  }

  if (existing) return; // Record already exists

  // Create it using service_role with the authenticated user ID
  const { error: insertErr } = await supabase.from("upload_history").insert({
    id: uploadId,
    user_id: authenticatedUserId,
    file_name: payload.fileName || "import.xlsx",
    file_size: payload.fileSize || 0,
    file_type: payload.fileType || null,
    sheet_name: payload.sheetName || payload.sheetType || null,
    total_rows: payload.totalRows || payload.chunkData?.length || 0,
    success_rows: 0,
    error_rows: 0,
    target_table: payload.targetTable,
    status: "Processing",
  });

  if (insertErr) {
    console.warn("Could not create upload_history record:", insertErr.message);
  }
}

function getMissingColumnName(error: any): string | null {
  const message = error?.message || "";
  const match =
    message.match(/Could not find the '([^']+)' column/i) ||
    message.match(/column '([^']+)' of '([^']+)'/i);
  return match?.[1] ?? null;
}

function buildClientCode(row: any, boid: string): string {
  const rawBase = String(
    row.client_code ||
      row.clientCode ||
      row.client_id ||
      row.clientId ||
      row.clientNo ||
      row.client_no ||
      boid ||
      "INV",
  ).trim();
  const base = rawBase.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24);
  const suffix = crypto.randomUUID().replace(/-/g, "").toUpperCase();
  return base ? `${base}-${suffix}` : `INV-${suffix}`;
}

/**
 * Smart Row-Level Investor Category Detection.
 * Reads the investor type from row data (TYPE/CATEGORY column) or falls back to the sheet name.
 *
 * How Legal Persons (companies) are identified:
 *  1. TYPE/CATEGORY/INVESTOR_TYPE column contains "INSTITUTION", "INSTIT*"
 *  2. Sheet name contains "INSTITUTION"
 *  3. Row has NO father_name/grandfather_name AND no citizenship number
 *     (companies never have father names or citizenship — only individuals do)
 *
 * Note: PAN numbers are NOT used for classification because both individuals
 * and companies in Nepal have identical 9-digit numeric PANs issued by IRD.
 */
function detectInvestorCategory(row: any, sheetType?: string, isMutualFund = false): string {
  const rawType = String(
    row.investor_type ||
      row.type ||
      row.TYPE ||
      row.CATEGORY ||
      row.category ||
      row.holder_type ||
      row.HOLDER_TYPE ||
      row.shareholder_type ||
      row.SHAREHOLDER_TYPE ||
      "",
  )
    .trim()
    .toUpperCase();

  const isPublicTranche = /PUBLIC|GENERAL|INDIVIDUAL|D-PUBLIC|P-PUBLIC/i.test(rawType);
  if (rawType && !isPublicTranche) {
    if (/BANK_FI|\bBANK\b|\bBIKAS\s*BANK\b|FINANCIAL_INSTITUTION|\bBFI\b/i.test(rawType)) {
      return "BANK_FI";
    }
    if (!isMutualFund && /MUTUAL|\bMF\b/i.test(rawType)) return "MUTUAL_FUND";
    if (/TAX.?EXEMPT|EXEMPT/i.test(rawType)) return "TAX_EXEMPT";
    if (/FOREIGN|NRN/i.test(rawType)) return "FOREIGN";
    if (/PROMOT|D-PROMOT/i.test(rawType)) return "PROMOTER";
    if (/INSTIT|COMPANY|CORPORAT/i.test(rawType)) return "INSTITUTION";
    if (/LOCAL/i.test(rawType)) return "LOCAL";
    if (/STAFF|EMPLOYEE/i.test(rawType)) return "EMPLOYEE";
  }

  // 1. Natural Person indicators MUST take precedence over name heuristics.
  // Humans have father/grandfather names or citizenship; companies & mutual funds NEVER do.
  const fatherName = String(
    row.father_name || row.fatherName || row.FATHER_NAME || row["FATHER'S NAME"] || "",
  ).trim();
  const grandfatherName = String(
    row.grandfather_name ||
      row.grandfatherName ||
      row.GRANDFATHER_NAME ||
      row["GRANDFATHER'S NAME"] ||
      "",
  ).trim();
  const citizenship = String(
    row.citizenship || row.CITIZENSHIP || row.citizenship_no || row.CITIZENSHIP_NO || "",
  ).trim();

  if (fatherName || grandfatherName) {
    if (/PROMOT/i.test(rawType) || (sheetType && /PROMOT/i.test(sheetType))) return "PROMOTER";
    if (/LOCAL/i.test(rawType) || (sheetType && /LOCAL/i.test(sheetType))) return "LOCAL";
    return "PUBLIC";
  }
  const isPureNineDigitPan = /^\d{9}$/.test(citizenship);
  if (citizenship && !isPureNineDigitPan && /[-a-zA-Z0-9]/.test(citizenship)) {
    if (/PROMOT/i.test(rawType) || (sheetType && /PROMOT/i.test(sheetType))) return "PROMOTER";
    if (/LOCAL/i.test(rawType) || (sheetType && /LOCAL/i.test(sheetType))) return "LOCAL";
    return "PUBLIC";
  }

  const legalPersonName = String(
    row.full_name ||
      row.fullName ||
      row.name ||
      row.NAME ||
      row.client_name ||
      row.clientName ||
      row.company_name ||
      row.companyName ||
      row.company ||
      "",
  ).trim();

  const isMutualFundScheme =
    // NOTE: \bYOJANA\b alone is NOT a fund name — it is a common Nepali given name.
    // Only match YOJANA when followed by a fund-qualifying keyword (FUND, SCHEME, KOSH, etc.)
    /(MUTUAL\s*FUND|\bMF\b|FOCUS\s*(40|30|25|\d+)|SELECT\s*(30|40|\d+)|SUPER\s*(30|40|\d+)|\bNMB\s*(50|HYBRID|SARAL|SULAV|SAMRIDDHI)|SAMRIDDHI\s*FUND|SAMUNNAT\s*SCHEME|PRAGATI\s*FUND|SAHABHAGITA\s*FUND|DHANABRIDDHI\s*YOJANA|SABAL\s*FUND|UNNATI\s*FUND|SARAL\s*(BACHAT|FUND)|SHUBHA\s*LAXMI\s*KOSH|EQUITY\s*(FUND|SCHEME|ORIENTED)|GROWTH\s*(FUND|SCHEME)|BALANCED\s*(FUND|SCHEME)|BLUECHIP\s*(FUND|SCHEME)|LARGE\s*CAP(\s*FUND)?|FLEXI\s*CAP(\s*FUND)?|VALUE\s*FUND|DEBT\s*FUND|FIXED\s*INCOME|DYNAMIC\s*DEBT(\s*FUND)?|SYSTEMATIC\s*INVESTMENT|DIVIDEND\s*YIELD\s*FUND|MONEY\s*MARKET\s*FUND|INDEX\s*FUND|CWEDA\s*EQUITY\s*FUND|STABLE\s*FUND|RESOURCE\s*FUND|HYBRID\s*FUND|SMART\s*FUND|YOJANA\s+(FUND|SCHEME|KOSH|BACHAT|LAGANI)|\bSSIS\b)/i.test(
      legalPersonName,
    );

  // 2. Explicit TAX_EXEMPT / MUTUAL sheet-level categorization takes precedence over generic BANK/TRUST regex
  // (e.g., "Nepal Bank Karmachari Awakash Kosh Byawasthapan Trust" or "RASTRIYA BANIJYA BANK RETIREMENT FUND" on RMF TAX_EXEMPTED sheet).
  // Note: When importing a Mutual Fund distribution file (isMutualFund = true), the sheet tab itself is named
  // for the mutual fund, while its rows are individual unitholders (5% / 15%) unless explicitly TAX_EXEMPT.
  if (sheetType) {
    const upperSheet = sheetType.toUpperCase();
    if (/TAX.?EXEMPT|EXEMPT/i.test(upperSheet)) return "TAX_EXEMPT";
    if (!isMutualFund && (upperSheet.includes("MUTUAL") || /\bMF\b/.test(upperSheet)))
      return "MUTUAL_FUND";
  }

  // 3. Statutory Tax-Exempt Funds & SEBON Mutual Fund Schemes
  const isTaxableBankRetirement =
    /\b(RASTRIYA\s*BANIJYA\s*BANK\s*RETIREMENT\s*FUND|RBB\s*RETIREMENT)\b/i.test(legalPersonName) ||
    (/\b(BANK|BIKAS\s*BANK|FINANCE)\b.*\b(RETIREMENT|PENSION|GRATUITY|AWAKASH)\b/i.test(
      legalPersonName,
    ) &&
      !/\b(CIT|EPF|SSF|SANCHAYA|LAGANI\s*KOSH|SURAKSHA\s*KOSH)\b/i.test(legalPersonName));

  if (
    !isTaxableBankRetirement &&
    (isMutualFundScheme ||
      /\b(CITIZEN\s*INVESTMENT\s*TRUST|NAGARIK\s*LAGANI\s*KOSH|\bCIT\b|KARMACHARI\s*SANCHAYA\s*KOSH|EMPLOYEES?\s*PROVIDENT\s*FUND|\bEPF\b|SAMAJIK\s*SURAKSHA\s*KOSH|SOCIAL\s*SECURITY\s*FUND|\bSSF\b)\b/i.test(
        legalPersonName,
      ) ||
      (!isMutualFund && /MUTUAL|\bMF\b|TAX.?EXEMPT/i.test(rawType)) ||
      (isMutualFund && /TAX.?EXEMPT/i.test(rawType)))
  ) {
    return isMutualFundScheme ? "MUTUAL_FUND" : "TAX_EXEMPT";
  }

  if (isTaxableBankRetirement) {
    return "UNKNOWN";
  }

  // 4. Corporate suffixes & Partnerships
  const isCorporateSuffix =
    /(PVT\.?\s*LTD|PRIVATE\s*LIMITED|P\.?\s*LTD|\bLIMITED\b|\bLTD\.?\b|\bCOMPANY\b|\bCORP\b|CORPORATION|\bINC\.?\b|\bLLC\b|\bPLC\b|\bPARTNERS\b|\bPARTNERSHIP\b)/i.test(
      legalPersonName,
    );

  if (isCorporateSuffix) {
    return "COMPANY_INSTITUTION";
  }

  // 5. Institutional Organizations — STRONG regulated-sector & trade entity keywords.
  const STRONG_INST_REGEX =
    /\b(BANK|BIKAS\s*BANK|DEVELOPMENT\s*BANK|FINANCE|MICROFINANCE|MICRO\s*INSURANCE|LAGHUBITTA|BITTIYA|BITTIYA\s*SANSTHA|BIMA|BEEMA|INSURANCE|REINSURANCE|RE\s*INSURANCE|RE-INSURANCE|NIRJIBAN\s*BIMA|JIBAN\s*BIMA|HYDROPOWER|HYDRO\s*POWER|JALABIDHYUT|DOORSANCHAR|TELECOM|CLEARING\s*HOUSE|STOCK\s*EXCHANGE|STOCK\s*DEALER|STOCK\s*BROKER|STOCK\s*MARKET|CDS\s*(AND|&)?\s*CLEARING|PHARMA|PHARMACEUTICALS|HOSPITAL|COLLEGE|UNIVERSITY|ACADEMY|COOPERATIVE|CO-OPERATIVE|SAHAKARI|SECURITIES|BROKER|MERCHANT(\s*BANKING)?|INFRA(?:STRUCTURE)?|KHARID\s*BIKRI|BIKRI\s*KENDRA|SANIMA\s*RELIANCE|RELIANCE|PATHIVARA\s*MATA|MANDIR|SEWA\s*SAMITI|DHARMA\s*TRUST|GOVERNMENT|SARKAR|MINISTRY|DEPARTMENT|PRADHIKARAN|SANSTHAN|NIGAM|MUNICIPALITY|NAGARPALIKA|GAUNPALIKA|EMBASSY|GUTHI|SANSTHA|FOUNDATION|SOCIETY|RESORT|HOTEL|CLINIC|TRAVELS|TOURS|LOGISTICS|SUPPLIER|SUPPLIERS|TRADERS|ENTERPRISES)\b/i;
  if (STRONG_INST_REGEX.test(legalPersonName) || /LEGAL|INSTIT|COMPANY|CORPORAT/i.test(rawType)) {
    return "COMPANY_INSTITUTION";
  }

  // 6. Sheet Type fallbacks
  if (sheetType) {
    const upper = sheetType.toUpperCase();
    if (!isMutualFund && (upper.includes("MUTUAL") || /\bMF\b/.test(upper))) return "MUTUAL_FUND";
    if (upper.includes("TAX") && upper.includes("EXEMPT")) return "TAX_EXEMPT";
    if (upper.includes("FOREIGN") || /\bNRN\b/.test(upper)) return "FOREIGN";
    if (upper.includes("PROMOT")) return "PROMOTER";
    if (upper.includes("INSTIT") || upper.includes("PRIVATE")) return "INSTITUTION";
    if (upper.includes("LOCAL")) return "LOCAL";
    if (upper.includes("STAFF") || upper.includes("EMPLOYEE")) return "EMPLOYEE";
    // A PUBLIC sheet name alone is NOT proof of a human (lineage/citizenship were
    // already checked above). Leave as UNKNOWN so the operator reviews it.
  }

  return "UNKNOWN";
}

function payableClassification(category: string): string {
  const upper = String(category || "")
    .trim()
    .toUpperCase();
  if (upper === "FOREIGN" || upper === "FOREIGN_INVESTOR") return "FOREIGN_INVESTOR";
  if (upper === "BANK_FI" || upper === "BANK" || upper === "BFI") return "BANK_FI";
  if (upper === "INSTITUTION" || upper === "COMPANY_INSTITUTION" || upper === "PRIVATE")
    return "COMPANY_INSTITUTION";
  if (upper === "MUTUAL_FUND" || upper === "TAX_EXEMPT" || upper === "TAX_EXEMPTED")
    return "TAX_EXEMPT";
  if (upper === "PUBLIC_LEGAL_PERSON") return "PUBLIC_LEGAL_PERSON";
  if (
    upper === "PUBLIC" ||
    upper === "NATURAL_PERSON" ||
    upper === "PROMOTER" ||
    upper === "LOCAL" ||
    upper === "EMPLOYEE" ||
    upper === "STAFF"
  )
    return "NATURAL_PERSON";
  return "UNCLASSIFIED";
}

function payableSegment(category: string, isDebenture = false): string | null {
  const upper = String(category || "")
    .trim()
    .toUpperCase();
  if (
    upper === "INSTITUTION" ||
    upper === "PRIVATE" ||
    upper === "COMPANY_INSTITUTION" ||
    upper === "FOREIGN" ||
    upper === "FOREIGN_INVESTOR" ||
    upper === "BANK_FI" ||
    upper === "BANK" ||
    upper === "MUTUAL_FUND" ||
    upper === "TAX_EXEMPT" ||
    upper === "TAX_EXEMPTED" ||
    upper === "UNKNOWN"
  ) {
    return null;
  }
  if (isDebenture) {
    return "PUBLIC";
  }
  if (upper === "PROMOTER") return "PROMOTER";
  if (upper === "LOCAL") return "LOCAL";
  if (upper === "PUBLIC") return "PUBLIC";
  if (upper === "EMPLOYEE" || upper === "STAFF") return "EMPLOYEE";
  return null;
}

/** Round to paisa, half away from zero (matches Postgres round(numeric, 2); avoids float noise like 2256.345). */
function roundToPaisa(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(Number((Math.abs(value) * 100).toPrecision(15))) / 100;
  return value < 0 ? -rounded : rounded;
}

/**
 * Resolve TDS rate against authoritative payable_tax_rules first, then fallback switch.
 */
function getCategoryTdsRate(
  category: string,
  isDebenture: boolean,
  isMutualFund = false,
  taxRulesMap?: Map<string, number>,
): number {
  if (taxRulesMap && taxRulesMap.size > 0) {
    const payableCategory = isMutualFund ? "MUTUAL_FUND" : isDebenture ? "INTEREST" : "DIVIDEND";
    const classification = payableClassification(category);
    const dbRate = taxRulesMap.get(`${payableCategory}::${classification}`);
    if (dbRate !== undefined) return dbRate;
  }

  switch (category) {
    case "PROMOTER":
    case "PUBLIC":
    case "LOCAL":
    case "EMPLOYEE":
      return isDebenture ? 0.06 : 0.05;
    case "PUBLIC_LEGAL_PERSON":
      return isMutualFund ? 0.15 : isDebenture ? 0.06 : 0.05;
    case "INSTITUTION":
    case "COMPANY_INSTITUTION":
      return 0.15;
    case "FOREIGN":
    case "FOREIGN_INVESTOR":
      return 0.15;
    case "MUTUAL_FUND":
    case "TAX_EXEMPT":
      return 0;
    case "BANK_FI":
    case "BANK":
      return isMutualFund ? 0.15 : isDebenture ? 0.0 : 0.05;
    default:
      return isDebenture ? 0.06 : 0.05;
  }
}

function mapToHolderType(category: string): string | null {
  switch (category) {
    case "PROMOTER":
      return "Natural Person - Promoter";
    case "PUBLIC":
      return "Natural Person - Public";
    case "LOCAL":
      return "Natural Person - Local";
    case "EMPLOYEE":
      return "Natural Person - Employee";
    case "INSTITUTION":
    case "COMPANY_INSTITUTION":
      return "Legal Person";
    case "BANK_FI":
    case "BANK":
      return "Bank / Financial Institution";
    case "MUTUAL_FUND":
      return "Mutual Fund";
    case "TAX_EXEMPT":
      return "Tax Exempt";
    case "FOREIGN":
      return "Foreign";
    default:
      return null;
  }
}

/**
 * Look up real client IDs for a set of BOIDs.
 *
 * PostgREST renders `.in()` as a URL query string; a chunk of ~1000 BOIDs
 * (≈16 KB of URL) exceeds the server URL-length limit and returns "URI too
 * long" — silently yielding NO rows. That leaves the temporary UUIDs in
 * clientIdMap, and every payable insert then fails its `client_id` foreign
 * key. Batched lookups keep each request small so large chunks resolve
 * reliably.
 */
const CLIENT_LOOKUP_BATCH = 300;

async function fetchClientIdsByBoids(
  supabase: any,
  boids: string[],
  companyId?: string,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (let i = 0; i < boids.length; i += CLIENT_LOOKUP_BATCH) {
    const part = boids.slice(i, i + CLIENT_LOOKUP_BATCH);
    const { data } = await supabase.from("clients").select("id, boid, company_id").in("boid", part);
    for (const c of data || []) {
      if (c?.boid) {
        const boidKey = String(c.boid);
        if (!map.has(boidKey) || (companyId && c.company_id === companyId)) {
          map.set(boidKey, c.id);
        }
      }
    }
  }
  return map;
}

async function insertRowsWithSchemaFallback(supabase: any, tableName: string, rows: any[]) {
  const { error: batchError } = await supabase.from(tableName).insert(rows);
  if (!batchError) return { inserted: rows.length, errors: [] as any[] };

  console.warn(`Batch ${tableName} insert failed; retrying row by row:`, batchError.message);

  let insertedCount = 0;
  const errors: any[] = [];

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex];
    let currentRow = { ...row };
    let attempts = 0;

    while (attempts < 4) {
      attempts += 1;
      currentRow = { ...currentRow }; // fresh copy each attempt
      const { error } = await supabase.from(tableName).insert(currentRow).maybeSingle();
      if (!error) {
        insertedCount += 1;
        break;
      }

      const missingColumn = getMissingColumnName(error);
      if (!missingColumn || currentRow[missingColumn] === undefined) {
        // Not a recoverable missing-column issue — record the real per-row error
        // so the chunk reports exactly which rows failed and why (instead of
        // lumping the whole chunk into one generic "imported 0 rows" exception).
        console.error(`Failed to insert ${tableName} row:`, error.message);
        errors.push({
          row_number: rowIndex + 1,
          error: error.message,
          client_id: row?.client_id ?? null,
        });
        break;
      }

      delete currentRow[missingColumn];
    }
  }

  return { inserted: insertedCount, errors };
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // 1. Enforce JWT authentication on the Edge Function
    const authHeader = req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "Unauthorized: missing or invalid authorization header",
        }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    const token = authHeader.replace("Bearer ", "").trim();

    // Create Supabase client with service_role key for bypassing RLS
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    // Verify caller session using the token or allow service_role / runtime secret key
    let user: any = null;
    let isServiceSecret = token === supabaseKey;
    if (!isServiceSecret) {
      try {
        const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
        const defaultSecret =
          typeof secretKeys?.default === "string" ? secretKeys.default.trim() : "";
        if (defaultSecret && token === defaultSecret) {
          isServiceSecret = true;
        }
      } catch {
        // Ignore malformed secret map
      }
    }

    if (isServiceSecret) {
      user = { id: "00000000-0000-0000-0000-000000000000" };
    } else {
      const {
        data: { user: authUser },
        error: userError,
      } = await supabase.auth.getUser(token);

      if (userError || !authUser) {
        return new Response(
          JSON.stringify({
            success: false,
            error: "Unauthorized: invalid caller authentication token",
          }),
          { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      user = authUser;

      // Verify caller has role permission (admin, supervisor, finance_operator)
      const { data: roles, error: rolesError } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id);

      const hasAllowedRole = (roles || []).some((r: any) =>
        ["admin", "supervisor", "finance_operator", "operator", "maker"].includes(r.role),
      );

      if (rolesError || !hasAllowedRole) {
        return new Response(
          JSON.stringify({
            success: false,
            error:
              "Forbidden: caller lacks required role (admin, supervisor, finance_operator, operator, maker)",
          }),
          { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
    }

    const payload: ChunkPayload = await req.json();
    const {
      uploadId,
      targetTable,
      companyId: payloadCompanyId,
      companyName,
      companyIsin,
      fiscalYear,
      declarationId,
      bonusTaxMode: payloadBonusTaxMode,
      dividendRate,
      bonusRate,
      tdsRate,
      dividendType,
      sheetType,
      daysCount: payloadDaysCount,
      dayCountConvention,
      isPreCalculated,
      faceValue: payloadFaceValue,
    } = payload;
    const bonusTaxMode =
      payloadBonusTaxMode &&
      ["CASH_ADJUSTED", "COMPANY_PAID", "INVESTOR_PAID"].includes(payloadBonusTaxMode)
        ? payloadBonusTaxMode
        : "CASH_ADJUSTED";
    const isMutualFund = targetTable === "mutual_fund_payables";

    // Health-check / misconfigured calls should return a clear error instead of crashing
    if (!uploadId) {
      return new Response(
        JSON.stringify({ success: false, error: "Missing required field: uploadId" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    let chunkData = Array.isArray(payload.chunkData) ? payload.chunkData : [];
    const isDebenture = targetTable === "interest_payables";

    // Load active TDS rules from payable_tax_rules once per request
    const taxRulesMap = new Map<string, number>();
    const { data: activeTaxRules } = await supabase
      .from("payable_tax_rules")
      .select("payable_category, payee_classification, tax_rate")
      .eq("is_active", true);
    for (const rule of activeTaxRules || []) {
      if (rule?.payable_category && rule?.payee_classification && rule.tax_rate != null) {
        taxRulesMap.set(
          `${rule.payable_category}::${rule.payee_classification}`,
          Number(rule.tax_rate),
        );
      }
    }

    // Filter out footer/total/summary rows that carry no BOID but contain
    // "TOTAL" / "SUMMARY" markers (e.g. the trailing "NAME = TOTAL" row in
    // many CDS/Excel export files). These are not investor rows and should
    // be skipped rather than counted as import errors.
    const filteredData = chunkData.filter((row: any) => {
      if (!row || typeof row !== "object") return false;
      const boid = String(
        row.boid ||
          row.BOID ||
          row["BENEFICIARY ID"] ||
          row["CLIENT ID"] ||
          row.client_code ||
          row.ClientCode ||
          "",
      ).trim();
      if (boid) return true; // has a BOID — keep it
      // No BOID: treat as a footer/summary row if a "TOTAL"/"SUMMARY" marker is present
      const allValues = Object.values(row).filter((v) => v !== null && v !== undefined);
      return !allValues.some((v) => {
        const s = String(v).trim().toUpperCase();
        return (
          s === "TOTAL" || s === "SUMMARY" || s.startsWith("TOTAL ") || s.startsWith("SUMMARY ")
        );
      });
    });
    // Mutate chunkData to the filtered set so the rest of the function processes only investor rows
    chunkData = filteredData;

    // Dry Run mode: evaluate authoritative classification and payable_tax_rules math
    // without creating upload_history rows or requiring persistent company records.
    if (payload.dryRun === true) {
      let computedGross = 0;
      let computedTax = 0;
      let computedNet = 0;
      let validRows = 0;
      for (const row of chunkData) {
        const investorCategory = detectInvestorCategory(row, sheetType, isMutualFund);
        const rate = getCategoryTdsRate(investorCategory, isDebenture, isMutualFund, taxRulesMap);
        const rawGross = parseCleanNumber(
          row.gross_dividend ??
            row.cash_dividend ??
            row.gross_amount ??
            row.gross_interest ??
            row.amount ??
            0,
        );
        const gross = Number.isFinite(rawGross) ? roundToPaisa(rawGross) : 0;
        const tax = roundToPaisa(gross * rate);
        const net = roundToPaisa(gross - tax);
        computedGross += gross;
        computedTax += tax;
        computedNet += net;
        validRows += 1;
      }
      return new Response(
        JSON.stringify({
          success: true,
          dryRun: true,
          rowsProcessed: validRows,
          metrics: {
            totalRows: chunkData.length,
            validRows,
            computedGross: roundToPaisa(computedGross),
            computedTax: roundToPaisa(computedTax),
            computedNet: roundToPaisa(computedNet),
          },
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // 0. Ensure the upload_history record exists (bypasses RLS via service_role)
    // Strictly bound to authenticated user.id from verified JWT
    await ensureUploadRecord(supabase, uploadId, payload, user.id);

    // 1. Resolve target company strictly without silent defaults or unauthorized creation
    let companyId = payloadCompanyId || "";

    if (companyId) {
      // Validate company exists and caller has access
      const { data: hasAccess, error: accessErr } = await supabase.rpc("has_company_access", {
        _user_id: user.id,
        _company_id: companyId,
      });

      if (accessErr || !hasAccess) {
        return new Response(
          JSON.stringify({
            success: false,
            error: `Forbidden: caller does not have permission for company ${companyId}`,
          }),
          { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
    } else {
      // Try resolving by ISIN if supplied
      if (companyIsin) {
        const { data: isinComp } = await supabase
          .from("companies")
          .select("id")
          .eq("isin", companyIsin.trim())
          .maybeSingle();

        if (isinComp?.id) {
          companyId = isinComp.id;
        }
      }

      // Try resolving by exact company name if still not resolved
      if (!companyId && companyName) {
        const cleanName = companyName.trim();
        const { data: matchedCompanies } = await supabase
          .from("companies")
          .select("id")
          .ilike("company_name", cleanName);

        if (matchedCompanies && matchedCompanies.length === 1) {
          companyId = matchedCompanies[0].id;
        } else if (matchedCompanies && matchedCompanies.length > 1) {
          return new Response(
            JSON.stringify({
              success: false,
              error: `Ambiguous company name "${cleanName}". Please specify companyId explicitly.`,
            }),
            { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }
      }

      if (!companyId) {
        return new Response(
          JSON.stringify({
            success: false,
            error:
              "Unable to resolve target company for import. Please select a valid company before importing.",
          }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      // Validate caller has access to the resolved company
      const { data: hasAccess, error: accessErr } = await supabase.rpc("has_company_access", {
        _user_id: user.id,
        _company_id: companyId,
      });

      if (accessErr || !hasAccess) {
        return new Response(
          JSON.stringify({
            success: false,
            error: `Forbidden: caller does not have permission for company ${companyId}`,
          }),
          { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
    }

    // 2. Collect all unique BOIDs from the chunk
    const rowErrors: Record<string, any>[] = [];
    const boids = chunkData
      .map((row: any, idx: number) => {
        const boid = String(
          row.boid ||
            row.BOID ||
            row["BENEFICIARY ID"] ||
            row["CLIENT ID"] ||
            row.client_code ||
            row.ClientCode ||
            "",
        ).trim();
        if (boid.length < 8) {
          rowErrors.push({
            row_number: idx + 1,
            field_name: "boid",
            error_type: "missing_boid",
            error_message: "BOID is empty or invalid.",
            raw_data: row,
          });
          return null;
        }
        return boid;
      })
      .filter((b): b is string => Boolean(b));

    if (boids.length === 0) {
      return new Response(JSON.stringify({ success: true, rowsProcessed: 0, errors: rowErrors }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    // 3. Batch fetch existing clients by BOID.
    //    (chunked — a single .in() with ~1000 BOIDs returns "URI too long"
    //    and silently yields no rows)
    const existingClientMap = await fetchClientIdsByBoids(supabase, boids, companyId);

    // 4. Prepare client inserts for new BOIDs
    const newClients: any[] = [];
    const clientIdMap = new Map<string, string>();

    for (const row of chunkData) {
      const boid = String(
        row.boid ||
          row.BOID ||
          row["BENEFICIARY ID"] ||
          row["CLIENT ID"] ||
          row.client_code ||
          row.ClientCode ||
          "",
      ).trim();
      if (!boid || boid.length < 8) continue;

      if (!clientIdMap.has(boid)) {
        const isExisting = existingClientMap.has(boid);
        const resolvedId = isExisting ? existingClientMap.get(boid)! : crypto.randomUUID();
        clientIdMap.set(boid, resolvedId);
        const tempId = resolvedId;

        // Smart categorization: detect investor type from row data or sheet name
        const investorCategory = detectInvestorCategory(row, sheetType, isMutualFund);
        const holderType = mapToHolderType(investorCategory);

        function extractRowField(r: any, keys: string[]): string {
          if (!r || typeof r !== "object") return "";
          for (const k of keys) {
            if (r[k] !== undefined && r[k] !== null && String(r[k]).trim() !== "") {
              return String(r[k]).trim();
            }
          }
          const rowKeys = Object.keys(r);
          for (const targetKey of keys) {
            const cleanTarget = targetKey.toUpperCase().replace(/[_\s\-\.\/]/g, "");
            for (const rk of rowKeys) {
              const cleanRk = rk.toUpperCase().replace(/[_\s\-\.\/]/g, "");
              if (
                cleanRk === cleanTarget &&
                r[rk] !== undefined &&
                r[rk] !== null &&
                String(r[rk]).trim() !== ""
              ) {
                return String(r[rk]).trim();
              }
            }
          }
          return "";
        }

        const fullName =
          extractRowField(row, [
            "full_name",
            "name",
            "NAME",
            "SHAREHOLDER NAME",
            "HOLDER NAME",
            "UNIT HOLDER NAME",
            "BONDHOLDER NAME",
            "DEBENTURE HOLDER",
            "INVESTOR NAME",
            "ACCOUNT HOLDER",
            "APPLICANT_NAME",
            "ApplicantName",
          ]) || "Unknown Investor";

        const dob = extractRowField(row, [
          "date_of_birth",
          "dob",
          "DATE OF BIRTH",
          "DATE_OF_BIRTH",
          "BIRTH DATE",
          "BIRTH_DATE",
          "D.O.B",
          "D.O.B.",
          "DOB (BS)",
          "DOB (AD)",
          "BIRTHDATE",
        ]);

        const bankName = extractRowField(row, [
          "bank_name",
          "bank",
          "BANK NAME",
          "BANK",
          "NAME OF BANK",
          "BANK/FINANCIAL INSTITUTION",
          "BANK DETAILS",
        ]);

        const bankBranch = extractRowField(row, [
          "bank_branch",
          "branch",
          "BANK BRANCH",
          "BRANCH NAME",
          "BRANCH",
          "BANK_BRANCH",
        ]);

        const bankAccountNo = extractRowField(row, [
          "bank_account_no",
          "bank_account",
          "account_number",
          "account_no",
          "acc_no",
          "ac_no",
          "BANK A/C NO.",
          "BANK A/C NO",
          "BANK ACCOUNT NO",
          "BANK ACCOUNT NO.",
          "ACCOUNT NUMBER",
          "ACCOUNT NO",
          "A/C NO",
          "ACC NO",
          "BANK ACC NO",
          "BANK ACC NO.",
        ]);

        const accountType = extractRowField(row, [
          "account_type",
          "ACCOUNT TYPE",
          "A/C TYPE",
          "ACC TYPE",
        ]);

        const panOrCitizenship = extractRowField(row, [
          "pan_or_citizenship",
          "pan",
          "citizenship",
          "pan_no",
          "citizenship_no",
          "PAN",
          "CITIZENSHIP",
          "PAN NO",
          "PAN NO.",
          "CITIZENSHIP NO",
          "CITIZENSHIP NO.",
          "REGISTRATION NO",
        ]);

        const fatherName = extractRowField(row, [
          "father_name",
          "fatherName",
          "FATHER'S NAME",
          "FATHERS NAME",
          "FATHER_NAME",
          "FATHER NAME",
          "FATHER",
        ]);

        const grandfatherName = extractRowField(row, [
          "grandfather_name",
          "grandfatherName",
          "GRANDFATHER'S NAME",
          "GRANDFATHERS NAME",
          "GRANDFATHER_NAME",
          "GRANDFATHER NAME",
          "GRAND FATHER NAME",
        ]);

        const gender = extractRowField(row, ["gender", "GENDER", "SEX"]);
        const occupation = extractRowField(row, ["occupation", "OCCUPATION", "PROFESSION"]);
        const address = extractRowField(row, [
          "address",
          "ADDRESS",
          "FULL ADDRESS",
          "PERMANENT ADDRESS",
          "LOCATION",
        ]);
        const province = extractRowField(row, ["province", "PROVINCE", "STATE"]);
        const district = extractRowField(row, ["district", "DISTRICT"]);
        const municipality = extractRowField(row, [
          "municipality",
          "MUNICIPALITY",
          "VDC",
          "MUNICIPALITY / VDC",
          "LOCAL BODY",
        ]);
        const phone = extractRowField(row, [
          "phone",
          "mobile",
          "contact",
          "PHONE",
          "MOBILE",
          "CONTACT",
          "MOBILE NO",
          "PHONE NO",
        ]);
        const email = extractRowField(row, [
          "email",
          "EMAIL",
          "EMAIL ADDRESS",
          "E-MAIL",
          "E-MAIL ADDRESS",
        ]);
        const clientId = extractRowField(row, [
          "client_id",
          "clientId",
          "CLIENT ID",
          "CLIENT NO",
          "MEMBER ID",
        ]);

        newClients.push({
          id: tempId,
          boid,
          company_id: companyId,
          full_name: fullName,
          client_code: buildClientCode(row, boid),
          client_id: clientId || null,
          father_name: fatherName || null,
          grandfather_name: grandfatherName || null,
          pan_or_citizenship: panOrCitizenship || null,
          date_of_birth: dob || null,
          gender: gender || null,
          occupation: occupation || null,
          address: address || null,
          province: province || null,
          district: district || null,
          municipality: municipality || null,
          phone: phone || null,
          email: email || null,
          bank_name: bankName || null,
          bank_branch: bankBranch || null,
          bank_account_no: bankAccountNo || null,
          account_type: accountType || null,
          holder_type: holderType,
          payee_classification: payableClassification(investorCategory),
          payee_segment: payableSegment(investorCategory, isDebenture),
          classification_status:
            investorCategory === "UNKNOWN" ? "REVIEW_REQUIRED" : "AUTO_CLASSIFIED",
          classification_source:
            investorCategory === "UNKNOWN" ? "upload_requires_review" : "upload_evidence",
          status: "Active",
          verification_status: "Verified",
        });
      }
    }

    // 5. Batch insert new clients using the bulk_insert_clients RPC
    // which uses ON CONFLICT (boid) DO UPDATE to handle existing clients gracefully
    let clientsInserted = 0;

    if (newClients.length > 0) {
      const { data: rpcResult, error: rpcErr } = await supabase.rpc("bulk_insert_clients", {
        p_clients: newClients,
      });

      if (rpcErr) {
        console.error("bulk_insert_clients RPC failed:", rpcErr);
        // Fall back to individual inserts for the ones that failed
        for (const client of newClients) {
          const { error } = await supabase.from("clients").insert(client);
          if (error) {
            console.error(`Failed to insert client ${client.boid}:`, error);
            clientIdMap.delete(client.boid);
          } else {
            clientsInserted += 1;
          }
        }
      } else {
        clientsInserted = Number(rpcResult?.inserted ?? newClients.length ?? 0);
        // If RPC reported errors for some clients, remove them from the map
        if (rpcResult?.errors && rpcResult.errors.length > 0) {
          for (const err of rpcResult.errors) {
            if (err?.boid) {
              clientIdMap.delete(err.boid);
            }
          }
        }
      }

      // CRITICAL: Re-fetch actual client IDs from the database.
      // The bulk_insert_clients RPC uses ON CONFLICT (boid) DO UPDATE,
      // which means existing clients keep their original IDs, not the temp IDs
      // we generated. We must update clientIdMap with the real database IDs.
      // (chunked lookups to avoid "URI too long" on big chunks)
      const newBoids = newClients.map((c) => c.boid);
      const actualClientIds = await fetchClientIdsByBoids(supabase, newBoids, companyId);
      for (const [boid, cid] of actualClientIds) {
        clientIdMap.set(boid, cid);
      }

      // CRITICAL: Any client whose real row could not be confirmed in the DB
      // must NOT keep its temporary (in-memory only) UUID. If we used that
      // phantom ID as the payable's client_id, every payable in the chunk would
      // fail the client_id foreign key and the whole 1,000-row chunk would be
      // reported as "inserted: 0" -> a giant, un-actionable 16,000-row error.
      // Drop the unconfirmed ID so the rows fall through to a clear, per-row
      // client_not_found error below instead.
      for (const boid of newBoids) {
        if (!actualClientIds.has(boid)) {
          clientIdMap.delete(boid);
        }
      }
    }

    // 6. Prepare batch inserts for target table — WITH upload_id and all metadata
    const payables: any[] = [];

    for (const row of chunkData) {
      const boid = String(
        row.boid ||
          row.BOID ||
          row["BENEFICIARY ID"] ||
          row["CLIENT ID"] ||
          row.client_code ||
          row.ClientCode ||
          "",
      ).trim();
      if (!boid || boid.length < 8) continue;

      const clientId = clientIdMap.get(boid);
      if (!clientId) {
        rowErrors.push({
          row_number: chunkData.indexOf(row) + 1,
          field_name: "client",
          error_type: "client_not_found",
          error_message: `Client could not be created/resolved for BOID ${boid}.`,
          raw_data: row,
        });
        continue; // Skip if client creation failed
      }

      // Read raw values from Excel — aliases cover CDS, Mutual Fund AMC and Debenture export formats
      const sharesHeld = parseCleanNumber(
        row.shares_held ||
          row.kitta ||
          row.KITTA ||
          row["TOTA KITTA"] ||
          row["TOTAL KITTA"] ||
          row.alloted_quantity ||
          row.ALLOTED_QUANTITY ||
          row["UNITS HELD"] ||
          row["UNIT HELD"] ||
          row["UNITS"] ||
          row["UNIT"] ||
          row["NO OF UNITS"] ||
          row["NO. OF UNITS"] ||
          row["NUMBER OF UNITS"] ||
          row["UNIT BALANCE"] ||
          row["BALANCE UNITS"] ||
          row["FREE BALANCE"] ||
          row["UNIT HOLDING"] ||
          row["CURRENT HOLDING"] ||
          row["HOLDINGS"] ||
          row["QTY"] ||
          row["QUANTITY"] ||
          row["DEBENTURE UNITS"] ||
          row["FACE VALUE UNITS"] ||
          0,
      );
      const rawGross = parseCleanNumber(
        row.gross_interest ||
          row.cash_dividend ||
          row.gross_amount ||
          row.payable_amount ||
          row.INTEREST ||
          row.interest ||
          row["GROSS INTEREST"] ||
          row["INTEREST AMOUNT"] ||
          row["INT AMOUNT"] ||
          row["COUPON AMOUNT"] ||
          row["DISTRIBUTION AMOUNT"] ||
          row["GROSS DISTRIBUTION"] ||
          row["Gross Distribution"] ||
          row["GROSS AMOUNT"] ||
          row.gross_dividend ||
          row.amount ||
          row.AMOUNT ||
          0,
      );
      const rawTax = parseCleanNumber(
        row.tax_amount ||
          row.div_tax ||
          row.tax ||
          row.TAX ||
          row["TAX AMOUNT"] ||
          row["Tax Amount"] ||
          row["TAX @ 6%"] ||
          row["TAX @6%"] ||
          row["TAX @ 15%"] ||
          row["TAX @15%"] ||
          row["TAX EXEMPTED"] ||
          row["TDS"] ||
          row["TDS AMOUNT"] ||
          row["WITHHOLDING TAX"] ||
          row["TAX DEDUCTED"] ||
          0,
      );
      const rawNet = parseCleanNumber(
        row.net_payable ||
          row["NET INTEREST PAYABLE"] ||
          row.net_amount ||
          row.net ||
          row.NET ||
          row.ROUNDUP ||
          row.ROUND_UP_DIV ||
          row["NET INT"] ||
          row["NET AMOUNT"] ||
          row["NET INTEREST"] ||
          row["NET DISTRIBUTION"] ||
          0,
      );
      const bankName =
        row.bank_name || row.bankName || row.bank || row.BANK || row["BANK NAME"] || "";
      const bankAccountNo =
        row.bank_account_no ||
        row.bank_account ||
        row.bankAccount ||
        row.ACCOUNT_NUMBER ||
        row.account_number ||
        row["BANK A/C NO."] ||
        row["BANK A/C NO"] ||
        "";
      const lotName = row.lot_name || row.lot || row.LOT || "";
      const status = String(row.status || row.STATUS || "Pending").trim();
      const normalizedStatus = status.toUpperCase();
      const isPreSettled = normalizedStatus === "SUCCESS" || normalizedStatus === "PAID";
      const bankBranch =
        row.bank_branch ||
        row.branch ||
        row["BANK BRANCH"] ||
        row["BRANCH NAME"] ||
        row["BRANCH"] ||
        "";
      const remarks =
        row.remarks || row.REMARKS || row.Remarks || row["REMARK"] || row["remark"] || "";
      const instrumentRef = row.instrument_ref || row.instrument || row.INSTRUMENT || "";

      const rawDueDate = String(
        row.due_date ||
          row.dueDate ||
          row.DUE_DATE ||
          row["DUE DATE"] ||
          row.maturity_date ||
          row.maturityDate ||
          row.MATURITY_DATE ||
          row["MATURITY DATE"] ||
          row.coupon_date ||
          row.couponDate ||
          row.COUPON_DATE ||
          row["COUPON DATE"] ||
          row.payment_date ||
          row.paymentDate ||
          row.PAYMENT_DATE ||
          row["PAYMENT DATE"] ||
          row.value_date ||
          row.valueDate ||
          row.VALUE_DATE ||
          row["VALUE DATE"] ||
          row["INTEREST DATE"] ||
          row["DUE DT"] ||
          "",
      ).trim();

      let dueDate = new Date().toISOString().split("T")[0];
      if (rawDueDate) {
        if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(rawDueDate)) {
          const parts = rawDueDate.split(/[-/]/);
          dueDate = `${parts[0]}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
        } else if (/^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(rawDueDate)) {
          const parts = rawDueDate.split(/[-/]/);
          dueDate = `${parts[2]}-${parts[1].padStart(2, "0")}-${parts[0].padStart(2, "0")}`;
        } else {
          const parsed = new Date(rawDueDate);
          if (!isNaN(parsed.getTime())) {
            dueDate = parsed.toISOString().split("T")[0];
          }
        }
      }

      // *** SMART ROW-LEVEL CATEGORIZATION ***
      const investorCategory = detectInvestorCategory(row, sheetType, isMutualFund);
      // Determine TDS rate: authoritative payable_tax_rules or smart row-level fallback
      const rowTdsRate = getCategoryTdsRate(
        investorCategory,
        isDebenture,
        isMutualFund,
        taxRulesMap,
      );

      // Auto-calculate: if gross is 0 but we have shares × rate, compute it
      let grossAmount = rawGross;
      let taxAmount = rawTax;
      let netPayable = rawNet;
      const hasExplicitTaxInRow =
        row.tax_amount !== undefined ||
        row.div_tax !== undefined ||
        row.tax !== undefined ||
        row.TAX !== undefined ||
        row["TAX AMOUNT"] !== undefined ||
        row["Tax Amount"] !== undefined ||
        row["TDS"] !== undefined ||
        row["TDS AMOUNT"] !== undefined;

      if (targetTable === "dividend_payables" || targetTable === "mutual_fund_payables") {
        const defaultFaceValue = targetTable === "mutual_fund_payables" ? 10 : 100;
        const faceVal = payloadFaceValue || defaultFaceValue;

        const rowIssuedBonus = parseCleanNumber(row.bonus_issued || row.BONUS_ISSUED || 0);
        let rowBonusTax = parseCleanNumber(row.bon_tax || row.bonus_tax || 0);
        if (
          !rowBonusTax &&
          rowIssuedBonus > 0 &&
          rowTdsRate > 0 &&
          investorCategory !== "MUTUAL_FUND" &&
          investorCategory !== "TAX_EXEMPT"
        ) {
          // Bonus tax is on the FACE VALUE of bonus shares (10 for mutual funds, 100 otherwise)
          rowBonusTax = roundToPaisa(rowIssuedBonus * faceVal * rowTdsRate);
        }

        const effectiveBonusDeduction = bonusTaxMode === "CASH_ADJUSTED" ? rowBonusTax : 0;
        const netGivenBySheet = Boolean(netPayable);
        if (!isPreCalculated) {
          // Auto-calculate gross from shares × dividend rate if gross is missing
          if (!grossAmount && sharesHeld && dividendRate) {
            grossAmount = roundToPaisa(sharesHeld * (faceVal * (dividendRate / 100)));
          }
          // Auto-calculate tax from gross using the ROW-LEVEL TDS rate
          if (!taxAmount && grossAmount && rowTdsRate > 0) {
            taxAmount = roundToPaisa(grossAmount * rowTdsRate);
          }
          const totalTaxToDeduct = taxAmount + effectiveBonusDeduction;
          if (!netPayable && grossAmount) {
            netPayable = Math.max(0, roundToPaisa(grossAmount - totalTaxToDeduct));
          }
          if (!grossAmount) grossAmount = netPayable || 0;
          if (!netPayable) netPayable = Math.max(0, roundToPaisa(grossAmount - totalTaxToDeduct));
        }

        // Only subtract bonus tax from supplied sheet net if the sheet hadn't already deducted it
        const shouldDeductSuppliedBonus =
          effectiveBonusDeduction > 0 &&
          !isPreCalculated &&
          netGivenBySheet &&
          Math.abs(netPayable - (grossAmount - taxAmount)) <= 0.05;
        const resolvedNetPayable = Math.max(
          0,
          roundToPaisa(netPayable - (shouldDeductSuppliedBonus ? effectiveBonusDeduction : 0)),
        );

        payables.push({
          upload_id: uploadId,
          company_id: companyId,
          client_id: clientId,
          declaration_id: declarationId || null,
          gross_dividend: grossAmount,
          tax_amount: taxAmount,
          net_payable: resolvedNetPayable,
          shares_held: sharesHeld,
          dividend_rate: dividendRate ?? null,
          bonus_rate: bonusRate ?? null,
          tds_rate: rowTdsRate,
          dividend_type: dividendType || "Cash",
          fiscal_year: fiscalYear ?? null,
          bonus_actual: parseCleanNumber(row.bonus_actual || 0) || null,
          bonus_issued: parseCleanNumber(row.bonus_issued || 0) || null,
          bonus_fraction: parseCleanNumber(row.bonus_fraction || 0) || null,
          after_bonus_kitta: parseCleanNumber(row.after_bonus_kitta || 0) || null,
          bonus_tax: rowBonusTax || null,
          bonus_tax_mode: bonusTaxMode,
          is_tax_manual: Boolean(isPreCalculated && (rawTax > 0 || hasExplicitTaxInRow)),
          bank_name: bankName || null,
          bank_account_no: bankAccountNo || null,
          bank_branch: bankBranch || null,
          lot_name: lotName || null,
          remarks: remarks || null,
          payment_status: isPreSettled ? "Paid" : "Pending",
          paid_amount: isPreSettled ? resolvedNetPayable : 0,
          remaining_amount: isPreSettled ? 0 : resolvedNetPayable,
          payee_classification: payableClassification(investorCategory),
          payee_segment: payableSegment(investorCategory),
          classification_status:
            investorCategory === "UNKNOWN" ? "REVIEW_REQUIRED" : "AUTO_CLASSIFIED",
        });
      } else if (targetTable === "interest_payables") {
        const rawDays = Number(
          row.days_count || row.days || row.period || row.DAYS || row.PERIOD || 0,
        );
        const effectiveDays =
          payloadDaysCount || (rawDays > 0 ? rawDays : isDebenture ? 183 : null);
        const divisor =
          dayCountConvention === "30_360" || dayCountConvention === "30/360" ? 360 : 365;

        if (!isPreCalculated) {
          // Auto-calculate from shares × rate if gross missing (Debenture face value is NPR 1,000)
          if (!grossAmount && sharesHeld && dividendRate) {
            if (effectiveDays && effectiveDays > 0 && effectiveDays < divisor) {
              grossAmount = roundToPaisa(
                sharesHeld * 1000 * (dividendRate / 100) * (effectiveDays / divisor),
              );
            } else {
              grossAmount = roundToPaisa(sharesHeld * 1000 * (dividendRate / 100));
            }
          }
          // Auto-calculate tax using ROW-LEVEL TDS rate
          if (!taxAmount && grossAmount && rowTdsRate > 0) {
            taxAmount = roundToPaisa(grossAmount * rowTdsRate);
          }
          if (!netPayable && grossAmount) {
            netPayable = roundToPaisa(grossAmount - taxAmount);
          }
          if (!grossAmount) grossAmount = netPayable || 0;
          if (!netPayable) netPayable = roundToPaisa(grossAmount - taxAmount);
        }

        payables.push({
          upload_id: uploadId,
          company_id: companyId,
          client_id: clientId,
          declaration_id: declarationId || null,
          shares_held: sharesHeld || null,
          kitta: sharesHeld || null,
          gross_interest: grossAmount,
          tax_amount: taxAmount,
          net_payable: netPayable,
          tds_rate: rowTdsRate,
          is_tax_manual: Boolean(isPreCalculated && (rawTax > 0 || hasExplicitTaxInRow)),
          days_count: effectiveDays,
          due_date: dueDate,
          fiscal_year: fiscalYear ?? null,
          bank_name: bankName || null,
          bank_account_no: bankAccountNo || null,
          bank_branch: bankBranch || null,
          lot_name: lotName || null,
          instrument_ref: instrumentRef || null,
          remarks: remarks || null,
          payment_status: isPreSettled ? "Paid" : "Pending",
          paid_amount: isPreSettled ? netPayable : 0,
          remaining_amount: isPreSettled ? 0 : netPayable,
          payee_classification: payableClassification(investorCategory),
          payee_segment: payableSegment(investorCategory, true),
          classification_status:
            investorCategory === "UNKNOWN" ? "REVIEW_REQUIRED" : "AUTO_CLASSIFIED",
        });
      }
    }

    // Dry Run mode: Return authoritative calculations without database persistence
    if (payload.dryRun === true) {
      let computedGross = 0;
      let computedTax = 0;
      let computedNet = 0;
      for (const p of payables) {
        computedGross += Number(p.gross_dividend ?? p.gross_amount ?? p.gross_interest ?? 0);
        computedTax += Number(p.tax_amount || 0);
        computedNet += Number(p.net_payable || 0);
      }
      return new Response(
        JSON.stringify({
          success: true,
          dryRun: true,
          rowsProcessed: payables.length,
          metrics: {
            totalRows: chunkData.length,
            validRows: payables.length,
            computedGross: roundToPaisa(computedGross),
            computedTax: roundToPaisa(computedTax),
            computedNet: roundToPaisa(computedNet),
          },
          payables: payables.slice(0, 50),
          errors: rowErrors,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // 7. Batch insert payables with RPC and direct schema fallback
    let payablesInserted = 0;

    if (payables.length > 0) {
      const rpcName =
        targetTable === "interest_payables"
          ? "bulk_insert_interest_payables"
          : targetTable === "mutual_fund_payables"
            ? "bulk_insert_mutual_fund_payables"
            : "bulk_insert_dividend_payables";

      const { data: rpcResult, error: rpcErr } = await supabase.rpc(rpcName, {
        p_payables: payables,
      });

      if (
        !rpcErr &&
        rpcResult &&
        rpcResult.success !== false &&
        Number(rpcResult?.inserted ?? 0) > 0
      ) {
        payablesInserted = Number(rpcResult?.inserted ?? 0);
        if (Array.isArray(rpcResult?.errors)) {
          for (const err of rpcResult.errors) {
            rowErrors.push({
              row_number: 0,
              field_name: "payable",
              error_type: "payable_rpc",
              error_message: String(err?.error || "Payable insert failed"),
            });
          }
        }
      } else {
        console.warn(
          `${rpcName} RPC failed or inserted 0 rows, falling back to direct schema fallback:`,
          rpcErr?.message,
        );
        const payableResult = await insertRowsWithSchemaFallback(supabase, targetTable, payables);
        payablesInserted = payableResult.inserted;

        // Surface the REAL per-row errors instead of lumping the whole chunk into
        // one generic "imported 0 rows" exception. Each entry points back at the
        // original row so the error download shows exactly what failed and why.
        for (const perRowErr of payableResult.errors) {
          const rowNumber = Number(perRowErr?.row_number ?? 0);
          rowErrors.push({
            row_number: rowNumber,
            field_name: "payable",
            error_type: "payable_rpc",
            error_message: String(perRowErr?.error || "Payable insert failed (see SQL error)."),
            raw_data: rowNumber > 0 ? payables[rowNumber - 1] : undefined,
          });
        }
      }
    }

    // Note: clientsInserted may be 0 if all clients already existed (ON CONFLICT DO UPDATE).
    // The RPC succeeding without error means clients were upserted successfully.
    // Only fail if payables couldn't be inserted AND we have no per-row detail.
    if (payables.length > 0 && payablesInserted === 0 && rowErrors.length === 0) {
      const tableLabel =
        targetTable === "dividend_payables"
          ? "dividend"
          : targetTable === "mutual_fund_payables"
            ? "mutual fund"
            : "interest";
      throw new Error(`Import completed without writing any ${tableLabel} rows.`);
    }

    return new Response(
      JSON.stringify({
        success: true,
        rowsProcessed: payablesInserted,
        clientsCreated: clientsInserted,
        errors: rowErrors,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (error: any) {
    console.error("Edge function error:", error);
    return new Response(JSON.stringify({ success: false, error: error.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
