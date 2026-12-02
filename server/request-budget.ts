/** Per-operation limits; no global Fetch mutation and no shared tenant budget. */
export function requestBudget(maxRequests: number, timeoutMs: number, fetcher: typeof fetch = fetch) {
  const deadline = Date.now() + timeoutMs;
  let count = 0;
  const bounded: typeof fetch = async (input, init) => {
    if (count >= maxRequests) throw new Error('Public source request budget reached');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Public source operation timed out');
    count++;
    const timeout = AbortSignal.timeout(Math.max(1, Math.ceil(remaining)));
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return fetcher(input, { ...init, signal });
  };
  return { fetch: bounded, get requests() { return count; } };
}
