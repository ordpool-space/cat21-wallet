/**
 * `fetch` that ends with its signal, whether the request underneath does or not. The SDK
 * checks a few coins at a time, and a check keeps its place there until its requests end.
 */
export function endingFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const signal = init?.signal;
  if (!signal) return fetch(input, init);
  return new Promise((resolve, reject) => {
    function end() {
      const reason: unknown = signal?.reason;
      reject(reason instanceof Error ? reason : new Error('The request was given up.'));
    }
    if (signal.aborted) {
      end();
      return;
    }
    signal.addEventListener('abort', end, { once: true });
    void fetch(input, init)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', end));
  });
}
