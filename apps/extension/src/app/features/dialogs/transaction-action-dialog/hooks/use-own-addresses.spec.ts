// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useReadOwnAddresses } from './use-own-addresses';

const wallets = vi.hoisted(() => ({ current: [] as unknown[] }));
const lookup = vi.hoisted(() => vi.fn());
const derive = vi.hoisted(() => vi.fn());
const highestUsedIndices = vi.hoisted(() => vi.fn());
const readHighestUsedIndices = vi.hoisted(() => vi.fn());
const selectStacksChain = vi.hoisted(() => vi.fn());
/** The wallets whose account count the store knows. */
const counted = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock('react-redux', () => ({
  useSelector: (selector: unknown) => (selector === selectStacksChain ? counted.current : lookup),
}));
vi.mock('@leather.io/services', () => ({
  getAddressScanService: () => ({ highestUsedIndices, readHighestUsedIndices }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-keychain', () => ({
  selectCurrentNetworkBitcoinAccountLookup: () => lookup,
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'aa', accountIndex: 1 }),
}));
vi.mock('@app/store/chains/stx-chain.selectors', () => ({ selectStacksChain }));
vi.mock('@app/store/common/wallet-type.selectors', () => ({
  useWalletAccountRefTree: () => wallets.current,
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: 'regtest' } } }),
}));
vi.mock('./own-addresses', () => ({ deriveOwnAddresses: derive }));

/** Every key exists, named after its wallet, type and account, except `missing`. */
function keysExcept(missing?: string) {
  lookup.mockImplementation(
    (fingerprint: string) =>
      ({ paymentType, accountIndex }: { paymentType: string; accountIndex: number }) => {
        const name = `${fingerprint}-${paymentType}-${accountIndex}`;
        return name === missing ? undefined : { keychain: { publicExtendedKey: name } };
      }
  );
}
function accounts(fingerprint: string, count: number) {
  counted.current[fingerprint] = { highestAccountIndex: count - 1 };
  return {
    fingerprint,
    type: 'software',
    accounts: Array.from({ length: count }, (_, accountIndex) => ({ fingerprint, accountIndex })),
  };
}

afterEach(() => {
  vi.resetAllMocks();
  counted.current = {};
});

describe('useReadOwnAddresses', () => {
  it('derives from both keys of every account of every wallet', async () => {
    keysExcept();
    wallets.current = [accounts('aa', 2), accounts('bb', 1)];
    const own = new Set(['an address']);
    derive.mockResolvedValue(own);
    const { result } = renderHook(() => useReadOwnAddresses());
    await expect(result.current()).resolves.toBe(own);
    const [args] = derive.mock.calls[0];
    expect(args).toMatchObject({
      network: 'regtest',
      descriptors: [
        'wpkh(aa-p2wpkh-0)',
        'tr(aa-p2tr-0)',
        'wpkh(aa-p2wpkh-1)',
        'tr(aa-p2tr-1)',
        'wpkh(bb-p2wpkh-0)',
        'tr(bb-p2tr-0)',
      ],
    });
    highestUsedIndices.mockReturnValue({ receive: 3, change: -1 });
    expect(args.highestUsedIndices('tr(aa-p2tr-0)')).toEqual({ receive: 3, change: -1 });
    expect(highestUsedIndices).toHaveBeenCalledWith('tr(aa-p2tr-0)');
  });

  it.each(['aa-p2wpkh-1', 'aa-p2tr-1'])(
    'answers null when the key %s is missing',
    async missing => {
      keysExcept(missing);
      wallets.current = [accounts('aa', 2)];
      const { result } = renderHook(() => useReadOwnAddresses());
      await expect(result.current()).resolves.toBeNull();
      expect(derive).not.toHaveBeenCalled();
    }
  );

  it('answers null when the wallet lists no account', async () => {
    wallets.current = [];
    const { result } = renderHook(() => useReadOwnAddresses());
    await expect(result.current()).resolves.toBeNull();
  });

  it('answers null when the store does not know how many accounts a wallet has', async () => {
    keysExcept();
    wallets.current = [accounts('aa', 2), accounts('bb', 1)];
    delete counted.current.bb;
    const { result } = renderHook(() => useReadOwnAddresses());
    await expect(result.current()).resolves.toBeNull();
    expect(derive).not.toHaveBeenCalled();
  });

  it('derives only after the first scan of the current account, both descriptors', async () => {
    keysExcept();
    wallets.current = [accounts('aa', 2)];
    const scan = Promise.withResolvers<void>();
    readHighestUsedIndices.mockReturnValue(scan.promise);
    readHighestUsedIndices.mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useReadOwnAddresses());
    const reading = result.current();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(readHighestUsedIndices.mock.calls).toEqual([['wpkh(aa-p2wpkh-1)'], ['tr(aa-p2tr-1)']]);
    expect(derive).not.toHaveBeenCalled();
    scan.resolve();
    await reading;
    expect(derive).toHaveBeenCalledTimes(1);
  });

  it('rejects when that scan fails', async () => {
    keysExcept();
    wallets.current = [accounts('aa', 2)];
    readHighestUsedIndices.mockRejectedValue(new Error('HTTP 503'));
    const { result } = renderHook(() => useReadOwnAddresses());
    await expect(result.current()).rejects.toThrow('HTTP 503');
  });
});
