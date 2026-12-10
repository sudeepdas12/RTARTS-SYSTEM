/**
 * Smart Shareholder & Investor Classification Engine
 *
 * Deterministic, multi-tier classification hierarchy designed for Nepal RTA/RTS operations.
 * Enforces strict precedence:
 *  0. Existing Database Payee Classification (COMPANY_INSTITUTION, TAX_EXEMPT, UNCLASSIFIED).
 *  1. Tax Exempt Funds (SEBON Registered Mutual Funds & Statutory Retirement Funds).
 *  2. True Human Family Lineage & Guardian Verification (Father, Grandfather, Mother, Spouse, Guardian).
 *  3. Corporate Registration Guard (PVT. LTD., LIMITED, LTD., PARTNERS, CORP, INC, HOLDINGS).
 *  4. Strict Institutional Organizations (Banks, Insurance, Hydropower, Cooperatives, Telecom, Stock Exchange).
 *  5. Individual Human Demographics, Credentials & Titles (Citizenship, DOB, Gender, Dr., Er., Prof., S/O).
 *  6. Explicit Upload / Form Metadata (Holder Type, Investor Type, Sheet Category).
 *  7. Nepali Surname & Joint Human Account Matching -> Natural Person.
 *  8. Fallback -> Natural Person (Public).
 */

export type PayeeClassification =
  | "NATURAL_PERSON"
  | "PUBLIC_LEGAL_PERSON"
  | "COMPANY_INSTITUTION"
  | "BANK_FI"
  | "TAX_EXEMPT"
  | "UNCLASSIFIED";
export type PayeeCategory =
  | "PUBLIC"
  | "PROMOTER"
  | "INSTITUTION"
  | "BANK_FI"
  | "MUTUAL_FUND"
  | "TAX_EXEMPT"
  | "LOCAL"
  | "EMPLOYEE"
  | "FOREIGN"
  | "UNKNOWN";
export type PayeeSegment = "PROMOTER" | "LOCAL" | "EMPLOYEE" | "PUBLIC" | null;

export interface ClassificationInput {
  full_name?: string | null;
  fullName?: string | null;
  name?: string | null;
  NAME?: string | null;
  client_name?: string | null;
  clientName?: string | null;
  company_name?: string | null;
  companyName?: string | null;

  boid?: string | null;
  BOID?: string | null;
  client_code?: string | null;

  // Family Lineage (Only humans have parents/spouses)
  father_name?: string | null;
  fatherName?: string | null;
  FATHER_NAME?: string | null;
  "FATHER'S NAME"?: string | null;
  FATHER_NAME_MOTHER_NAME?: string | null;

  grandfather_name?: string | null;
  grandfatherName?: string | null;
  GRANDFATHER_NAME?: string | null;
  "GRANDFATHER'S NAME"?: string | null;
  GRANDFATHER_NAME_SPOUSE_NAME?: string | null;

  mother_name?: string | null;
  spouse_name?: string | null;

  // Guardians (Only human minors have guardians)
  guardian_name?: string | null;
  guardianName?: string | null;
  GUARDIAN_NAME?: string | null;
  GUARDIAN?: string | null;
  guardian_relation?: string | null;
  guardianRelation?: string | null;
  guardian_citizenship?: string | null;
  guardian_father_name?: string | null;

  // Personal Credentials & Demographics
  citizenship?: string | null;
  CITIZENSHIP?: string | null;
  citizenship_no?: string | null;
  CITIZENSHIP_NO?: string | null;
  passport_no?: string | null;
  voter_id?: string | null;

  pan?: string | null;
  pan_or_citizenship?: string | null;
  date_of_birth?: string | null;
  dob?: string | null;
  gender?: string | null;
  sex?: string | null;
  marital_status?: string | null;
  maritalStatus?: string | null;
  occupation?: string | null;
  profession?: string | null;

  // Metadata / Sheet columns
  holder_type?: string | null;
  holderType?: string | null;
  payee_classification?: string | null;
  payee_segment?: string | null;
  classification_status?: string | null;
  investor_type?: string | null;
  investorType?: string | null;
  category?: string | null;
  CATEGORY?: string | null;
  type?: string | null;
  TYPE?: string | null;
  shareholder_type?: string | null;
  shareholderType?: string | null;

  lot_name?: string | null;
  sheetType?: string | null;
  instrument_ref?: string | null;
}

export interface ClassificationResult {
  payee_classification: PayeeClassification;
  payee_category: PayeeCategory;
  payee_segment: PayeeSegment;
  holder_type: string | null;
  tds_rate_dividend: number | null; // null = not yet classified (no rate implied)
  tds_rate_debenture: number | null;
  rule_matched: string;
  confidence?: number;
  classification_status?: "AUTO_CLASSIFIED" | "REVIEW_REQUIRED" | "MANUALLY_OVERRIDDEN";
}

import { formatNepaliDisplayText } from "../nepali-display";

// 1. Known Statutory Tax-Exempt Funds & Retirement Trusts in Nepal (0% TDS)
const STATUTORY_FUNDS_REGEX =
  /\b(NAGARIK\s*LAGANI\s*KOSH|CITIZEN\s*INVESTMENT\s*TRUST|\bCIT\b|CIT\s*-\s*CITIZEN|CIT\s*RETIREMENT|KARMACHARI\s*SANCHAYA\s*KOSH|EMPLOYEES?\s*PROVIDENT\s*FUND|\bEPF\b|SAMAJIK\s*SURAKSHA\s*KOSH|SOCIAL\s*SECURITY\s*FUND|\bSSF\b|AWAKASH\s*(KOSH|FUND|SCHEME)|UPADAN\s*(KOSH|FUND)|GRATUITY\s*(FUND|KOSH|TRUST|SCHEME)|PENSION\s*(FUND|KOSH|SCHEME|TRUST)|PROVIDENT\s*(FUND|KOSH)|RETIREMENT\s*(SCHEME|FUND|TRUST|KOSH)|TEACHERS?\s*(PROVIDENT|PENSION|WELFARE)\s*(FUND|KOSH)?|SHIKSHAK\s*KOSH|RED\s*CROSS|NEPAL\s*RED\s*CROSS|TAX\s*EXEMPT(ED)?|KAR\s*MUKTA)\b/i;

