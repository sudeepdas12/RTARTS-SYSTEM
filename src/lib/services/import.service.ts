import { supabase, throwIfError } from "./database";
import { CompanyService } from "./company.service";
import { mapToHolderType } from "./investor-category";
import {
  calculatePayableTotals,
  detectPayeeCategory,
  getPayeeTaxRate,
  normalizePayeeCategory,
} from "./payable-summary";
import {
  getTaxRateFromRules,
  investorCategoryToClassification,
  loadTaxRules,
  type TaxRule,
} from "./tax-rules.service";
import { normalizeNID } from "@/lib/validation-engine";

const EDGE_CHUNK_TIMEOUT_MS = 60000;

// Skip dead local Edge Runtime by default (avoids 8s HTTP 500 stalls when supabase_edge_runtime is stopped).
// Set VITE_ENABLE_LOCAL_EDGE_FUNCTIONS=true to opt into local edge function execution.
let _edgeImportUnavailable = false;
function isEdgeImportEnabled(): boolean {
  if (_edgeImportUnavailable) return false;
  try {
    const env = (import.meta as any)?.env || {};
    const url = String(env.VITE_SUPABASE_URL || "");
    const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(url);
    if (isLocal && env.VITE_ENABLE_LOCAL_EDGE_FUNCTIONS !== "true") {
      return false;
    }
  } catch {
    // ignore env lookup errors in non-Vite runtimes
  }
  return true;
}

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

function getMissingColumnName(error: any): string | null {
  const message = error?.message || "";
  const match =
    message.match(/Could not find the '([^']+)' column/i) ||
    message.match(/column '([^']+)' of '([^']+)'/i);
  return match?.[1] ?? null;
}

/**
 * Look up real client IDs for a set of BOIDs.
 *
 * PostgREST renders `.in()` as a URL query string; a chunk of ~1000 BOIDs
 * (≈16 KB of URL) exceeds the server URL-length limit and returns "URI too
 * long" — silently yielding NO rows. That would leave the temporary UUIDs in
 * `resolvedClientIds`, and every payable insert would then fail its
 * `client_id` foreign key (the exact "Payable import completed without
 * inserting any rows." failure seen on large files). Batched lookups keep
 * each request small so even 1000-row chunks resolve reliably.
 */
const CLIENT_LOOKUP_BATCH = 300;

export interface ClientRecordMeta {
  id: string;
  boid?: string | null;
  client_code?: string | null;
  holder_type?: string | null;
  payee_classification?: string | null;
  payee_segment?: string | null;
  classification_status?: string | null;
  nid_number?: string | null;
  pan_no?: string | null;
  citizenship_no?: string | null;
}

async function fetchClientInfoByBoids(
  boids: string[],
  companyId?: string,
): Promise<Map<string, ClientRecordMeta>> {
  const map = new Map<string, ClientRecordMeta>();
  for (let i = 0; i < boids.length; i += CLIENT_LOOKUP_BATCH) {
    const part = boids.slice(i, i + CLIENT_LOOKUP_BATCH);
    const { data } = await (supabase as any)
      .from("clients")
      .select(
        "id, boid, company_id, client_code, holder_type, payee_classification, payee_segment, classification_status, nid_number, pan_no, citizenship_no",
      )
      .in("boid", part);
    for (const c of data || []) {
      if (c?.boid) {
        const boidKey = String(c.boid);
        if (!map.has(boidKey) || (companyId && c.company_id === companyId)) {
          map.set(boidKey, c);
        }
      }
    }
  }
  return map;
}

