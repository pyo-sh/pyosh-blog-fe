/** Stop waiting without aborting work shared with other callers. */
export async function awaitWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  let abort!: () => void;
  const canceled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });

  try {
    return await Promise.race([canceled, promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
