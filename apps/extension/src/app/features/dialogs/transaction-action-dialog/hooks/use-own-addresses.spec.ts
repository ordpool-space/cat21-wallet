// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useReadOwnAddresses } from './use-own-addresses';

const wallets = vi.hoisted(() => ({ current: [] as unknown[] }));
const lookup = vi.hoisted(() => vi.fn());
const derive = vi.hoisted(() => vi.fn());
const highestUsedIndices = vi.hoisted(() => vi.fn());

vi.mock('react-redux', () => ({ useSelector: () => lookup }));
vi.mock('@leather.io/services', () => ({
  getAddressScanService: () => ({ highestUsedIndices }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-keychain', () => ({
  selectCurrentNetworkBitcoinAccountLookup: () => lookup,
}));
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
  return {
    accounts: Array.from({ length: count }, (_, accountIndex) => ({ fingerprint, accountIndex })),
  };
}

afterEach(() => vi.resetAllMocks());

describe('useReadOwnAddresses', () => {
  it('derives from both keys of every account of every wallet', () => {
    keysExcept();
    wallets.current = [accounts('aa', 2), accounts('bb', 1)];
    const own = new Set(['an address']);
    derive.mockReturnValue(own);
    const { result } = renderHook(() => useReadOwnAddresses());
    expect(result.current()).toBe(own);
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

  it.each(['aa-p2wpkh-1', 'aa-p2tr-1'])('answers null when the key %s is missing', missing => {
    keysExcept(missing);
    wallets.current = [accounts('aa', 2)];
    const { result } = renderHook(() => useReadOwnAddresses());
    expect(result.current()).toBeNull();
    expect(derive).not.toHaveBeenCalled();
  });

  it('answers null when the wallet lists no account', () => {
    wallets.current = [];
    const { result } = renderHook(() => useReadOwnAddresses());
    expect(result.current()).toBeNull();
  });
});