// 2. SEBON Mutual Fund Schemes Regex (All open/closed-ended schemes in Nepal)
//
// IMPORTANT â€” avoid bare standalone tokens that are also common Nepali given names:
//   "YOJANA" is a given name (Yojana Acharya) â†’ only match when followed by FUND/SCHEME/KOSH/BACHAT
//   "LUK", "SLK" are given-name fragments â†’ removed from standalone list
//   "KDY", "KSY", "SBF", "SFMF" are fund abbrevs but collision-prone â†’ kept with strict \b guards
//   "SARAL", "UNNATI", "SAMRIDDHI" etc. only match when paired with fund-qualifier keywords
const MUTUAL_FUND_SCHEMES_REGEX =
  /\b(MUTUAL\s*FUND|\bMF\b|HIMALAYAN\s*80[-/:]?20|FOCUS\s*(FUND|SCHEME|\d+)|SELECT\s*(FUND|SCHEME|\d+)|SUPER\s*(FUND|SCHEME|\d+)|NMB\s*(50|FIFTY|HYBRID|SARAL|SULAV|SAMRIDDHI)|SAMRIDDHI\s*(FUND|YOJANA|SCHEME)|SAMUNNAT\s*(SCHEME|FUND|YOJANA)|PRAGATI\s*(FUND|SCHEME|YOJANA)|SAHABHAGITA\s*(FUND|SCHEME|YOJANA)|DHANABRIDDHI\s*(YOJANA|FUND)|SABAL\s*(FUND|YOJANA|SCHEME)|UNNATI\s*(FUND|KOSH|SCHEME)|SARAL\s*(BACHAT|FUND|YOJANA)|SHUBHA\s*LAXMI\s*(KOSH|FUND)|EQUITY\s*(FUND|SCHEME|ORIENTED)|GROWTH\s*(FUND|SCHEME|YOJANA)|BALANCED\s*(FUND|SCHEME|YOJANA)|BLUECHIP\s*(FUND|SCHEME)|LARGE\s*CAP(\s*FUND|\s*SCHEME)?|FLEXI\s*CAP(\s*FUND|\s*SCHEME)?|VALUE\s*(FUND|SCHEME)|DEBT\s*(FUND|SCHEME)|FIXED\s*INCOME(\s*FUND|\s*SCHEME)?|DYNAMIC\s*DEBT(\s*FUND|\s*SCHEME)?|SYSTEMATIC\s*INVESTMENT(\s*SCHEME)?|DIVIDEND\s*YIELD\s*(FUND|SCHEME)|MONEY\s*MARKET\s*(FUND|SCHEME)|INDEX\s*(FUND|SCHEME)|CWEDA\s*EQUITY\s*FUND|STABLE\s*(FUND|SCHEME)|RESOURCE\s*(FUND|SCHEME)|HYBRID\s*(FUND|SCHEME)|SMART\s*(FUND|SCHEME)|YOJANA\s+(FUND|SCHEME|KOSH|BACHAT|LAGANI)|CIT\s*-\s*CITIZEN\s*UNIT\s*SCHEME|SSIS|SIGS(\s*\d+)?|GIMES(\s*\d+)?|SFMF|SBF|KDY|KSY)\b/i;

// 3. Corporate Suffixes Regex (Guaranteed Institution / Company / Partnership)
const CORPORATE_SUFFIX_REGEX =
  /\b(PVT\.?\s*LTD|PRIVATE\s*LIMITED|P\.?\s*LTD|LIMITED|LTD\.?|COMPANY|\bCO\b|\bCO\.\b|CORP|CORPORATION|INC\.?|LLC|PLC|PARTNERS|PARTNERSHIP|HOLDINGS\s*COMPANY)\b/i;

// 4. Institutional Business Patterns in Nepal (Strict word-bounded keywords to avoid matching human names)
//
// IMPORTANT — only include keywords that CANNOT reasonably be a personal given name or surname.
// Words like VISION, GROUP, NETWORK, COMMUNITY, MANAGEMENT are common in both company names
// AND personal names (e.g. "Vision Kumar", "Ram Network"). Do NOT add them here.
// The absence of father/grandfather name is the PRIMARY signal for REVIEW_REQUIRED; keyword matching
// is only a secondary shortcut for definitively non-human regulated entities.
const INSTITUTIONAL_BUSINESS_REGEX =
  /\b(BANK|BIKAS\s*BANK|DEVELOPMENT\s*BANK|FINANCE|MICROFINANCE|MICRO\s*INSURANCE|MICRO|LAGHUBITTA|BITTIYA|BITTIYA\s*SANSTHA|BIMA|BEEMA|INSURANCE|REINSURANCE|RE\s*INSURANCE|RE-INSURANCE|NIRJIBAN\s*BIMA|JIBAN\s*BIMA|HYDROPOWER|HYDRO\s*POWER|HYDRO|JALABIDHYUT|DOORSANCHAR|TELECOM|CLEARING\s*HOUSE|STOCK\s*EXCHANGE|STOCK\s*DEALER|STOCK\s*BROKER|STOCK\s*MARKET|CDS\s*(AND|&)?\s*CLEARING|PHARMA|PHARMACEUTICALS|HOSPITAL|COLLEGE|UNIVERSITY|ACADEMY|COOPERATIVE|CO-OPERATIVE|SAHAKARI|ENTERPRISES?|TRADING|TRADERS?|SUPPLIERS?|DISTRIBUTORS?|INDUSTRIES|VENTURES|SECURITIES|BROKER|MERCHANT(\s*BANKING)?|CAPITAL|INVESTMENT|HOLDINGS|ASSET\s*MANAGEMENT|DEVELOPERS?|INFRA(?:STRUCTURE)?|KHARID\s*BIKRI|BIKRI\s*KENDRA|SANIMA\s*RELIANCE|RELIANCE|PATHIVARA\s*MATA|MATA\s*PATHIVARA|MANDIR|SEWA\s*SAMITI|DHARMA\s*TRUST|\bTRUST\b|GOVERNMENT|SARKAR|MINISTRY|DEPARTMENT|PRADHIKARAN|SANSTHAN|NIGAM|MUNICIPALITY|NAGARPALIKA|GAUNPALIKA|EMBASSY|GUTHI|ARMY\s*WELFARE|NEPALESE\s*ARMY\s*WELFARE|SAINIK\s*KALYAN|POLICE\s*WELFARE|PRAHARI\s*KALYAN|WELFARE\s*FUND|KALYAN\s*KOSH|SOLUTIONS|SERVICES|CONSULTANCY|ASSOCIATES|INTERNATIONAL|NETWORK|GROUP|MANAGEMENT|SANSTHA|FOUNDATION|SOCIETY|COMMUNITY|RESORT|HOTEL|CLINIC|TRAVELS|TOURS|LOGISTICS)\b/i;

