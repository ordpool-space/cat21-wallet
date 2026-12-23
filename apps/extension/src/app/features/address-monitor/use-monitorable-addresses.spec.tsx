import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useMonitorableAddresses } from './use-monitorable-addresses';

const getAccount = vi.fn(
  (args: { paymentType: string; network: string; accountIndex: number }) => ({
    descriptor: `${args.paymentType}-${args.network}-${args.accountIndex}`,
  })
);
const network = vi.hoisted(() => ({
  bitcoin: {
    mode: 'testnet',
    bitcoinNetwork: 'testnet4',
    bitcoinUrl: 'https://mempool.space/testnet4/api',
  },
}));
const derivePayer = vi.fn((descriptor: string, network: string) => () => ({
  address: `${descriptor}@${network}`,
}));

vi.mock('@leather.io/bitcoin', () => ({
  deriveBitcoinPayerFromAccount: (descriptor: string, network: string) =>
    derivePayer(descriptor, network),
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'f', accountIndex: 0 }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-keychain', () => ({
  useBitcoinAccountLookup: () => () => getAccount,
}));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useStacksAccounts: () => [{ index: 0, address: 'SP1' }],
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetworkId: () => 'testnet4',
  useCurrentNetwork: () => ({ chain: network }),
}));

describe('useMonitorableAddresses', () => {
  it('derives the addresses for the active network and carries its Bitcoin API', () => {
    const { result } = renderHook(() => useMonitorableAddresses());
    expect(getAccount).toHaveBeenCalledWith({
      paymentType: 'p2wpkh',
      network: 'testnet',
      accountIndex: 0,
    });
    expect(result.current?.filter(a => a.chain === 'bitcoin')).toEqual([
      {
        accountIndex: 0,
        address: 'p2wpkh-testnet-0@testnet',
        chain: 'bitcoin',
        isCurrent: true,
        bitcoinUrl: 'https://mempool.space/testnet4/api',
      },
      {
        accountIndex: 0,
        address: 'p2tr-testnet-0@testnet',
        chain: 'bitcoin',
        isCurrent: true,
        bitcoinUrl: 'https://mempool.space/testnet4/api',
      },
    ]);
  });

  it('names no server for an address whose network has none the wallet asks', () => {
    const { bitcoinUrl } = network.bitcoin;
    network.bitcoin.bitcoinUrl = 'https://api.ordpool.space/api';
    const { result } = renderHook(() => useMonitorableAddresses());
    network.bitcoin.bitcoinUrl = bitcoinUrl;
    expect(result.current?.map(address => address.bitcoinUrl)).toEqual(['', '', '']);
  });
});