async function fetchClientIdsByBoids(
  boids: string[],
  companyId?: string,
): Promise<Map<string, string>> {
  const infoMap = await fetchClientInfoByBoids(boids, companyId);
  const idMap = new Map<string, string>();
  for (const [boid, info] of infoMap) {
    idMap.set(boid, info.id);
  }
  return idMap;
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

const PAYABLE_TABLES = ["dividend_payables", "interest_payables", "mutual_fund_payables"] as const;

async function hasActiveRowsForUpload(
  uploadId: string,
  targetTable?: string | null,
): Promise<boolean> {
  const tables =
    targetTable && PAYABLE_TABLES.includes(targetTable as any) ? [targetTable] : PAYABLE_TABLES;

  for (const table of tables) {
    const { count, error } = await (supabase as any)
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("upload_id", uploadId);

    if (error) {
      console.error(`Duplicate-check row probe failed for ${table}:`, error.message);
      throw error;
    }

    if ((count || 0) > 0) {
      return true;
    }
  }

  return false;
}

/**
 * Smart Row-Level Investor Category Detection.
 * Reads the investor type from row data (TYPE/CATEGORY column) or falls back to the sheet name.
 *
 * How Legal Persons (companies) are identified:
 *  1. TYPE/CATEGORY/INVESTOR_TYPE column in Excel contains "INSTITUTION", "INSTIT*"
 *  2. Sheet name contains "INSTITUTION"
 *  3. Row has NO father_name/grandfather_name AND has NO citizenship number
 *     (companies don't have father names or citizenship — only individuals do)
 *
 * Note: PAN numbers are NOT used for classification because both individuals
 * and companies in Nepal have identical 9-digit numeric PANs issued by IRD.
 *
 * Returns a normalized category string.
 */
function detectInvestorCategory(row: any, sheetType?: string): string {
  return detectPayeeCategory(row, sheetType);
}

/**
 * Map investor category to the correct TDS rate.
 * Used when the row doesn't already have pre-calculated tax values.
 *
 * Debenture TDS rules:
 *   Natural Person (Public, Promoter, Local, etc.): 6%
 *   Legal Person / Company (Institution, Foreign):  15%
 *   Tax Exempt / Mutual Fund:                        0%
 *
 * Dividend TDS rules:
 *   Natural Person (Public, Promoter, Local, etc.): 5%
 *   Legal Person / Company (Institution, Foreign):  15%
 *   Mutual Fund / Tax Exempt:                        0%
 */
function getCategoryTdsRate(
  category: string,
  isDebenture: boolean,
  isMutualFund = false,
  rules?: TaxRule[],
): number {
  // Authoritative: centralized payable_tax_rules. Fall back to the hardcoded
  // map only when rules can't be loaded or the category is unknown.
  if (rules && rules.length) {
    const payableCategory = isMutualFund ? "MUTUAL_FUND" : isDebenture ? "INTEREST" : "DIVIDEND";
    const classification = investorCategoryToClassification(category);
    if (classification) {
      const rate = getTaxRateFromRules(rules, payableCategory, classification);
      if (rate != null) return rate;
    }
  }
  return getPayeeTaxRate(category, isDebenture, undefined, isMutualFund);
}

function payableClassification(category: string): string {
  const upper = String(category || "")
    .trim()
    .toUpperCase();
  if (upper === "FOREIGN" || upper === "FOREIGN_INVESTOR") return "FOREIGN_INVESTOR";
  if (upper === "BANK_FI" || upper === "BANK" || upper === "BFI") return "BANK_FI";
  if (upper === "INSTITUTION" || upper === "FOREIGN" || upper === "COMPANY_INSTITUTION")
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

function payableSegment(category: string): string | null {
  const upper = String(category || "")
    .trim()
    .toUpperCase();
  if (upper === "PROMOTER") return "PROMOTER";
  if (upper === "LOCAL") return "LOCAL";
  if (upper === "EMPLOYEE" || upper === "STAFF") return "EMPLOYEE";
  if (upper === "PUBLIC") return "PUBLIC";
  return null;
}

/**
 * Map a detected investor category to the granular holder_type enum value
 * persisted in the database. Implemented in ./investor-category so it is
 * shared with the report layer and covered by unit tests.
 *
 * Previously this collapsed Mutual Funds, Foreign investors and Legal Persons
 * into "Institution", which is why the demographics report could not tell them
 * apart. It now emits the granular values instead.
 */

async function insertRowsWithSchemaFallback(targetTable: string, rows: any[]) {
  if (!rows || rows.length === 0) return 0;

  const ALLOWED_STRIPPABLE_OPTIONAL_COLUMNS = new Set([
    "remarks",
    "bank_code",
    "account_type",
    "due_date",
    "instrument_ref",
    "pledge",
    "lot_name",
    "approve_date",
    "payee_segment",
    "classification_status",
    "classification_source",
  ]);

  // Fast path: attempt batch insert with batch-level column stripping
  const currentRows = rows.map((r) => ({ ...r }));
  let batchAttempts = 0;
  const strippedBatchCols = new Set<string>();

  while (batchAttempts < 5) {
    const { error: batchError } = await (supabase.from(targetTable as any) as any).insert(
      currentRows as any,
    );
    if (!batchError) {
      return currentRows.length;
    }

    const missingCol = getMissingColumnName(batchError);
    if (
      missingCol &&
      ALLOWED_STRIPPABLE_OPTIONAL_COLUMNS.has(missingCol) &&
      !strippedBatchCols.has(missingCol)
    ) {
      console.warn(`Stripping missing column '${missingCol}' from batch and retrying insert...`);
      strippedBatchCols.add(missingCol);
      for (const r of currentRows) {
        delete r[missingCol];
      }
      batchAttempts++;
      continue;
    }

    console.warn(
      `Batch ${targetTable} insert failed (${batchError.message}); retrying row by row with safety bounds.`,
    );
    break;
  }

  let insertedCount = 0;

  // Row-by-row fallback with bounded attempts (max 3 per row)
  for (const row of currentRows) {
    const currentRow = { ...row };
    let attempts = 0;
    const strippedColumns = new Set<string>();

    while (attempts < 3) {
      const { error } = await (supabase.from(targetTable as any) as any).insert(currentRow as any);
      if (!error) {
        insertedCount += 1;
        break;
      }

      const missingColumn = getMissingColumnName(error);
      if (
        !missingColumn ||
        currentRow[missingColumn] === undefined ||
        strippedColumns.has(missingColumn) ||
        !ALLOWED_STRIPPABLE_OPTIONAL_COLUMNS.has(missingColumn)
      ) {
        console.error(
          `Failed to insert payable row (refusing to silently strip required or non-whitelisted column '${missingColumn}'):`,
          error.message,
        );
        break;
      }

      strippedColumns.add(missingColumn);
      delete currentRow[missingColumn];
      attempts += 1;
    }
  }

  return insertedCount;
}

export const ImportService = {
  /**
   * Invokes an Edge Function or authoritative server calculation to perform a dry run.
   */
  async dryRunImport(
    chunkData: any[],
    targetTable: string,
    options?: any,
  ): Promise<{
    success: boolean;
    totalRows: number;
    validRows: number;
    computedGross: number;
    computedTax: number;
    computedNet: number;
    errors: any[];
  }> {
    if (isEdgeImportEnabled()) {
      try {
        const edgeCall = supabase.functions.invoke("process-import-chunk", {
          body: {
            dryRun: true,
            uploadId: "dry-run-" + crypto.randomUUID(),
            chunkData: chunkData.slice(0, 1000),
            targetTable,
            ...options,
          },
        });
        const dryRunTimeout = new Promise<{ data: null; error: Error }>((resolve) =>
          setTimeout(() => resolve({ data: null, error: new Error("dryRun timeout") }), 3000),
        );
        const { data, error } = await Promise.race([edgeCall, dryRunTimeout]);

        if (!error && data?.success && data?.metrics) {
          return {
            success: true,
            totalRows: data.metrics.totalRows || chunkData.length,
            validRows: data.metrics.validRows || 0,
            computedGross: Number(data.metrics.computedGross || 0),
            computedTax: Number(data.metrics.computedTax || 0),
            computedNet: Number(data.metrics.computedNet || 0),
            errors: data.errors || [],
          };
        }
        if (error) {
          _edgeImportUnavailable = true;
        }
      } catch (e) {
        _edgeImportUnavailable = true;
        console.debug("Server dry-run invoke failed, using authoritative engine fallback:", e);
      }
    }

    let computedGross = 0;
    let computedTax = 0;
    let computedNet = 0;
    let validCount = 0;
    const isDebenture = targetTable === "interest_payables";
    const isMutualFund = targetTable === "mutual_fund_payables";
    const rateNumber = Number(options?.dividendRate) || 0;

    for (const r of chunkData) {
      if (!r || Object.keys(r).length === 0) continue;
      validCount++;
      const category = detectPayeeCategory(r, options?.sheetType);
      const taxRate = getPayeeTaxRate(category, isDebenture, null, isMutualFund);
      const shares = parseCleanNumber(r.shares ?? r.kitta ?? r.shares_held ?? 0);
      let g = parseCleanNumber(
        r.gross ?? r.gross_amount ?? r.cash_dividend ?? r.gross_dividend ?? r.gross_interest ?? 0,
      );
      if (!options?.isPreCalculated && rateNumber > 0 && shares > 0) {
        const faceValue = isDebenture ? 1000 : isMutualFund ? 10 : 100;
        g = shares * (rateNumber / 100) * faceValue;
      }
      const t = Math.round(g * taxRate * 100) / 100;
      const n = Math.round((g - t) * 100) / 100;
      computedGross += g;
      computedTax += t;
      computedNet += n;
    }

    return {
      success: true,
      totalRows: chunkData.length,
      validRows: validCount,
      computedGross: Math.round(computedGross * 100) / 100,
      computedTax: Math.round(computedTax * 100) / 100,
      computedNet: Math.round(computedNet * 100) / 100,
      errors: [],
    };
  },

  /**
   * Invokes an Edge Function to process a chunk of Excel data in the background.
   * If the function is not deployed or fails, it falls back to direct client-side processing.
   */
  async processChunk(
    uploadId: string,
    chunkData: any[],
    targetTable: string,
    options?: {
      fiscalYear?: string;
      declarationId?: string;
      dividendRate?: number;
      bonusRate?: number;
      tdsRate?: number; // Per-sheet TDS rate (0, 0.05, 0.06, 0.15, etc.) — used as fallback when no row-level category
      dividendType?: "Cash" | "Stock" | "Bonus" | "Right" | "Combined";
      companyId?: string; // Direct company UUID — bypasses name-based lookup
      companyName?: string;
      companyIsin?: string;
      fileHash?: string;
      sheetType?: string; // Sheet type/name for fallback category detection (e.g. 'D-PUBLIC', 'INSTITUTION')
      fileName?: string;
      fileSize?: number;
      fileType?: string;
      sheetName?: string;
      totalRows?: number;
      userId?: string;
      isPreCalculated?: boolean;
      isRawInputFile?: boolean;
      daysCount?: number;
      dayCountConvention?: string;
      faceValue?: number;
    },
    sharedContext?: {
      companyId?: string;
      clientIdCache?: Map<string, string>;
      clientInfoCache?: Map<string, ClientRecordMeta>;
    },
  ) {
    // Filter out footer/total/summary rows that carry no BOID but contain
    // "TOTAL" / "SUMMARY" markers (e.g. the trailing "NAME = TOTAL" row in
    // many CDS/Excel export files). These are not investor rows and should
    // be skipped rather than counted as import errors.
    chunkData = chunkData.filter((row) => {
      if (!row || typeof row !== "object") return false;
      let boid = String(
        row.boid ||
          row.BOID ||
          row["BENEFICIARY ID"] ||
          row["CLIENT ID"] ||
          row["DP ID"] ||
          row["DPID"] ||
          row["BO ID"] ||
          row["DMAT"] ||
          row["DEMAT"] ||
          row["DEMAT NO"] ||
          row["DMAT NO"] ||
          row["FOLIO"] ||
          row["FOLIO NO"] ||
          row["SH NO"] ||
          row["HOLDER NO"] ||
          row.client_code ||
          row.ClientCode ||
          row.folio ||
          "",
      ).trim();

      if (boid && /^\d+$/.test(boid) && boid.length < 16) {
        boid = boid.padStart(16, "0");
        // normalize in row
        row.boid = boid;
      }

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

    if (options?.fileHash && !(sharedContext as any)?.duplicateChecked) {
      if (sharedContext) (sharedContext as any).duplicateChecked = true;
      try {
        const duplicate = await this.checkDuplicateFile(options.fileHash, uploadId);
        if (duplicate) {
          return { success: true, skipped: chunkData.length, duplicate: true };
        }
      } catch (err: any) {
        console.warn("Duplicate-file check skipped for chunk:", err?.message || err);
      }
    }

    if (!(sharedContext as any)?.edgeUnavailable && isEdgeImportEnabled()) {
      try {
        const edgeCall = supabase.functions.invoke("process-import-chunk", {
          body: {
            uploadId,
            chunkData,
            targetTable,
            companyId: options?.companyId,
            companyName: options?.companyName,
            companyIsin: options?.companyIsin,
            fiscalYear: options?.fiscalYear,
            dividendRate: options?.dividendRate,
            bonusRate: options?.bonusRate,
            tdsRate: options?.tdsRate,
            dividendType: options?.dividendType,
            sheetType: options?.sheetType,
            fileName: options?.fileName,
            fileSize: options?.fileSize,
            fileType: options?.fileType,
            sheetName: options?.sheetName,
            totalRows: options?.totalRows,
            userId: options?.userId,
            daysCount: options?.daysCount,
            dayCountConvention: options?.dayCountConvention,
            isPreCalculated: options?.isPreCalculated,
            faceValue: options?.faceValue,
          },
        });

        const timeout = new Promise<never>((_, reject) => {
          setTimeout(() => {
            reject(new Error(`Edge chunk timeout after ${EDGE_CHUNK_TIMEOUT_MS}ms`));
          }, EDGE_CHUNK_TIMEOUT_MS);
        });

        const { data, error } = (await Promise.race([edgeCall, timeout])) as {
          data: any;
          error: any;
        };
        const edgeRowsProcessed = Number(
          data?.rowsProcessed ?? data?.inserted ?? data?.clientsCreated ?? 0,
        );
        if (
          !error &&
          data &&
          data.success !== false &&
          (chunkData.length === 0 ||
            edgeRowsProcessed > 0 ||
            data.duplicate ||
            data.skipped === chunkData.length)
        ) {
          return data;
        }
        const errMsg = error?.message || data?.error || "unknown error";
        if (
          /500|502|503|504|non-2xx|FunctionsHttpError|FunctionsFetchError|Failed to send a request|timeout|unreachable/i.test(
            String(errMsg),
          )
        ) {
          _edgeImportUnavailable = true;
          if (sharedContext) (sharedContext as any).edgeUnavailable = true;
        }
        console.warn(
          "Edge function returned no usable result, falling back to batched client-side processing:",
          errMsg,
        );
      } catch (err: any) {
        if (
          sharedContext &&
          /503|502|504|FunctionsFetchError|Failed to send a request|timeout|unreachable/i.test(
            String(err?.message || err),
          )
        ) {
          (sharedContext as any).edgeUnavailable = true;
        }
        console.warn("Edge function invocation failed:", err?.message);
      }
    }

    // --- BATCHED CLIENT-SIDE FALLBACK ---
    // Resolve company once per upload session and reuse it for subsequent chunks.
    let companyId = sharedContext?.companyId || options?.companyId || "";
    const detectedIsin =
      options?.companyIsin ||
      (chunkData[0]?.isin ||
      chunkData[0]?.["ISIN NO."] ||
      chunkData[0]?.["ISIN NO"] ||
      chunkData[0]?.["ISIN"]
        ? String(
            chunkData[0]?.isin ||
              chunkData[0]?.["ISIN NO."] ||
              chunkData[0]?.["ISIN NO"] ||
              chunkData[0]?.["ISIN"],
          ).trim()
        : undefined);

    if (!companyId) {
      const cleanName = (options?.companyName || "Unknown Company").trim();

      // 1. If ISIN detected, try lookup by exact ISIN
      if (detectedIsin) {
        try {
          const { data: isinComp } = await (supabase as any)
            .from("companies")
            .select("id")
            .eq("isin", detectedIsin)
            .limit(1);
          if (isinComp && isinComp.length > 0) {
            companyId = isinComp[0].id;
          }
        } catch (isinErr) {
          console.warn("ISIN company lookup failed:", isinErr);
        }
      }

      // 2. Lookup by exact company_name or smart token/substring matching
      if (!companyId) {
        try {
          const { data: nameComp } = await (supabase as any)
            .from("companies")
            .select("id, company_name, company_code")
            .limit(200);

          if (nameComp && nameComp.length > 0) {
            // Exact match
            const exact = nameComp.find(
              (c: any) => c.company_name?.toLowerCase().trim() === cleanName.toLowerCase().trim(),
            );
            if (exact) {
              companyId = exact.id;
            } else {
              // Smart substring / token overlap match
              const targetTokens = cleanName
                .toLowerCase()
                .replace(/[^\w\s.%]/g, " ")
                .split(/\s+/)
                .filter((t) => t.length > 1 && !/^\d{4}$/.test(t));

              let bestMatch: any = null;
              let maxOverlap = 0;

              for (const c of nameComp) {
                const cName = (c.company_name || "").toLowerCase().trim();
                if (
                  cName.includes(cleanName.toLowerCase()) ||
                  cleanName.toLowerCase().includes(cName)
                ) {
                  bestMatch = c;
                  break;
                }

                const cTokens = cName
                  .replace(/[^\w\s.%]/g, " ")
                  .split(/\s+/)
                  .filter((t: string) => t.length > 1);

                const overlap = targetTokens.filter((t) =>
                  cTokens.some((ct: string) => ct === t || ct.includes(t) || t.includes(ct)),
                ).length;

                if (overlap > maxOverlap && overlap >= 2) {
                  maxOverlap = overlap;
                  bestMatch = c;
                }
              }

              // Also check company_code (e.g. RBBLD8.5)
              if (!bestMatch) {
                bestMatch = nameComp.find((c: any) => {
                  const code = (c.company_code || "").toLowerCase().trim();
                  return (
                    code &&
                    (cleanName.toLowerCase().includes(code) ||
                      code.includes(cleanName.toLowerCase()))
                  );
                });
              }

              if (bestMatch) {
                companyId = bestMatch.id;
              }
            }
          }
        } catch (nameErr) {
          console.warn("Company lookup failed:", nameErr);
        }
      }

      // 3. Auto-provision company if none found rather than failing the import
      if (!companyId) {
        try {
          const autoComp = await CompanyService.autoRegisterCompany({
            name: cleanName,
            fileType: options?.fileType || targetTable,
            isin: detectedIsin,
            rate: options?.dividendRate,
            fiscalYear: options?.fiscalYear,
            userId: options?.userId,
          });
          companyId = autoComp.id;
        } catch (autoErr: any) {
          throw new Error(
            `Target company "${cleanName}" could not be auto-registered: ${autoErr?.message || autoErr}`,
            { cause: autoErr },
          );
        }
      }

      if (sharedContext) {
        sharedContext.companyId = companyId;
      }
    }

    // If company exists, enrich missing rates/metadata
    if (companyId) {
      try {
        await CompanyService.enrichCompany(companyId, {
          isin: detectedIsin,
          rate: options?.dividendRate ? Number(options.dividendRate) : undefined,
          fiscalYear: options?.fiscalYear,
          fileType: targetTable,
        });
      } catch (err: any) {
        console.warn("Could not enrich company metadata:", err?.message);
      }
    }

    // Collect unique BOIDs and their row data
    const boidMap = new Map<string, any>();
    let rowErrors: Record<string, any>[] = [];
    for (const row of chunkData) {
      let boid = String(
        row.boid ||
          row.BOID ||
          row["BENEFICIARY ID"] ||
          row["CLIENT ID"] ||
          row["DP ID"] ||
          row["DPID"] ||
          row["BO ID"] ||
          row.client_code ||
          row.ClientCode ||
          "",
      ).trim();

      if (boid && /^\d+$/.test(boid) && boid.length < 16) {
        boid = boid.padStart(16, "0");
      }

      // Accept BOID lengths 6–20 (CDS IDs can be 8 or 16 digits; older records may be shorter)
      if (boid && boid.length >= 6 && boid.length <= 20) {
        if (!boidMap.has(boid)) {
          boidMap.set(boid, row);
        }
      } else {
        rowErrors.push({
          row_number: chunkData.indexOf(row) + 1,
          field_name: "boid",
          error_type: "missing_boid",
          error_message: boid
            ? `BOID "${boid}" has invalid length (${boid.length}). Expected 6–20 digits.`
            : "BOID is empty or missing.",
          raw_data: row,
        });
      }
    }
    const uniqueBoids = Array.from(boidMap.keys());

    if (uniqueBoids.length === 0)
      return { success: true, skipped: chunkData.length, errors: rowErrors };

    const missingBoids = uniqueBoids.filter((boid) => !sharedContext?.clientIdCache?.has(boid));
    const existingClientMap =
      missingBoids.length > 0
        ? await fetchClientInfoByBoids(missingBoids, companyId)
        : new Map<string, ClientRecordMeta>();

    if (sharedContext && !sharedContext.clientInfoCache) {
      sharedContext.clientInfoCache = new Map<string, ClientRecordMeta>();
    }

    for (const [boid, clientMeta] of existingClientMap) {
      sharedContext?.clientIdCache?.set(boid, clientMeta.id);
      sharedContext?.clientInfoCache?.set(boid, clientMeta);
    }

    // Prepare new client records
    const newClientRecords: any[] = [];
    const resolvedClientIds = new Map<string, string>();

    function extractRowField(row: any, keys: string[]): string {
      if (!row || typeof row !== "object") return "";
      for (const k of keys) {
        if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== "") {
          return String(row[k]).trim();
        }
      }
      // Case-insensitive / normalized lookup
      const rowKeys = Object.keys(row);
      for (const targetKey of keys) {
        const cleanTarget = targetKey.toUpperCase().replace(/[_\s\-./]/g, "");
        for (const rk of rowKeys) {
          const cleanRk = rk.toUpperCase().replace(/[_\s\-./]/g, "");
          if (
            cleanRk === cleanTarget &&
            row[rk] !== undefined &&
            row[rk] !== null &&
            String(row[rk]).trim() !== ""
          ) {
            return String(row[rk]).trim();
          }
        }
      }
      return "";
    }

    for (const boid of uniqueBoids) {
      const row = boidMap.get(boid);
      const nidNumber = extractRowField(row, [
        "nid_number",
        "nid",
        "NID",
        "NID_NO",
        "NID NO",
        "NID NO.",
        "NID_NUMBER",
        "NATIONAL ID",
        "NATIONAL_ID",
        "NATIONAL ID NO",
        "NATIONAL ID NUMBER",
        "RASTRIYA PARICHAYAPATRA",
        "RASTRIYA_PARICHAYAPATRA",
      ]);

      const panNo = extractRowField(row, [
        "pan_no",
        "pan",
        "PAN",
        "PAN NO",
        "PAN NO.",
        "PAN_NO",
        "PERMANENT ACCOUNT NUMBER",
        "PERMANENT_ACCOUNT_NUMBER",
      ]);

      const citizenshipNo = extractRowField(row, [
        "citizenship_no",
        "citizenship",
        "CITIZENSHIP",
        "CITIZENSHIP NO",
        "CITIZENSHIP NO.",
        "CITIZENSHIP_NO",
        "CITIZENSHIP NUMBER",
        "NAGARIKTA NO",
        "NAGARIKTA_NO",
        "NAGARIKTA",
      ]);

      const panOrCitizenship =
        panNo ||
        citizenshipNo ||
        extractRowField(row, ["pan_or_citizenship", "REGISTRATION NO", "COMPANY REG NO"]);

      const rowKitta = parseCleanNumber(
        row.shares_held ||
          row.kitta ||
          row.KITTA ||
          row["TOTA KITTA"] ||
          row.alloted_quantity ||
          row.ALLOTED_QUANTITY ||
          row["UNITS HELD"] ||
          row["UNIT HELD"] ||
          row["UNITS"] ||
          row["NO OF UNITS"] ||
          row["DEBENTURE UNITS"] ||
          row["FACE VALUE UNITS"] ||
          0,
      );

      const fullName =
        extractRowField(row, [
          "full_name",
          "name",
          "NAME",
          "SHAREHOLDER NAME",
          "HOLDER NAME",
          "UNIT HOLDER NAME",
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
        "DATE_OF_BIRTH_BS",
        "DATE_OF_BIRTH_AD",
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
        "GRAND FATHER'S NAME",
      ]);

      const rawGender = extractRowField(row, [
        "gender",
        "GENDER",
        "SEX",
        "M/F",
        "GENDER (M/F)",
        "GENDER(M/F)",
      ]);
      let gender: string | null = null;
      if (rawGender) {
        const upperGen = rawGender.toUpperCase().trim();
        if (
          upperGen === "M" ||
          upperGen === "MALE" ||
          upperGen === "M." ||
          upperGen.startsWith("M /") ||
          upperGen === "PURUSH"
        ) {
          gender = "Male";
        } else if (
          upperGen === "F" ||
          upperGen === "FEMALE" ||
          upperGen === "F." ||
          upperGen.startsWith("F /") ||
          upperGen === "MAHILA"
        ) {
          gender = "Female";
        } else if (
          upperGen === "O" ||
          upperGen === "OTHER" ||
          upperGen === "OTHERS" ||
          upperGen === "T" ||
          upperGen === "THIRD" ||
          upperGen === "ENTITY"
        ) {
          gender = "Other";
        } else {
          gender = rawGender.trim();
        }
      }

      const occupation = extractRowField(row, [
        "occupation",
        "OCCUPATION",
        "PROFESSION",
        "OCCUPATION / PROFESSION",
        "OCCUPATION/PROFESSION",
        "DESIGNATION",
      ]);

      const address = extractRowField(row, [
        "address",
        "ADDRESS",
        "FULL ADDRESS",
        "PERMANENT ADDRESS",
        "LOCATION",
      ]);

      const province = extractRowField(row, ["province", "PROVINCE", "STATE", "PROVINCE NO"]);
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
        "CONTACT NO",
        "MOBILE NUMBER",
        "PHONE NUMBER",
      ]);

      const email = extractRowField(row, [
        "email",
        "EMAIL",
        "EMAIL ADDRESS",
        "E-MAIL",
        "E-MAIL ADDRESS",
        "EMAIL ID",
      ]);

      const clientId = extractRowField(row, [
        "client_id",
        "clientId",
        "CLIENT ID",
        "CLIENT NO",
        "MEMBER ID",
      ]);

      const bankName = extractRowField(row, [
        "bank_name",
        "bank",
        "BANK NAME",
        "BANK",
        "NAME OF BANK",
        "BANK/FINANCIAL INSTITUTION",
        "BANK / FINANCIAL INSTITUTION",
        "BANK DETAILS",
        "BANK_TITLE",
      ]);

      let bankBranch = extractRowField(row, [
        "bank_branch",
        "branch",
        "BANK BRANCH",
        "BRANCH NAME",
        "BRANCH",
        "BANK_BRANCH",
        "BANK BRANCH NAME",
        "BRANCH ",
        "CREDITOR BRANCH",
        "CREDITORBRANCH",
        "BRANCH_TITLE",
      ]);

      if (!bankBranch && bankName) {
        if (
          bankName.includes(" - ") ||
          bankName.includes(".-") ||
          (bankName.includes("-") && bankName.toLowerCase().includes("branch"))
        ) {
          const parts = bankName.split(/-\s*|\.-\s*/);
          if (parts.length > 1 && parts[parts.length - 1].toLowerCase().includes("branch")) {
            bankBranch = parts[parts.length - 1].trim();
          }
        }
      }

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
        "A/C NO.",
        "ACC NO",
        "ACC NO.",
        "BANK ACC NO",
        "BANK ACC NO.",
        "BANK A/C NUMBER",
        "BANK ACCOUNT NUMBER",
      ]);

      const rawAccountType = extractRowField(row, [
        "account_type",
        "ACCOUNT TYPE",
        "A/C TYPE",
        "ACC TYPE",
        "A/C_TYPE",
        "AC_TYPE",
        "ACCOUNT_TYPE",
        "ACC_TYPE",
        "SCHEME_TYPE",
        "TYPE OF ACCOUNT",
        "ACCOUNT_TITLE",
      ]);

      let accountType = rawAccountType || null;
      if (rawAccountType) {
        const upperAcc = rawAccountType.toUpperCase().trim();
        if (upperAcc === "01" || upperAcc === "SB" || upperAcc.includes("SAVING"))
          accountType = "Savings";
        else if (upperAcc === "02" || upperAcc === "CA" || upperAcc.includes("CURRENT"))
          accountType = "Current";
        else if (upperAcc === "03" || upperAcc.includes("CALL")) accountType = "Call";
      }

      const bankCode = extractRowField(row, ["bank_code", "BANK CODE", "BANK_CODE", "BANKCODE"]);
      const rawResidency = extractRowField(row, [
        "residency",
        "RESIDENCY",
        "RESIDENT_TYPE",
        "RESIDENT TYPE",
        "NATIONALITY",
      ]);
      let residency = "Resident";
      if (rawResidency) {
        const upperRes = rawResidency.toUpperCase();
        if (
          upperRes.includes("NON") ||
          upperRes.includes("FOREIGN") ||
          upperRes.includes("NRE") ||
          upperRes.includes("NRI")
        ) {
          residency = "Non-Resident";
        }
      }

      const cachedClientId = sharedContext?.clientIdCache?.get(boid);
      if (cachedClientId) {
        resolvedClientIds.set(boid, cachedClientId);
      } else if (existingClientMap.has(boid)) {
        const clientMeta = existingClientMap.get(boid)!;
        sharedContext?.clientIdCache?.set(boid, clientMeta.id);
        sharedContext?.clientInfoCache?.set(boid, clientMeta);
        resolvedClientIds.set(boid, clientMeta.id);

        // Queue update for existing client so bulk_insert_clients COALESCE fills any newly available information
        const existingInvestorCategory = detectInvestorCategory(row, options?.sheetType);
        const existingHolderType = mapToHolderType(existingInvestorCategory);

        newClientRecords.push({
          id: clientMeta.id,
          boid: boid,
          kitta: rowKitta > 0 ? rowKitta : undefined,
          company_id: companyId || undefined,
          full_name: fullName !== "Unknown Investor" ? fullName : undefined,
          client_code: clientMeta.client_code || buildClientCode(row, boid),
          client_id: clientId || undefined,
          father_name: fatherName || undefined,
          grandfather_name: grandfatherName || undefined,
          pan_no: panNo || clientMeta.pan_no || undefined,
          citizenship_no: citizenshipNo || clientMeta.citizenship_no || undefined,
          pan_or_citizenship: panNo || citizenshipNo || undefined,
          nid_number: normalizeNID(nidNumber) || clientMeta.nid_number || undefined,
          date_of_birth: dob || undefined,
          gender: gender || undefined,
          occupation: occupation || undefined,
          address: address || undefined,
          province: province || undefined,
          district: district || undefined,
          municipality: municipality || undefined,
          phone: phone || undefined,
          email: email || undefined,
          bank_name: bankName || undefined,
          bank_branch: bankBranch || undefined,
          bank_account_no: bankAccountNo || undefined,
          bank_code: bankCode || undefined,
          account_type: accountType || undefined,
          residency: residency || undefined,
          holder_type: existingHolderType,
          payee_classification: payableClassification(existingInvestorCategory),
          payee_segment: payableSegment(existingInvestorCategory),
          classification_status:
            existingInvestorCategory === "UNKNOWN" ? "REVIEW_REQUIRED" : "AUTO_CLASSIFIED",
          classification_source:
            existingInvestorCategory === "UNKNOWN" ? "upload_requires_review" : "upload_evidence",
        });

        if (nidNumber) clientMeta.nid_number = nidNumber;
        if (panNo) clientMeta.pan_no = panNo;
        if (citizenshipNo) clientMeta.citizenship_no = citizenshipNo;
      } else {
        const tempId = crypto.randomUUID();
        sharedContext?.clientIdCache?.set(boid, tempId);
        resolvedClientIds.set(boid, tempId);
        // Smart categorization: detect investor type from row data or sheet name
        const investorCategory = detectInvestorCategory(row, options?.sheetType);
        const holderType = mapToHolderType(investorCategory);

        newClientRecords.push({
          id: tempId,
          boid,
          kitta: rowKitta || 0,
          company_id: companyId,
          full_name: fullName,
          client_code: buildClientCode(row, boid),
          client_id: clientId || null,
          father_name: fatherName || null,
          grandfather_name: grandfatherName || null,
          pan_no: panNo || null,
          citizenship_no: citizenshipNo || null,
          pan_or_citizenship: panOrCitizenship || null,
          nid_number: normalizeNID(nidNumber) || null,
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
          bank_code: bankCode || null,
          account_type: accountType || null,
          residency: residency || "Resident",
          holder_type: holderType,
          payee_classification: payableClassification(investorCategory),
          payee_segment: payableSegment(investorCategory),
          classification_status:
            investorCategory === "UNKNOWN" ? "REVIEW_REQUIRED" : "AUTO_CLASSIFIED",
          classification_source:
            investorCategory === "UNKNOWN" ? "upload_requires_review" : "upload_evidence",
          status: "Active",
          verification_status: "Verified",
        });
      }
    }

    // Batch insert new clients using SECURITY DEFINER RPC with direct fallback
    let clientsInserted = 0;
    if (newClientRecords.length > 0) {
      try {
        const { data: rpcResult, error: rpcErr } = await (supabase as any).rpc(
          "bulk_insert_clients",
          { p_clients: newClientRecords },
        );
        if (rpcErr) {
          console.warn(
            "bulk_insert_clients RPC failed, falling back to direct upserts:",
            rpcErr.message,
          );
        } else {
          if (rpcResult?.errors && rpcResult.errors.length > 0) {
            console.warn("Some client inserts reported RPC errors:", rpcResult.errors);
          }
          clientsInserted = Number(rpcResult?.inserted ?? 0);
        }
      } catch (rpcEx: any) {
        console.warn(
          "bulk_insert_clients RPC exception, falling back to direct upserts:",
          rpcEx?.message,
        );
      }

      // Direct fallback if RPC inserted 0 or failed
      if (clientsInserted === 0) {
        for (const clientRec of newClientRecords) {
          try {
            const { error: insErr } = await (supabase as any)
              .from("clients")
              .upsert(clientRec, { onConflict: "company_id,boid" });
            if (!insErr) {
              clientsInserted++;
            } else {
              const baseClient = {
                id: clientRec.id,
                boid: clientRec.boid,
                company_id: clientRec.company_id || null,
                full_name: clientRec.full_name,
                client_code: clientRec.client_code,
                client_id: clientRec.client_id || null,
                father_name: clientRec.father_name || null,
                grandfather_name: clientRec.grandfather_name || null,
                pan_no: clientRec.pan_no || null,
                citizenship_no: clientRec.citizenship_no || null,
                pan_or_citizenship: clientRec.pan_or_citizenship || null,
                nid_number: clientRec.nid_number || null,
                date_of_birth: clientRec.date_of_birth || null,
                gender: clientRec.gender || null,
                occupation: clientRec.occupation || null,
                address: clientRec.address || null,
                province: clientRec.province || null,
                district: clientRec.district || null,
                municipality: clientRec.municipality || null,
                phone: clientRec.phone || null,
                email: clientRec.email || null,
                bank_name: clientRec.bank_name || null,
                bank_branch: clientRec.bank_branch || null,
                bank_account_no: clientRec.bank_account_no || null,
                bank_code: clientRec.bank_code || null,
                account_type: clientRec.account_type || null,
                residency: clientRec.residency || "Resident",
                holder_type: clientRec.holder_type,
                payee_classification: clientRec.payee_classification,
                payee_segment: clientRec.payee_segment,
                status: clientRec.status,
                verification_status: clientRec.verification_status,
                kitta: clientRec.kitta || 0,
              };
              const { error: insErr2 } = await (supabase as any)
                .from("clients")
                .upsert(baseClient, { onConflict: "company_id,boid" });
              if (!insErr2) clientsInserted++;
            }
          } catch (cEx) {
            console.warn("Direct client upsert error:", cEx);
          }
        }
      }

      // CRITICAL: Re-fetch actual client IDs and metadata from the database.
      const newBoids = newClientRecords.map((c) => c.boid);
      const actualClientInfo = await fetchClientInfoByBoids(newBoids, companyId);
      for (const [boid, info] of actualClientInfo) {
        resolvedClientIds.set(boid, info.id);
        sharedContext?.clientIdCache?.set(boid, info.id);
        sharedContext?.clientInfoCache?.set(boid, info);
      }

      let unconfirmedCount = 0;
      for (const boid of newBoids) {
        if (!actualClientInfo.has(boid)) {
          resolvedClientIds.delete(boid);
          sharedContext?.clientIdCache?.delete(boid);
          sharedContext?.clientInfoCache?.delete(boid);
          unconfirmedCount++;
        }
      }
      if (unconfirmedCount > 0) {
        console.warn(
          `Warning: ${unconfirmedCount}/${newBoids.length} newly inserted BOIDs could not be confirmed in DB.`,
        );
      }
    }

    // Prepare batch payables with auto-calculation fallback
    const payablesToInsert: any[] = [];
    const isDebenture = targetTable === "interest_payables";

    const taxRules: TaxRule[] | undefined = await loadTaxRules().catch(() => undefined);

    const boidToRowIdx = new Map<string, number>();
    chunkData.forEach((row, idx) => {
      const b = String(
        row.boid ||
          row.BOID ||
          row["BENEFICIARY ID"] ||
          row["CLIENT ID"] ||
          row["DP ID"] ||
          row["DPID"] ||
          row["BO ID"] ||
          row.client_code ||
          row.ClientCode ||
          "",
      ).trim();
      if (b && !boidToRowIdx.has(b)) boidToRowIdx.set(b, idx + 1);
    });

    for (const row of chunkData) {
      const boid = String(
        row.boid ||
          row.BOID ||
          row["BENEFICIARY ID"] ||
          row["CLIENT ID"] ||
          row["DP ID"] ||
          row["DPID"] ||
          row["BO ID"] ||
          row.client_code ||
          row.ClientCode ||
          "",
      ).trim();
      if (!boid || boid.length < 6) continue;
      const clientId = resolvedClientIds.get(boid);
      if (!clientId) {
        const rowNum = boidToRowIdx.get(boid) ?? 0;
        rowErrors.push({
          row_number: rowNum,
          field_name: "client",
          error_type: "client_not_found",
          error_message: `Client could not be created/resolved for BOID ${boid}.`,
          raw_data: row,
        });
        continue;
      }

      const sharesHeld = parseCleanNumber(
        row.shares_held ||
          row.kitta ||
          row.KITTA ||
          row["TOTA KITTA"] ||
          row.alloted_quantity ||
          row.ALLOTED_QUANTITY ||
          row["UNITS HELD"] ||
          row["UNIT HELD"] ||
          row["UNITS"] ||
          row["NO OF UNITS"] ||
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
      const bankName = extractRowField(row, [
        "bank_name",
        "bank",
        "BANK NAME",
        "BANK",
        "NAME OF BANK",
        "BANK/FINANCIAL INSTITUTION",
        "BANK / FINANCIAL INSTITUTION",
        "BANK DETAILS",
        "BANK_TITLE",
        "CREDITOR BANK",
        "CREDITOR BANK NAME",
      ]);
      const bankAccountNo = extractRowField(row, [
        "bank_account_no",
        "bank_account",
        "bankAccount",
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
        "BANK A/C NUMBER",
        "BANK_ACCOUNT_NO",
        "ACCT NO",
        "ACCOUNT_NO",
      ]);
      let bankBranch = extractRowField(row, [
        "bank_branch",
        "branch",
        "BANK BRANCH",
        "BRANCH NAME",
        "BRANCH",
        "BANK_BRANCH",
        "BANK BRANCH NAME",
        "BRANCH ",
        "CREDITOR BRANCH",
        "CREDITORBRANCH",
        "BRANCH_TITLE",
      ]);

      if (!bankBranch && bankName) {
        if (
          bankName.includes(" - ") ||
          bankName.includes(".-") ||
          (bankName.includes("-") && bankName.toLowerCase().includes("branch"))
        ) {
          const parts = bankName.split(/-\s*|\.-\s*/);
          if (parts.length > 1 && parts[parts.length - 1].toLowerCase().includes("branch")) {
            bankBranch = parts[parts.length - 1].trim();
          }
        }
      }
      const lotName = extractRowField(row, ["lot_name", "lot", "LOT", "LOT NAME"]);
      const remarks = extractRowField(row, [
        "remarks",
        "REMARKS",
        "REMARK",
        "NOTE",
        "NOTES",
        "STATUS REMARKS",
        "DESCRIPTION",
        "COMMENTS",
        "REMARKS 2",
        "STATUS / REMARKS 1",
      ]);
      const instrumentRef = extractRowField(row, [
        "instrument_ref",
        "instrument",
        "INSTRUMENT",
        "INSTRUMENT REF",
        "INSTRUMENT_REF",
        "INSTRUMENT NO",
        "DEBENTURE NAME",
        "SECURITY",
        "SECURITY NAME",
        "SERIES",
      ]);
      const status = String(extractRowField(row, ["status", "STATUS"]) || "Pending").trim();
      const normalizedStatus = status.toUpperCase();
      const isPreSettled = normalizedStatus === "SUCCESS" || normalizedStatus === "PAID";

      const parseImportDate = (rawVal: unknown): string | null => {
        if (!rawVal) return null;
        const cleanDate = String(rawVal).trim();
        if (!cleanDate) return null;
        if (/^\d{5}$/.test(cleanDate)) {
          const serial = Number(cleanDate);
          if (serial >= 20000 && serial <= 70000) {
            const excelEpoch = new Date(Date.UTC(1899, 11, 30));
            const d = new Date(excelEpoch.getTime() + serial * 86400000);
            return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
          }
          return null;
        }
        if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(cleanDate)) {
          const parts = cleanDate.split(/[-/]/);
          return `${parts[0]}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
        }
        if (/^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(cleanDate)) {
          const parts = cleanDate.split(/[-/]/);
          return `${parts[2]}-${parts[1].padStart(2, "0")}-${parts[0].padStart(2, "0")}`;
        }
        const parsed = new Date(cleanDate);
        if (!isNaN(parsed.getTime())) {
          return parsed.toISOString().split("T")[0];
        }
        return null;
      };

      const rawPaymentDate = extractRowField(row, [
        "payment_date",
        "paymentDate",
        "PAYMENT DATE",
        "PAYMENT_DATE",
        "SETTLEMENT DATE",
        "SETTLEMENT_DATE",
        "PAID DATE",
        "PAID_DATE",
        "VALUE DATE",
        "VALUE_DATE",
        "TXN DATE",
        "TXN_DATE",
      ]);
      const parsedPaymentDate = parseImportDate(rawPaymentDate);

      const rawPaymentRef = extractRowField(row, [
        "payment_reference",
        "paymentReference",
        "PAYMENT REF",
        "PAYMENT_REF",
        "PAYMENT REFERENCE",
        "PAYMENT_REFERENCE",
        "CHEQUE NO",
        "CHEQUE_NO",
        "VOUCHER NO",
        "VOUCHER_NO",
        "REF NO",
        "REF_NO",
        "REFERENCE",
        "TRANSACTION ID",
        "INSTRUCTION ID",
      ]);
      const parsedPaymentRef = rawPaymentRef ? String(rawPaymentRef).trim() : null;

      const rawDueDate = extractRowField(row, [
        "due_date",
        "dueDate",
        "DUE DATE",
        "DUE_DATE",
        "MATURITY DATE",
        "MATURITY_DATE",
        "PAYMENT DATE",
        "PAYMENT_DATE",
        "INTEREST DATE",
        "INTEREST_DATE",
        "DUE DT",
      ]);
      let dueDate: string = new Date().toISOString().split("T")[0];
      if (rawDueDate) {
        const parsedDateStr = parseImportDate(rawDueDate);
        if (parsedDateStr) {
          dueDate = parsedDateStr;
        } else {
          rowErrors.push({
            row_number: boidToRowIdx.get(boid) ?? 0,
            field_name: "due_date",
            error_type: "invalid_due_date",
            error_message: `Due date "${rawDueDate}" format notice; defaulted to current date (${dueDate}).`,
            raw_data: row,
          });
        }
      }

      let investorCategory = detectInvestorCategory(row, options?.sheetType);
      if (investorCategory === "UNKNOWN") {
        const cachedClient = sharedContext?.clientInfoCache?.get(boid);
        if (cachedClient && cachedClient.classification_status === "CONFIRMED") {
          if (
            cachedClient.payee_classification &&
            cachedClient.payee_classification !== "UNCLASSIFIED"
          ) {
            investorCategory = cachedClient.payee_classification;
          } else if (cachedClient.holder_type) {
            investorCategory = normalizePayeeCategory(cachedClient.holder_type);
          }
        }
      }

      const categoryTds = getCategoryTdsRate(
        investorCategory,
        isDebenture,
        targetTable === "mutual_fund_payables",
        taxRules,
      );
      const rowTdsRate =
        investorCategory !== "UNKNOWN" || options?.tdsRate === undefined
          ? categoryTds
          : options.tdsRate;

      let grossAmount = rawGross;
      let taxAmount = rawTax;
      let netPayable = rawNet;

      if (targetTable === "dividend_payables" || targetTable === "mutual_fund_payables") {
        let rowActualBonus = parseCleanNumber(row.bonus_actual || 0);
        let rowIssuedBonus = parseCleanNumber(row.bonus_issued || 0);
        let rowBonusFraction = parseCleanNumber(row.bonus_fraction || 0);
        let rowAfterBonusKitta = parseCleanNumber(row.after_bonus_kitta || 0);
        let rowBonusTax = parseCleanNumber(row.bon_tax || 0);

        if (!rowActualBonus && sharesHeld > 0 && options?.bonusRate) {
          rowActualBonus = Math.round(((sharesHeld * options.bonusRate) / 100) * 10000) / 10000;
          rowIssuedBonus = Math.floor(rowActualBonus);
          rowBonusFraction = Math.round((rowActualBonus - rowIssuedBonus) * 10000) / 10000;
          rowAfterBonusKitta = sharesHeld + rowIssuedBonus;
          if (
            rowTdsRate > 0 &&
            !rowBonusTax &&
            investorCategory !== "MUTUAL_FUND" &&
            investorCategory !== "TAX_EXEMPT"
          ) {
            const defaultBonusFace = targetTable === "mutual_fund_payables" ? 10 : 100;
            rowBonusTax =
              Math.round(
                rowIssuedBonus * (options?.faceValue || defaultBonusFace) * rowTdsRate * 100,
              ) / 100;
          }
        }

        const bonusTaxMode = (options as any)?.bonusTaxMode || "CASH_ADJUSTED";
        const effectiveBonusDeduction = bonusTaxMode === "CASH_ADJUSTED" ? rowBonusTax : 0;

        if (!options?.isPreCalculated) {
          if (!grossAmount && sharesHeld && options?.dividendRate) {
            const defaultFaceValue = targetTable === "mutual_fund_payables" ? 10 : 100;
            const faceVal = options?.faceValue || defaultFaceValue;
            grossAmount =
              Math.round(sharesHeld * (faceVal * (options.dividendRate / 100)) * 100) / 100;
          }
          if (!taxAmount && grossAmount && rowTdsRate > 0) {
            taxAmount = Math.round(grossAmount * rowTdsRate * 100) / 100;
          }
          const totalTaxToDeduct = taxAmount + effectiveBonusDeduction;
          if (!netPayable && grossAmount) {
            netPayable = Math.max(0, Math.round((grossAmount - totalTaxToDeduct) * 100) / 100);
          }
          if (!grossAmount) grossAmount = netPayable || 0;
        }

        const totals =
          options?.isPreCalculated && (rawGross > 0 || rawNet > 0)
            ? {
                grossAmount: rawGross,
                taxAmount: rawTax,
                netPayable: rawNet,
                taxRate: rowTdsRate,
                category: investorCategory,
              }
            : calculatePayableTotals({
                grossAmount,
                taxAmount,
                category: investorCategory,
                isDebenture: false,
                isMutualFund: targetTable === "mutual_fund_payables",
                customTaxRate: investorCategory === "UNKNOWN" ? options?.tdsRate : undefined,
                taxRules,
              });
        if (
          totals.grossAmount <= 0 &&
          totals.netPayable <= 0 &&
          (!sharesHeld || sharesHeld <= 0) &&
          !rowIssuedBonus
        ) {
          continue;
        }

        const sheetNetProvidedBeforeBonus =
          effectiveBonusDeduction > 0 &&
          !options?.isPreCalculated &&
          Math.abs(totals.netPayable - (totals.grossAmount - totals.taxAmount)) <= 0.05;
        const resolvedNetPayable = Math.max(
          0,
          Math.round(
            (totals.netPayable - (sheetNetProvidedBeforeBonus ? effectiveBonusDeduction : 0)) * 100,
          ) / 100,
        );

        payablesToInsert.push({
          declaration_id: options?.declarationId || null,
          upload_id: uploadId,
          company_id: companyId,
          client_id: clientId,
          gross_dividend: totals.grossAmount,
          tax_amount: totals.taxAmount,
          net_payable: resolvedNetPayable,
          shares_held: sharesHeld,
          dividend_rate: options?.dividendRate ?? null,
          bonus_rate: options?.bonusRate ?? null,
          tds_rate: totals.taxRate,
          dividend_type:
            (options?.dividendType === "Combined" ? "Cash" : options?.dividendType) || "Cash",
          fiscal_year: options?.fiscalYear ?? null,
          bonus_actual: rowActualBonus || null,
          bonus_issued: rowIssuedBonus || null,
          bonus_fraction: rowBonusFraction || null,
          after_bonus_kitta: rowAfterBonusKitta || null,
          bonus_tax: rowBonusTax || null,
          bonus_tax_mode: bonusTaxMode,
          is_tax_manual: Boolean(options?.isPreCalculated && (rawGross > 0 || rawNet > 0)),
          bank_name: bankName || null,
          bank_account_no: bankAccountNo || null,
          bank_branch: bankBranch || null,
          lot_name: lotName || null,
          remarks: remarks || lotName || null,
          payment_status: isPreSettled ? "Paid" : "Pending",
          paid_amount: isPreSettled ? resolvedNetPayable : 0,
          remaining_amount: isPreSettled ? 0 : resolvedNetPayable,
          payment_date: isPreSettled ? parsedPaymentDate : null,
          payment_reference: isPreSettled ? parsedPaymentRef : null,
          payee_classification: payableClassification(investorCategory),
          payee_segment: payableSegment(investorCategory),
          classification_status:
            investorCategory === "UNKNOWN" ? "REVIEW_REQUIRED" : "AUTO_CLASSIFIED",
        });
      } else if (targetTable === "interest_payables") {
        const effectiveDays = options?.daysCount || (row.days_count ? Number(row.days_count) : 183);
        const divisor =
          options?.dayCountConvention === "30_360" || options?.dayCountConvention === "30/360"
            ? 360
            : 365;
        if (!options?.isPreCalculated) {
          if (!grossAmount && sharesHeld && options?.dividendRate) {
            // Debenture face value defaults to NPR 1,000; coupon rate is annualized percentage
            const debentureFaceVal = options?.faceValue || 1000;
            if (effectiveDays > 0 && effectiveDays < divisor) {
              grossAmount =
                Math.round(
                  sharesHeld *
                    debentureFaceVal *
                    (options.dividendRate / 100) *
                    (effectiveDays / divisor) *
                    100,
                ) / 100;
            } else {
              grossAmount =
                Math.round(sharesHeld * debentureFaceVal * (options.dividendRate / 100) * 100) /
                100;
            }
          }
          if (!taxAmount && grossAmount && rowTdsRate > 0) {
            taxAmount = Math.round(grossAmount * rowTdsRate * 100) / 100;
          }
          if (!netPayable && grossAmount) {
            netPayable = Math.round((grossAmount - taxAmount) * 100) / 100;
          }
          if (!grossAmount) grossAmount = netPayable || 0;
        }

        const totals =
          options?.isPreCalculated && (rawGross > 0 || rawNet > 0)
            ? {
                grossAmount: rawGross,
                taxAmount: rawTax,
                netPayable: rawNet,
                taxRate: rowTdsRate,
                category: investorCategory,
              }
            : calculatePayableTotals({
                grossAmount,
                taxAmount,
                category: investorCategory,
                isDebenture: true,
                customTaxRate: investorCategory === "UNKNOWN" ? options?.tdsRate : undefined,
                taxRules,
              });
        if (totals.grossAmount <= 0 && totals.netPayable <= 0 && (!sharesHeld || sharesHeld <= 0)) {
          continue;
        }

        payablesToInsert.push({
          declaration_id: options?.declarationId || null,
          upload_id: uploadId,
          company_id: companyId,
          client_id: clientId,
          shares_held: sharesHeld || null,
          kitta: sharesHeld || null,
          days_count: effectiveDays,
          gross_interest: totals.grossAmount,
          tax_amount: totals.taxAmount,
          net_payable: totals.netPayable,
          tds_rate: totals.taxRate,
          is_tax_manual: Boolean(options?.isPreCalculated && (rawGross > 0 || rawNet > 0)),
          due_date: dueDate,
          fiscal_year: options?.fiscalYear ?? null,
          bank_name: bankName || null,
          bank_account_no: bankAccountNo || null,
          bank_branch: bankBranch || null,
          lot_name: lotName || null,
          instrument_ref: instrumentRef || null,
          remarks: remarks || lotName || null,
          payment_status: isPreSettled ? "Paid" : "Pending",
          paid_amount: isPreSettled ? totals.netPayable : 0,
          remaining_amount: isPreSettled ? 0 : totals.netPayable,
          payment_date: isPreSettled ? parsedPaymentDate : null,
          payment_reference: isPreSettled ? parsedPaymentRef : null,
          payee_classification: payableClassification(investorCategory),
          payee_segment: payableSegment(investorCategory),
          classification_status:
            investorCategory === "UNKNOWN" ? "REVIEW_REQUIRED" : "AUTO_CLASSIFIED",
        });
      }
    }

    // Batch insert payables with RPC and direct fallback
    let payablesInserted = 0;
    if (payablesToInsert.length > 0) {
      const rpcName =
        targetTable === "interest_payables"
          ? "bulk_insert_interest_payables"
          : targetTable === "mutual_fund_payables"
            ? "bulk_insert_mutual_fund_payables"
            : "bulk_insert_dividend_payables";

      try {
        const { data: rpcResult, error: rpcErr } = await (supabase as any).rpc(rpcName, {
          p_payables: payablesToInsert,
        });

        if (!rpcErr && rpcResult) {
          payablesInserted = Number(rpcResult?.inserted ?? 0);
          const rpcErrors = Array.isArray(rpcResult?.errors) ? rpcResult.errors : [];
          if (rpcErrors.length > 0) {
            console.warn("Some payable inserts reported RPC errors:", rpcErrors);
            const clientIdToBoid = new Map<string, string>();
            for (const [boid, cid] of resolvedClientIds) clientIdToBoid.set(cid, boid);
            const boidToRowNum = new Map<string, number>();
            chunkData.forEach((row, idx) => {
              const b = String(
                row.boid ||
                  row.BOID ||
                  row["BENEFICIARY ID"] ||
                  row["CLIENT ID"] ||
                  row.client_code ||
                  row.ClientCode ||
                  "",
              ).trim();
              if (b && !boidToRowNum.has(b)) boidToRowNum.set(b, idx + 1);
            });

            for (const e of rpcErrors) {
              const cid = String(e?.client_id ?? "");
              const boid = clientIdToBoid.get(cid);
              const rowNum = boid ? boidToRowNum.get(boid) : undefined;
              rowErrors.push({
                row_number: rowNum ?? 0,
                field_name: "payable",
                error_type: "payable_rpc",
                error_message: String(e?.error || "Payable insert failed (see SQL error)."),
                raw_data: boid && rowNum ? chunkData[rowNum - 1] : undefined,
              });
            }
          }
        } else if (rpcErr) {
          console.warn(
            `${rpcName} RPC failed, attempting direct table insert fallback:`,
            rpcErr.message,
          );
        }
      } catch (rpcEx: any) {
        console.warn(
          `${rpcName} RPC exception, attempting direct table insert fallback:`,
          rpcEx?.message,
        );
      }

      // Direct fallback if RPC inserted 0 rows
      if (payablesInserted === 0 && payablesToInsert.length > 0) {
        try {
          console.log(
            `Running direct insert fallback for ${payablesToInsert.length} ${targetTable} rows...`,
          );
          payablesInserted = await insertRowsWithSchemaFallback(targetTable, payablesToInsert);
          // If direct fallback succeeded in inserting the rows, clear the RPC errors that triggered the fallback
          if (payablesInserted === payablesToInsert.length) {
            rowErrors = rowErrors.filter((e) => e.error_type !== "payable_rpc");
          }
        } catch (fallbackEx: any) {
          console.error("Direct payable insert fallback failed:", fallbackEx);
          throw new Error("Payable insert failed: " + (fallbackEx?.message || String(fallbackEx)), {
            cause: fallbackEx,
          });
        }
      }
    }

    const expectedPayableCount = payablesToInsert.length;
    const isPayableCountSatisfied =
      expectedPayableCount === 0 ? true : payablesInserted === expectedPayableCount;
    const isSuccess =
      rowErrors.length === 0 &&
      isPayableCountSatisfied &&
      (payablesInserted > 0 || clientsInserted > 0);

    return {
      success: isSuccess,
      rowsProcessed: payablesInserted,
      clientsCreated: clientsInserted,
      errors: rowErrors,
    };
  },

  /**
   * Utility to check if a file has been uploaded before by its SHA256 hash.
   */
  async checkDuplicateFile(fileHash: string, currentUploadId?: string): Promise<boolean> {
    let query = (supabase as any)
      .from("upload_history")
      .select("id, target_table")
      .eq("file_hash", fileHash)
      .eq("status", "Completed"); // Only completed uploads are duplicates

    if (currentUploadId) {
      query = query.neq("id", currentUploadId);
    }

    const { data, error } = await query;

    if (error) {
      throwIfError(error, "Failed to check duplicate file");
    }

    for (const upload of data || []) {
      if (await hasActiveRowsForUpload(upload.id, upload.target_table)) {
        return true;
      }
    }

    return false;
  },
};
