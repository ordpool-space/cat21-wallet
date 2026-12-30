export const addressesFailed =
  'The addresses of this wallet could not be worked out, so nothing was signed.';

const timeLimitMs = 60_000;

/** The addresses, or an error once they take so long that nobody waits for them. */
export function addressesInTime<T>(addresses: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(addressesFailed)), timeLimitMs);
    addresses
      .then(resolve, () => reject(new Error(addressesFailed)))
      .finally(() => clearTimeout(timer));
  });
}
