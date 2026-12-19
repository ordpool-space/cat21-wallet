// @vitest-environment jsdom
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { BitcoinTx } from '@leather.io/models';

import { useBtcIncreaseFee } from './use-btc-increase-fee';

/**
 * The fee bump replaces a pending transaction with one that spends exactly the
 * original's inputs and pays the higher fee out of its change: it adds no
 * coin, so it cannot spend a coin carrying an asset that the original did not
 * already spend (HARD RULE #2). The account's coin set holds an extra coin the
 * replacement must not take. Mocked at the hook's collaborators: the account,
 * the coin set, the fee rates, the signer and the broadcast.
 */

// The secp256k1 generator point, a valid compressed public key.
const PUBLIC_KEY = hex.decode('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
const payment = btc.p2wpkh(PUBLIC_KEY, btc.NETWORK);
const OWN_ADDRESS = payment.address ?? '';
const RECIPIENT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

const ORIGINAL_INPUT = { txid: 'a'.repeat(64), vout: 1, value: 80_000 };
const EXTRA_COIN = { txid: 'b'.repeat(64), vout: 0, value: 500_000 };

vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-keychain', () => ({
  useBitcoinScureLibNetworkConfig: () => btc.NETWORK,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentAccountNativeSegwitIndexZeroPayer: () => ({
    address: OWN_ADDRESS,
    publicKey: PUBLIC_KEY,
    keyOrigin: 'abcd1234/84h/0h/0h/0/0',
  }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-payer', () => ({
  useBitcoinPayerFromInput: () => () => ({
    payment: { script: payment.script },
    keyOrigin: 'abcd1234/84h/0h/0h/0/0',
  }),
}));
vi.mock('@leather.io/crypto', () => ({ keyOriginToDerivationPath: () => "m/84'/0'/0'/0/0" }));
vi.mock('@leather.io/bitcoin', () => ({
  getSizeInfo: () => ({ txVBytes: 141 }),
  isTaprootPayer: () => false,
}));
vi.mock('@leather.io/services', () => ({
  emptyUtxos: { available: [], outbound: [] },
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentNativeSegwitUtxos: () => ({
    utxos: {
      available: [
        { ...EXTRA_COIN, address: OWN_ADDRESS, path: '', keyOrigin: '' },
        { ...ORIGINAL_INPUT, address: OWN_ADDRESS, path: '', keyOrigin: '' },
      ],
      outbound: [],
    },
    refetchUtxos: () => Promise.resolve(),
  }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin.hooks', () => ({
  useSignBitcoinTx: () => vi.fn(),
}));
vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBitcoinBroadcastTransaction: () => ({ broadcastTx: vi.fn(), isBroadcasting: false }),
}));
vi.mock('@app/query/bitcoin/fees/bitcoin-fee-rates.hooks', () => ({
  useBitcoinFeeRates: () => ({ data: undefined }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({}) }));
vi.mock('@app/common/persistence', () => ({ queryClient: {} }));
vi.mock('@app/components/bitcoin-custom-fee/hooks/use-bitcoin-custom-fee', () => ({
  MAX_FEE_RATE_MULTIPLIER: 50,
}));
vi.mock('./use-replacement-descendants', () => ({
  useReplacementDescendants: () => ({ status: 'known', feeSats: 0 }),
}));

const original = {
  txid: 'c'.repeat(64),
  locktime: 21,
  fee: 1_000,
  weight: 561,
  vin: [
    {
      txid: ORIGINAL_INPUT.txid,
      vout: ORIGINAL_INPUT.vout,
      prevout: { scriptpubkey_address: OWN_ADDRESS, value: ORIGINAL_INPUT.value },
    },
  ],
  vout: [
    { scriptpubkey_address: RECIPIENT, value: 30_000 },
    { scriptpubkey_address: OWN_ADDRESS, value: 49_000 },
  ],
} as unknown as BitcoinTx;

describe('useBtcIncreaseFee', () => {
  it('the replacement spends exactly the original inputs and adds no coin', () => {
    const { result } = renderHook(() => useBtcIncreaseFee(original));
    const { tx } = result.current.generateTx({ feeRate: '10', tx: original });
    const inputs = Array.from({ length: tx.inputsLength }, (_, i) => tx.getInput(i));
    expect(inputs.map(input => [hex.encode(input.txid ?? new Uint8Array()), input.index])).toEqual(
      original.vin.map(vin => [vin.txid, vin.vout])
    );
  });
});
