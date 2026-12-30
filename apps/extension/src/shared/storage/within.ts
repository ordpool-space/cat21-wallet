/**
 * `work`, or a failure once it has not ended after `limitMs`. The error names the
 * call and the time, never what was read or stored. What `work` started goes on.
 */
export async function within<T>(limitMs: number, call: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${call} gave no answer in ${limitMs} ms`)), limitMs);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}
