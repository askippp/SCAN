export type SettledResult<T> =
  | { status: "ok"; value: T }
  | { status: "error"; error: unknown }
  | { status: "skipped" };

/**
 * Runs `worker` over `items` with at most `limit` running at once.
 * Results keep the order of `items`. Once `signal` aborts, tasks that have not
 * started yet are reported as "skipped" instead of being launched.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<Array<SettledResult<R>>> {
  const results: Array<SettledResult<R>> = items.map(() => ({ status: "skipped" }));
  let next = 0;

  async function runLane(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      if (signal?.aborted) continue;
      try {
        results[index] = { status: "ok", value: await worker(items[index] as T, index) };
      } catch (error) {
        results[index] = { status: "error", error };
      }
    }
  }

  const lanes = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: lanes }, runLane));
  return results;
}

/** Waits `ms`, or rejects early (with the abort reason) when `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