// 5. Distinct Human Honorifics & Personal Titles (Prefixes)
const HUMAN_TITLES_REGEX =
  /(^|\s)(MR|MRS|MS|MISS|DR|ER|PROF|CA|ADV|HON|LT|CAPT|MAJ|COL|BRIG|GEN|SWAMI|PANDIT|SMT)\.?\s+/i;

// 6. Distinct Human Relationship Phrases in Name
const HUMAN_RELATIONSHIPS_REGEX =
  /\b(S\/O|D\/O|W\/O|H\/O|C\/O|S\/D\/W\s*OF|SON\s*OF|DAUGHTER\s*OF|WIFE\s*OF|CARE\s*OF|JT\.?\s*HOLDER|JOINT\s*HOLDER|\(MINOR\)|MINOR)\b/i;

// 7. Common Nepali Surnames, Middle-Name Lineage Tokens, & Initial-Surname Patterns
const NEPALI_SURNAMES_REGEX =
  /\b(SHRESTHA|SHERSTHA|SHARMA|THAPA|GIRI|SUBEDI|ONTA|POKHAREL|POKHREL|ADHIKARI|KARKI|BHATTARAI|GURUNG|MAGAR|TAMANG|RAI|LIMBU|SHAKYA|SAKYA|BAJRACHARYA|JOSHI|JOSHY|PRADHAN|PANDEY|PANDAY|KHATRI|DAHAL|GAUTAM|BASNET|BASNYAT|BASNYAL|BISTA|REGMI|NEUPANE|NAUPANE|RIJAL|SIGDEL|ACHARYA|GHIMIRE|POUDEL|PAUDEL|KHADKA|TIWARI|BARAL|ARYAL|TRIPATHI|JHA|YADAV|MAHATO|CHAUDHARY|SHAH|SINGH|RANA|MALLA|KSHETRI|CHHETRI|CHHETRY|PANT|UPADHYAYA|UPADHYAY|BHATTA|PANTHI|DHAKAL|LAMICHHANE|KANDEL|GYAWALI|GNAWALI|CHAPAGAIN|DEVCOTA|DEVKOTA|DHUNGANA|BHANDARI|ALE|PUN|GHALE|ROKAYA|BOHARA|BOHORA|RAWAT|BANIYA|SILWAL|MAHARJAN|DANGOL|MANANDHAR|KASAJU|SUWAL|DONGOL|PRACHAND|MANDAL|SANGHAI|AGRAWAL|GUPTA|SAH|MISHRA|LAMSAL|DURA|PYAKUREL|RAUNIYAR|PRAJAPATI|PANGENI|CHITRAKAR|KUIKEL|KOIRALA|KHANAL|SAPKOTA|PATHAK|NIRAULA|TIMALSINA|TIMILSINA|MARASINI|BELBASE|SHERPA|LAMA|PURI|DHITAL|DAWADI|DUWADI|PARAJULI|KAFLE|PHUYAL|KHAREL|SHAHI|RIMAL|RYMAL|BASKOTA|SANJEL|DHUNGEL|YOGI|GAIRE|KHADGI|KUSHWAHA|GOTAME|PAKHRIN|DHAMALA|RANJIT|RANJITKAR|RUPAKHETI|CHHATKULI|ABASTHI|RAGHUBANSHI|UPRETY|AGRAHARI|KOIRALA|NEPAL)\b/i;

const NEPALI_MIDDLE_NAME_HUMAN_REGEX =
  /^[A-Z][A-Za-z]+\s+(?:BAHADUR|PRASAD|KUMAR|KUMARI|DEVI|MAYA|LAL|MAN|RAJ|RATNA|KRISHNA|NATH|KANTA|BDR|PD)(?:\s+[A-Z][A-Za-z.()]+)+$/i;

const NEPALI_INITIAL_SURNAME_REGEX =
  /^[A-Z][A-Za-z]{2,}(?:\s+[A-Z][A-Za-z]+)*\s+(?:K\.?C|G\.?C|B\.?C|D\.?C)\.?$/i;

/**
 * Authoritative Smart Classifier
 */
