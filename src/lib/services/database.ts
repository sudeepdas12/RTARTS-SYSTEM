import { supabase } from "@/integrations/supabase/client";

export { supabase };

export type DbResult<T> = { data: T | null; error: Error | null };
export type DbResultOk<T> = { data: T; error: null };

export function handleError(error: Error | null, context: string): never {
  const message = error ? `${context}: ${error.message}` : `${context}: Unknown error`;
  throw new Error(message);
}

export function throwIfError(error: Error | null, context: string) {
  if (error) handleError(error, context);
}

/** Pagination helper */
export interface PageRequest {
  page?: number;
  pageSize?: number;
}

export interface Page<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/**
 * Automatically pages through Supabase PostgREST queries (which default to 1,000 rows max)
 * to retrieve the entire dataset for full reporting and summary aggregation.
 */
export async function fetchAllRows<T>(
  queryBuilder: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
  pageSize = 1000,
  maxRows = 200000,
): Promise<T[]> {
  const allRows: T[] = [];
  let from = 0;
  let hasMore = false;

  while (from < maxRows) {
    const to = from + pageSize - 1;
    const { data, error } = await queryBuilder(from, to);
    if (error) throw error;
    if (!data || data.length === 0) break;
    allRows.push(...data);
    if (data.length < pageSize) {
      hasMore = false;
      break; // Reached last page
    }
    hasMore = true;
    from += pageSize;
  }

  // Safety threshold: if the loop exited because `from >= maxRows` and the last batch was full,
  // there are additional records beyond maxRows. Silent truncation is strictly prohibited!
  if (from >= maxRows && hasMore) {
    throw new Error(
      `Query safety threshold exceeded: Dataset contains more than ${maxRows.toLocaleString()} records. ` +
        `To prevent incomplete statutory reporting, silent truncation is blocked. Please apply narrower date, company, or status filters.`,
    );
  }

  return allRows;
}

/**
 * High-throughput bounded-parallel version of fetchAllRows for large read-only
 * reconciliation lookups (callers MUST supply deterministic `.order(...)` to avoid page drift).
 */
export async function fetchAllRowsParallel<T>(
  queryBuilder: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
  pageSize = 1000,
  maxRows = 200000,
  concurrency = 6,
): Promise<T[]> {
  const firstRes = await queryBuilder(0, pageSize - 1);
  if (firstRes.error) throw firstRes.error;
  const firstData = firstRes.data || [];
  if (firstData.length < pageSize) {
    return firstData;
  }

  const allRows: T[] = [...firstData];
  let from = pageSize;
  let hasMore = true;

  while (from < maxRows && hasMore) {
    const waveStarts: number[] = [];
    for (let i = 0; i < concurrency && from + i * pageSize < maxRows; i++) {
      waveStarts.push(from + i * pageSize);
    }
    if (waveStarts.length === 0) break;

    const waveResults = await Promise.all(
      waveStarts.map((start) => queryBuilder(start, start + pageSize - 1)),
    );

    let stopped = false;
    for (const res of waveResults) {
      if (res.error) throw res.error;
      const chunk = res.data || [];
      if (chunk.length === 0) {
        hasMore = false;
        stopped = true;
        break;
      }
      allRows.push(...chunk);
      if (chunk.length < pageSize) {
        hasMore = false;
        stopped = true;
        break;
      }
    }

    if (!stopped) {
      from += waveStarts.length * pageSize;
    }
  }

  if (from >= maxRows && hasMore) {
    throw new Error(
      `Query safety threshold exceeded: Dataset contains more than ${maxRows.toLocaleString()} records. ` +
        `To prevent incomplete statutory reporting, silent truncation is blocked. Please apply narrower date, company, or status filters.`,
    );
  }

  return allRows;
}

/**
 * Async generator to stream pages from Supabase with near-zero memory footprint.
 * Ideal for exporting or processing datasets with 50,000+ rows without buffer bloat.
 */
export async function* streamAllRows<T>(
  queryBuilder: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
  pageSize = 1000,
  maxRows = 200000,
): AsyncGenerator<T[], void, unknown> {
  let from = 0;
  let hasMore = false;

  while (from < maxRows) {
    const to = from + pageSize - 1;
    const { data, error } = await queryBuilder(from, to);
    if (error) throw error;
    if (!data || data.length === 0) break;
    yield data;
    if (data.length < pageSize) {
      hasMore = false;
      break;
    }
    hasMore = true;
    from += pageSize;
  }

  if (from >= maxRows && hasMore) {
    throw new Error(
      `Query safety threshold exceeded: Dataset contains more than ${maxRows.toLocaleString()} records. ` +
        `To prevent incomplete statutory reporting, silent truncation is blocked. Please apply narrower date, company, or status filters.`,
    );
  }
}
