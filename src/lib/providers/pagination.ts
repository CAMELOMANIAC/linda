export const PAGINATION_MAX_PAGES = 10;
export const PAGINATION_CONCURRENCY = 4;

/**
 * Executes an async worker over `items` with at most `concurrency` in-flight
 * operations and returns results strictly in input order.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];

  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;

  const runWorker = async () => {
    while (!failed) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      try {
        results[idx] = await worker(items[idx], idx);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

/**
 * Parses a strictly positive base-10 integer HTTP header value.
 * Returns null if the header is missing, empty, non-numeric, or <= 0.
 */
export function parsePositiveIntHeader(value: string | null): number | null {
  const trimmed = value?.trim() || "";
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