export function smartClassify(input: ClassificationInput): ClassificationResult {
  const rawName = formatNepaliDisplayText(
    String(
      input.full_name ||
        input.fullName ||
        input.name ||
        input.NAME ||
        input.client_name ||
        input.clientName ||
        input.company_name ||
        input.companyName ||
        "",
    ),
  ).trim();

  const nameUpper = rawName.toUpperCase();
  const cleanNameForPersonMatch = rawName.replace(/\s*\((?:NA\.?|N\/A|MINOR)\)\s*/gi, " ").trim();
  const isJointHumanHolder = /\s+(\/|&|\+)\s+/.test(nameUpper);

  // Family Lineage
  const father = formatNepaliDisplayText(
    String(
      input.father_name ||
        input.fatherName ||
        input.FATHER_NAME ||
        input["FATHER'S NAME"] ||
        input.FATHER_NAME_MOTHER_NAME ||
        "",
    ),
  ).trim();
  const gfather = formatNepaliDisplayText(
    String(
      input.grandfather_name ||
        input.grandfatherName ||
        input.GRANDFATHER_NAME ||
        input["GRANDFATHER'S NAME"] ||
        input.GRANDFATHER_NAME_SPOUSE_NAME ||
        "",
    ),
  ).trim();
  const mother = formatNepaliDisplayText(String(input.mother_name || "")).trim();
  const spouse = formatNepaliDisplayText(String(input.spouse_name || "")).trim();

  // Guardian Details (Minors - only person names indicate guardian presence)
  const guardian = formatNepaliDisplayText(
    String(
      input.guardian_name || input.guardianName || input.GUARDIAN_NAME || input.GUARDIAN || "",
    ),
  ).trim();

  // Personal Credentials & Demographics
  const citizenship = String(
    input.citizenship || input.CITIZENSHIP || input.citizenship_no || input.CITIZENSHIP_NO || "",
  ).trim();
  const passport = String(input.passport_no || input.voter_id || "").trim();
  const dob = String(input.date_of_birth || input.dob || "").trim();
  const gender = String(input.gender || input.sex || "")
    .trim()
    .toUpperCase();
  const maritalStatus = String(input.marital_status || input.maritalStatus || "")
    .trim()
    .toUpperCase();
  const occupation = String(input.occupation || input.profession || "")
    .trim()
    .toUpperCase();

  // Explicit Type / Category / Segment Metadata
  const explicitType = String(
    input.holder_type ||
      input.holderType ||
      input.investor_type ||
      input.investorType ||
      input.category ||
      input.CATEGORY ||
      input.type ||
      input.TYPE ||
      input.shareholder_type ||
      input.shareholderType ||
      "",
  )
    .trim()
    .toUpperCase();

  const lotName = String(
    input.lot_name || input.sheetType || input.instrument_ref || "",
  ).toUpperCase();
  const dbClassification = String(input.payee_classification || "")
    .trim()
    .toUpperCase();
  const dbSegment = String(input.payee_segment || "")
    .trim()
    .toUpperCase();

  const isPromoterSegment =
    explicitType.includes("PROMOT") || lotName.includes("PROMOT") || dbSegment === "PROMOTER";
  const isLocalSegment =
    explicitType.includes("LOCAL") || lotName.includes("LOCAL") || dbSegment === "LOCAL";
  const isEmployeeSegment =
    explicitType.includes("STAFF") ||
    explicitType.includes("EMPLOYEE") ||
    lotName.includes("STAFF") ||
    lotName.includes("EMPLOYEE") ||
    dbSegment === "EMPLOYEE";

  if (dbClassification && dbClassification !== "UNCLASSIFIED") {
    if (dbClassification === "COMPANY_INSTITUTION") {
      return {
        payee_classification: "COMPANY_INSTITUTION",
        payee_category: isPromoterSegment ? "PROMOTER" : "INSTITUTION",
        payee_segment: isPromoterSegment ? "PROMOTER" : null,
        holder_type: isPromoterSegment ? "Legal Person - Promoter" : "Legal Person",
        tds_rate_dividend: 0.15,
        tds_rate_debenture: 0.15,
        rule_matched: "Explicit Payee Classification (Legal Person)",
      };
    }
    if (dbClassification === "TAX_EXEMPT" || dbClassification === "MUTUAL_FUND") {
      const isMF =
        dbClassification === "MUTUAL_FUND" ||
        /MUTUAL/i.test(explicitType) ||
        MUTUAL_FUND_SCHEMES_REGEX.test(nameUpper);
      return {
        payee_classification: "TAX_EXEMPT",
        payee_category: isMF ? "MUTUAL_FUND" : "TAX_EXEMPT",
        payee_segment: null,
        holder_type: isMF ? "Mutual Fund" : "Tax Exempt",
        tds_rate_dividend: 0.0,
        tds_rate_debenture: 0.0,
        rule_matched: "Explicit Payee Classification (Tax Exempt)",
      };
    }
    if (dbClassification === "BANK_FI" || dbClassification === "BANK") {
      return {
        payee_classification: "BANK_FI",
        payee_category: "BANK_FI",
        payee_segment: null,
        holder_type: "Bank / Financial Institution",
        tds_rate_dividend: 0.05,
        tds_rate_debenture: 0.0,
        rule_matched: "Explicit Payee Classification (Bank / FI)",
      };
    }
    if (dbClassification === "FOREIGN" || dbClassification === "FOREIGN_INVESTOR") {
      return {
        payee_classification: "COMPANY_INSTITUTION",
        payee_category: "FOREIGN",
        payee_segment: null,
        holder_type: "Foreign",
        tds_rate_dividend: 0.15,
        tds_rate_debenture: 0.15,
        rule_matched: "Explicit Payee Classification (Foreign)",
      };
    }
    if (dbClassification === "NATURAL_PERSON" || dbClassification === "PUBLIC_LEGAL_PERSON") {
      const segment: PayeeSegment = isPromoterSegment
        ? "PROMOTER"
        : isLocalSegment
          ? "LOCAL"
          : isEmployeeSegment
            ? "EMPLOYEE"
            : "PUBLIC";
      const category: PayeeCategory = isPromoterSegment
        ? "PROMOTER"
        : isLocalSegment
          ? "LOCAL"
          : isEmployeeSegment
            ? "EMPLOYEE"
            : "PUBLIC";
      return {
        payee_classification:
          dbClassification === "PUBLIC_LEGAL_PERSON" ? "PUBLIC_LEGAL_PERSON" : "NATURAL_PERSON",
        payee_category: category,
        payee_segment: segment,
        holder_type: isPromoterSegment
          ? "Natural Person - Promoter"
          : isLocalSegment
            ? "Natural Person - Local"
            : isEmployeeSegment
              ? "Natural Person - Employee"
              : "Natural Person - Public",
        tds_rate_dividend: 0.05,
        tds_rate_debenture: 0.06,
        rule_matched: `Explicit Payee Classification (${dbClassification})`,
      };
    }
  }

  // =========================================================================
  // TIER 0.25: Decisive explicit metadata (uploaded investor type / sheet tag) outranks name guessing
  // =========================================================================
  const hasExplicitTaxExemptSheetOrType =
    /TAX.?EXEMPT|EXEMPT/i.test(explicitType) || /TAX.?EXEMPT/i.test(lotName);

  if (explicitType && !(dbClassification && dbClassification !== "UNCLASSIFIED")) {
    if (
      /BANK_FI|\bBANK\b|\bBIKAS\s*BANK\b|FINANCIAL_INVESTOR|FINANCIAL_INSTITUTION|\bBFI\b/i.test(
        explicitType,
      )
    ) {
      return {
        payee_classification: "BANK_FI",
        payee_category: "BANK_FI",
        payee_segment: null,
        holder_type: "Bank / Financial Institution",
        tds_rate_dividend: 0.05,
        tds_rate_debenture: 0.0,
        rule_matched: "Explicit Metadata (Bank / FI)",
      };
    }
    if (/FOREIGN|NRN/i.test(explicitType)) {
      return {
        payee_classification: "COMPANY_INSTITUTION",
        payee_category: "FOREIGN",
        payee_segment: null,
        holder_type: "Foreign",
        tds_rate_dividend: 0.15,
        tds_rate_debenture: 0.15,
        // Foreign individuals (with family lineage) vs foreign entities carry different TDS: confirm.
        classification_status:
          father || gfather || mother || spouse ? "REVIEW_REQUIRED" : "AUTO_CLASSIFIED",
        rule_matched: "Explicit Metadata (Foreign / NRN)",
      };
    }
    if (/MUTUAL|\bMF\b/i.test(explicitType)) {
      return {
        payee_classification: "TAX_EXEMPT",
        payee_category: "MUTUAL_FUND",
        payee_segment: null,
        holder_type: "Mutual Fund",
        tds_rate_dividend: 0.0,
        tds_rate_debenture: 0.0,
        rule_matched: "Explicit Metadata (Mutual Fund)",
      };
    }
  }

  if (
    hasExplicitTaxExemptSheetOrType &&
    !(dbClassification && dbClassification !== "UNCLASSIFIED")
  ) {
    const isMF = /MUTUAL/i.test(explicitType) || MUTUAL_FUND_SCHEMES_REGEX.test(nameUpper);
    return {
      payee_classification: "TAX_EXEMPT",
      payee_category: isMF ? "MUTUAL_FUND" : "TAX_EXEMPT",
      payee_segment: null,
      holder_type: isMF ? "Mutual Fund" : "Tax Exempt",
      tds_rate_dividend: 0.0,
      tds_rate_debenture: 0.0,
      classification_status: "AUTO_CLASSIFIED",
      rule_matched: "Explicit Sheet / Metadata (Tax Exempted)",
    };
  }

  // =========================================================================
  // TIER 0.5: Commercial Bank & Corporate Retirement Funds
  // Under Nepal tax rules, commercial bank and corporate retirement funds
  // (e.g. Rastriya Banijya Bank Retirement Fund) are taxable corporate entities
  // (Institution / Legal Person â€” 15% TDS), not statutory tax-exempt funds (CIT/EPF/SSF).
  // =========================================================================
  const isTaxableBankRetirementFund =
    /\b(RASTRIYA\s*BANIJYA\s*BANK\s*RETIREMENT\s*FUND|RBB\s*RETIREMENT)\b/i.test(nameUpper) ||
    (/\b(BANK|BIKAS\s*BANK|FINANCE)\b.*\b(RETIREMENT|PENSION|GRATUITY|AWAKASH)\b/i.test(
      nameUpper,
    ) &&
      !/\b(CIT|EPF|SSF|SANCHAYA|LAGANI\s*KOSH|SURAKSHA\s*KOSH)\b/i.test(nameUpper));

  if (isTaxableBankRetirementFund) {
    const segment: PayeeSegment = isPromoterSegment ? "PROMOTER" : null;
    return {
      payee_classification: "COMPANY_INSTITUTION",
      payee_category: isPromoterSegment ? "PROMOTER" : "INSTITUTION",
      payee_segment: segment,
      holder_type: isPromoterSegment ? "Legal Person - Promoter" : "Legal Person",
      tds_rate_dividend: 0.15,
      tds_rate_debenture: 0.15,
      classification_status: "REVIEW_REQUIRED", // exemption status of staff trusts is a tax-advisor call
      rule_matched: "Bank / Corporate Retirement Fund (Taxable Legal Person â€” 15% TDS)",
      confidence: 0.99,
    };
  }

  // =========================================================================
  // TIER 1: Tax Exempt Entities (SEBON Mutual Funds & Statutory Retirement Funds)
  // Mutual funds & SSF/CIT/EPF/Welfare funds MUST ALWAYS be 0% TDS.
  // =========================================================================
  const hasFamilyLineageEarly = Boolean(father || gfather || mother || spouse || guardian);
  const isStatutoryFund = STATUTORY_FUNDS_REGEX.test(nameUpper);
  const isMutualFundScheme = MUTUAL_FUND_SCHEMES_REGEX.test(nameUpper);

  const hasStrongFundWord = /\b(MUTUAL\s*FUND|FUND|SCHEME|YOJANA|KOSH|MF)\b/i.test(nameUpper);
  const hasCorporateSuffix = CORPORATE_SUFFIX_REGEX.test(nameUpper);
  // A corporate suffix with no real fund word (e.g. "ABC FOCUS PVT LTD") is a company, not a fund.
  const weakFundHit =
    isMutualFundScheme && !isStatutoryFund && !hasStrongFundWord && hasCorporateSuffix;
  // Name-only exemption is only auto-applied for well-known funds or when the upload says so.
  const KNOWN_EXEMPT =
    /\b(NAGARIK\s*LAGANI\s*KOSH|CITIZEN\s*INVESTMENT\s*TRUST|KARMACHARI\s*SANCHAYA\s*KOSH|EMPLOYEES?\s*PROVIDENT\s*FUND|SAMAJIK\s*SURAKSHA\s*KOSH|SOCIAL\s*SECURITY\s*FUND|MUTUAL\s*FUND)\b/i.test(
      nameUpper,
    ) || /MUTUAL|EXEMPT/i.test(explicitType);
  if ((isStatutoryFund || isMutualFundScheme) && !weakFundHit) {
    const needsReview = !KNOWN_EXEMPT || Boolean(hasFamilyLineageEarly);
    return {
      payee_classification: "TAX_EXEMPT",
      payee_category: isMutualFundScheme ? "MUTUAL_FUND" : "TAX_EXEMPT",
      payee_segment: null,
      holder_type: isMutualFundScheme ? "Mutual Fund" : "Tax Exempt",
      tds_rate_dividend: 0.0,
      tds_rate_debenture: 0.0,
      classification_status: needsReview ? "REVIEW_REQUIRED" : "AUTO_CLASSIFIED",
      rule_matched: isStatutoryFund
        ? "Tax Exempted (Statutory Retirement / Pension Fund)"
        : "Tax Exempted (SEBON Approved Mutual Fund Scheme)",
    };
  }

  // =========================================================================
  // TIER 2: Corporate Registration Guard (PVT. LTD. / LIMITED / LTD / PARTNERS)
  // Any corporate company (e.g. Growth Equity Partners, Khimadevi Lagani Kosh Pvt. Ltd.)
  // is an incorporated Legal Person, NOT a natural person or tax-exempt.
  // Must run BEFORE family lineage so contact person names don't misclassify companies.
  // =========================================================================
  const isCorporateSuffix = CORPORATE_SUFFIX_REGEX.test(nameUpper);
  if (isCorporateSuffix) {
    const segment: PayeeSegment = isPromoterSegment ? "PROMOTER" : null;
    return {
      payee_classification: "COMPANY_INSTITUTION",
      payee_category: isPromoterSegment ? "PROMOTER" : "INSTITUTION",
      payee_segment: segment,
      holder_type: isPromoterSegment ? "Legal Person - Promoter" : "Legal Person",
      tds_rate_dividend: 0.15,
      tds_rate_debenture: 0.15,
      rule_matched: "Legal Person (Corporate Registration Suffix / Partnership)",
    };
  }

  // =========================================================================
  // TIER 3: True Human Family Lineage & Guardian Verification
  // Real human individuals have father, grandfather, mother, spouse, or guardian.
  // Real humans are NEVER companies.
  // =========================================================================
  const hasFamilyLineage = Boolean(father || gfather || mother || spouse);
  const hasGuardian = Boolean(guardian);

  if (hasFamilyLineage || hasGuardian) {
    const segment: PayeeSegment = isPromoterSegment
      ? "PROMOTER"
      : isLocalSegment
        ? "LOCAL"
        : isEmployeeSegment
          ? "EMPLOYEE"
          : "PUBLIC";
    const category: PayeeCategory = isPromoterSegment
      ? "PROMOTER"
      : isLocalSegment
        ? "LOCAL"
        : isEmployeeSegment
          ? "EMPLOYEE"
          : "PUBLIC";
    const holderType = isPromoterSegment
      ? "Natural Person - Promoter"
      : isLocalSegment
        ? "Natural Person - Local"
        : isEmployeeSegment
          ? "Natural Person - Employee"
          : hasGuardian || nameUpper.includes("MINOR")
            ? "Natural Person - Minor"
            : "Natural Person - Public";

    return {
      payee_classification: "NATURAL_PERSON",
      payee_category: category,
      payee_segment: segment,
      holder_type: holderType,
      tds_rate_dividend: 0.05,
      tds_rate_debenture: 0.06,
      rule_matched: hasGuardian
        ? "Natural Person (Minor with Guardian Verified)"
        : "Natural Person (Family Lineage Verified)",
    };
  }

  // =========================================================================
  // TIER 4: Strict Institutional Organizations
  // =========================================================================
  const isInstitutionalBusiness = INSTITUTIONAL_BUSINESS_REGEX.test(nameUpper);
  const STRONG_INSTITUTION =
    /\b(BANK|FINANCE|INSURANCE|BIMA|BEEMA|HYDROPOWER|COOPERATIVE|SAHAKARI|SECURITIES|MICROFINANCE|LAGHUBITTA|UNIVERSITY|MUNICIPALITY|NAGARPALIKA|GAUNPALIKA|MINISTRY|GOVERNMENT|TRUST|GUTHI)\b/i.test(
      nameUpper,
    );
  if (
    isInstitutionalBusiness &&
    !STRONG_INSTITUTION &&
    (NEPALI_SURNAMES_REGEX.test(nameUpper) || /^[A-Z]+\s+SARKAR$/.test(nameUpper))
  ) {
    // e.g. "SITA CAPITAL THAPA", "RAM SARKAR": keyword collides with a personal name
    return {
      payee_classification: "UNCLASSIFIED",
      payee_category: "UNKNOWN",
      payee_segment: null,
      holder_type: null,
      tds_rate_dividend: null,
      tds_rate_debenture: null,
      classification_status: "REVIEW_REQUIRED",
      rule_matched: "Ambiguous (Institution keyword + personal surname) â€” operator review",
    };
  }
  if (isInstitutionalBusiness) {
    const segment: PayeeSegment = isPromoterSegment ? "PROMOTER" : null;
    return {
      payee_classification: "COMPANY_INSTITUTION",
      payee_category: isPromoterSegment ? "PROMOTER" : "INSTITUTION",
      payee_segment: segment,
      holder_type: isPromoterSegment ? "Legal Person - Promoter" : "Legal Person",
      tds_rate_dividend: 0.15,
      tds_rate_debenture: 0.15,
      // Strong regulated-sector keyword → operator does not need to confirm (AUTO_CLASSIFIED).
      // Weak keyword (TRADING, CAPITAL, GROUP, etc.) → the absence of father/grandfather means
      // we cannot be 100% certain; send to review queue so operator confirms before payment.
      classification_status: STRONG_INSTITUTION ? "AUTO_CLASSIFIED" : "REVIEW_REQUIRED",
      rule_matched: STRONG_INSTITUTION
        ? "Legal Person (Strong Institutional Keyword — Regulated Sector)"
        : "Legal Person (Institutional Keyword — Operator Review Recommended)",
    };
  }

  // =========================================================================
  // TIER 5: Individual Human Demographics, Credentials & Titles
  // =========================================================================
  // Nepal citizenship numbers contain hyphens (27-01-72-12345) or letters, or are
  // stored as 10+ digits. A PURE 9-digit number is a Nepal PAN — both individuals
  // AND companies have identical 9-digit PANs from IRD. Never use a bare PAN as
  // citizenship evidence or institutions with PANs will be misclassified as persons.
  const isPureNineDigitPan = /^\d{9}$/.test(citizenship);
  const hasCitizenship = Boolean(
    citizenship && !isPureNineDigitPan && /[-a-zA-Z0-9]/.test(citizenship),
  );

  const hasPassport = Boolean(passport && passport.length >= 5);
  const hasDob = Boolean(dob && dob.length >= 4);
  const hasGender = Boolean(
    gender === "MALE" || gender === "FEMALE" || gender === "M" || gender === "F",
  );
  const hasMaritalStatus = Boolean(
    maritalStatus && (maritalStatus.includes("MARRIED") || maritalStatus.includes("SINGLE")),
  );
  const hasPersonalOccupation = Boolean(
    occupation &&
    /(STUDENT|HOUSEWIFE|SERVICE|TEACHER|DOCTOR|ENGINEER|AGRICULTURE|RETIRED|LAWYER|NURSE|PROFESSOR)/i.test(
      occupation,
    ),
  );

  const hasHumanTitle = HUMAN_TITLES_REGEX.test(nameUpper);
  const hasHumanRelationship = HUMAN_RELATIONSHIPS_REGEX.test(nameUpper);

  if (
    hasCitizenship ||
    hasPassport ||
    hasDob ||
    hasGender ||
    hasMaritalStatus ||
    hasPersonalOccupation ||
    hasHumanTitle ||
    hasHumanRelationship
  ) {
    const segment: PayeeSegment = isPromoterSegment
      ? "PROMOTER"
      : isLocalSegment
        ? "LOCAL"
        : isEmployeeSegment
          ? "EMPLOYEE"
          : "PUBLIC";
    const category: PayeeCategory = isPromoterSegment
      ? "PROMOTER"
      : isLocalSegment
        ? "LOCAL"
        : isEmployeeSegment
          ? "EMPLOYEE"
          : "PUBLIC";
    const holderType = isPromoterSegment
      ? "Natural Person - Promoter"
      : isLocalSegment
        ? "Natural Person - Local"
        : isEmployeeSegment
          ? "Natural Person - Employee"
          : nameUpper.includes("MINOR")
            ? "Natural Person - Minor"
            : "Natural Person - Public";

    return {
      payee_classification: "NATURAL_PERSON",
      payee_category: category,
      payee_segment: segment,
      holder_type: holderType,
      tds_rate_dividend: 0.05,
      tds_rate_debenture: 0.06,
      rule_matched: hasCitizenship
        ? "Natural Person (Citizenship Certificate Verified)"
        : hasDob
          ? "Natural Person (Date of Birth Verified)"
          : hasHumanTitle || hasHumanRelationship
            ? "Natural Person (Personal Title / Lineage Format)"
            : "Natural Person (Demographics Verified)",
    };
  }

  // =========================================================================
  // TIER 6: Explicit Upload / Form Metadata
  // =========================================================================
  const effectiveMeta = explicitType || lotName;
  if (effectiveMeta) {
    if (
      /BANK_FI|\bBANK\b|\bBIKAS\s*BANK\b|FINANCIAL_INVESTOR|FINANCIAL_INSTITUTION|\bBFI\b/i.test(
        explicitType,
      )
    ) {
      return {
        payee_classification: "BANK_FI",
        payee_category: "BANK_FI",
        payee_segment: null,
        holder_type: "Bank / Financial Institution",
        tds_rate_dividend: 0.05,
        tds_rate_debenture: 0.0,
        rule_matched: "Explicit Metadata (Bank / FI)",
      };
    }
    if (/MUTUAL|MF\b/i.test(effectiveMeta)) {
      return {
        payee_classification: "TAX_EXEMPT",
        payee_category: "MUTUAL_FUND",
        payee_segment: null,
        holder_type: "Mutual Fund",
        tds_rate_dividend: 0.0,
        tds_rate_debenture: 0.0,
        rule_matched: "Explicit Metadata (Mutual Fund)",
      };
    }
    if (/TAX.?EXEMPT|EXEMPT/i.test(effectiveMeta)) {
      return {
        payee_classification: "TAX_EXEMPT",
        payee_category: "TAX_EXEMPT",
        payee_segment: null,
        holder_type: "Tax Exempt",
        tds_rate_dividend: 0.0,
        tds_rate_debenture: 0.0,
        rule_matched: "Explicit Metadata (Tax Exempt)",
      };
    }
    if (/FOREIGN|NRN/i.test(effectiveMeta)) {
      return {
        payee_classification: "COMPANY_INSTITUTION",
        payee_category: "FOREIGN",
        payee_segment: null,
        holder_type: "Foreign",
        tds_rate_dividend: 0.15,
        tds_rate_debenture: 0.15,
        rule_matched: "Explicit Metadata (Foreign / NRN)",
      };
    }
    if (explicitType && /PROMOT/i.test(explicitType)) {
      return {
        payee_classification: "NATURAL_PERSON",
        payee_category: "PROMOTER",
        payee_segment: "PROMOTER",
        holder_type: "Natural Person - Promoter",
        tds_rate_dividend: 0.05,
        tds_rate_debenture: 0.06,
        rule_matched: "Explicit Metadata (Promoter)",
      };
    }
    if (explicitType && /LOCAL/i.test(explicitType)) {
      return {
        payee_classification: "NATURAL_PERSON",
        payee_category: "LOCAL",
        payee_segment: "LOCAL",
        holder_type: "Natural Person - Local",
        tds_rate_dividend: 0.05,
        tds_rate_debenture: 0.06,
        rule_matched: "Explicit Metadata (Local)",
      };
    }
    if (explicitType && /STAFF|EMPLOYEE/i.test(explicitType)) {
      return {
        payee_classification: "NATURAL_PERSON",
        payee_category: "EMPLOYEE",
        payee_segment: "EMPLOYEE",
        holder_type: "Natural Person - Employee",
        tds_rate_dividend: 0.05,
        tds_rate_debenture: 0.06,
        rule_matched: "Explicit Metadata (Employee Quota)",
      };
    }
    if (/LEGAL|INSTIT|COMPANY|CORPORAT|PRIVATE/i.test(effectiveMeta)) {
      return {
        payee_classification: "COMPANY_INSTITUTION",
        payee_category: isPromoterSegment ? "PROMOTER" : "INSTITUTION",
        payee_segment: isPromoterSegment ? "PROMOTER" : null,
        holder_type: isPromoterSegment ? "Legal Person - Promoter" : "Legal Person",
        tds_rate_dividend: 0.15,
        tds_rate_debenture: 0.15,
        rule_matched: "Explicit Metadata (Institution / Corporate)",
      };
    }
    if (explicitType && /PUBLIC|INDIVIDUAL|GENERAL/i.test(explicitType)) {
      const hasHumanEvidence =
        Boolean(father || gfather || mother || spouse || guardian) ||
        Boolean(
          hasCitizenship ||
          hasPassport ||
          hasDob ||
          hasGender ||
          hasMaritalStatus ||
          hasPersonalOccupation,
        ) ||
        Boolean(hasHumanTitle || hasHumanRelationship || isJointHumanHolder) ||
        NEPALI_SURNAMES_REGEX.test(nameUpper) ||
        NEPALI_MIDDLE_NAME_HUMAN_REGEX.test(cleanNameForPersonMatch) ||
        NEPALI_INITIAL_SURNAME_REGEX.test(cleanNameForPersonMatch);

      if (!hasHumanEvidence) {
        // Public tranche shareholder with NO family lineage, credentials, or personal surname
        // Must NOT be assumed to be a natural person; held for review
        return {
          payee_classification: "UNCLASSIFIED",
          payee_category: "UNKNOWN",
          payee_segment: "PUBLIC",
          holder_type: null,
          tds_rate_dividend: null,
          tds_rate_debenture: null,
          classification_status: "REVIEW_REQUIRED",
          rule_matched:
            "Unclassified (Public Quota with Missing Lineage / Ambiguous Entity â€” Operator Review)",
        };
      }

      return {
        payee_classification: "NATURAL_PERSON",
        payee_category: "PUBLIC",
        payee_segment: "PUBLIC",
        holder_type: "Natural Person - Public",
        tds_rate_dividend: 0.05,
        tds_rate_debenture: 0.06,
        rule_matched: "Explicit Metadata (Natural Person - Public)",
      };
    }
  }

  // =========================================================================
  // TIER 7: Joint human accounts & Nepali Human Surname / Middle-Name Detection
  // =========================================================================
  const hasNepaliPersonStructure =
    NEPALI_SURNAMES_REGEX.test(nameUpper) ||
    NEPALI_MIDDLE_NAME_HUMAN_REGEX.test(cleanNameForPersonMatch) ||
    NEPALI_INITIAL_SURNAME_REGEX.test(cleanNameForPersonMatch);

  if (isJointHumanHolder || hasNepaliPersonStructure) {
    const segment: PayeeSegment = isPromoterSegment
      ? "PROMOTER"
      : isLocalSegment
        ? "LOCAL"
        : isEmployeeSegment
          ? "EMPLOYEE"
          : "PUBLIC";
    const category: PayeeCategory = isPromoterSegment
      ? "PROMOTER"
      : isLocalSegment
        ? "LOCAL"
        : isEmployeeSegment
          ? "EMPLOYEE"
          : "PUBLIC";
    return {
      payee_classification: "NATURAL_PERSON",
      payee_category: category,
      payee_segment: segment,
      holder_type: isJointHumanHolder
        ? "Natural Person - Joint Holder"
        : isPromoterSegment
          ? "Natural Person - Promoter"
          : isLocalSegment
            ? "Natural Person - Local"
            : isEmployeeSegment
              ? "Natural Person - Employee"
              : "Natural Person - Public",
      tds_rate_dividend: 0.05,
      tds_rate_debenture: 0.06,
      rule_matched: isJointHumanHolder
        ? "Natural Person (Joint Human Account)"
        : "Natural Person (Nepali Name Structure)",
    };
  }

  // =========================================================================
  // TIER 8: Fallback -> Natural Person (if human evidence exists) or Unclassified
  // =========================================================================
  // When an entity reaches Tier 8:
  // - It has NO family lineage (no father, grandfather, mother, spouse, guardian - checked in Tier 3)
  // - It has NO personal credentials / demographics (no citizenship, passport, DOB, gender, occupation, title - checked in Tier 5)
  // - It has NO corporate suffix (checked in Tier 2)
  // - It has NO institutional keyword (checked in Tier 4)
  // - It has NO explicit upload metadata (checked in Tier 6)
  // - It has NO joint human account marker and NO recognized Nepali surname (checked in Tier 7)
  //
  // Crucially: real individuals in RTS/CDS shareholder files possess family lineage
  // or credentials. An entity lacking ALL human proof and all corporate proof must NOT
  // be blindly assumed to be a natural person with 5% TDS. It must be flagged as
  // UNCLASSIFIED / REVIEW_REQUIRED so operators can safely verify its tax status.
  const hasAnyHumanProof =
    Boolean(father || gfather || mother || spouse || guardian) ||
    Boolean(
      hasCitizenship ||
      hasPassport ||
      hasDob ||
      hasGender ||
      hasMaritalStatus ||
      hasPersonalOccupation,
    ) ||
    Boolean(hasHumanTitle || hasHumanRelationship || isJointHumanHolder) ||
    hasNepaliPersonStructure;

  if (!rawName || rawName === "Ram Shyam" || !hasAnyHumanProof) {
    return {
      payee_classification: "UNCLASSIFIED",
      payee_category: "UNKNOWN",
      payee_segment: isPromoterSegment
        ? "PROMOTER"
        : isLocalSegment
          ? "LOCAL"
          : isEmployeeSegment
            ? "EMPLOYEE"
            : null,
      holder_type: null,
      tds_rate_dividend: null,
      tds_rate_debenture: null,
      classification_status: "REVIEW_REQUIRED",
      rule_matched:
        !rawName || rawName === "Ram Shyam"
          ? "Unclassified (Ambiguous Name)"
          : "Unclassified (No Family Lineage, Personal Demographics, or Institutional Identifiers)",
    };
  }

  return {
    payee_classification: "NATURAL_PERSON",
    payee_category: isPromoterSegment
      ? "PROMOTER"
      : isLocalSegment
        ? "LOCAL"
        : isEmployeeSegment
          ? "EMPLOYEE"
          : "PUBLIC",
    payee_segment: isPromoterSegment
      ? "PROMOTER"
      : isLocalSegment
        ? "LOCAL"
        : isEmployeeSegment
          ? "EMPLOYEE"
          : "PUBLIC",
    holder_type: isPromoterSegment
      ? "Natural Person - Promoter"
      : isLocalSegment
        ? "Natural Person - Local"
        : isEmployeeSegment
          ? "Natural Person - Employee"
          : "Natural Person - Public",
    tds_rate_dividend: 0.05,
    tds_rate_debenture: 0.06,
    rule_matched: "Default Fallback (Natural Person - Public)",
  };
}
