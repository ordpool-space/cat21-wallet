import { addressesFailed, addressesInTime } from './addresses-in-time';

describe(addressesInTime.name, () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives the addresses, and leaves no timer behind', async () => {
    await expect(addressesInTime(Promise.resolve(['bc1q']))).resolves.toEqual(['bc1q']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is an error when they cannot be worked out', async () => {
    await expect(addressesInTime(Promise.reject(new Error('no key')))).rejects.toThrow(
      addressesFailed
    );
  });

  it('is an error when they take too long', async () => {
    const waited = expect(addressesInTime(new Promise(() => undefined))).rejects.toThrow(
      addressesFailed
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await waited;
  });
});
