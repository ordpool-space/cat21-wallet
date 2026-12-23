/** An index that does not answer in this time has failed the scan, so no screen waits forever. */
const scanTimeoutMs = 60_000;

/** The scan of a coin's content, rejected when it has no answer in time. */
export function endingInTime<T>(scan: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('The content index did not answer in time.')),
      scanTimeoutMs
    );
    void scan.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
