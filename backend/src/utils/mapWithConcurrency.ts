/**
 * Like Promise.all(items.map(fn)), but runs at most `limit` calls at a time.
 * Results keep the input order. If any call rejects, the returned promise rejects.
 *
 * Why: free APIs such as Yahoo Finance drop or throttle bursts. 58 simultaneous
 * requests produced "fetch failed" for some of them, while ~6 at a time is still
 * fast and stays polite.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('limit must be a positive integer');
  const results = new Array<R>(items.length);
  let next = 0;

  // Start `limit` workers; each repeatedly takes the next unclaimed index.
  // JavaScript is single-threaded, so `next++` cannot race between workers.
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
