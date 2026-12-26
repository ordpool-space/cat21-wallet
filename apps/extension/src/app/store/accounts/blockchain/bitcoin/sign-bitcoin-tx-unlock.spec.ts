// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { renderHook } from '@testing-library/react';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { openStoredWallet } from '@shared/storage/wallet-of-window';

import { keepUnlockId, signedForIn, unlockIdOf } from '@app/store/unlock-id';

import { useSignBitcoinTx } from './bitcoin.hooks';

const KEY = new Uint8Array(32).fill(1);
const PAYMENT = btc.p2wpkh(pubECDSA(KEY));

const wallet = vi.hoisted(() => ({ type: 'software' }));
vi.mock('@app/common/use-wallet-type', () => ({
  useWalletType: () => ({
    whenWallet: (steps: Record<string, unknown>) => steps[wallet.type],
  }),
}));
vi.mock('react-router', () => ({ useLocation: () => ({}) }));
vi.mock('@app/features/ledger/hooks/use-ledger-navigate', () => ({
  useLedgerNavigate: () => ({ toConnectAndSignBitcoinTransactionStep: () => undefined }),
}));
vi.mock('@app/features/ledger/flows/bitcoin-tx-signing/bitcoin-tx-signing-event-listeners', () => ({
  listenForBitcoinTxLedgerSigning: () => Promise.resolve(),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
  useCurrentNetworkId: () => 'mainnet',
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useAppRequestedNetworkId: () => undefined,
}));
vi.mock('@app/store/ui/ui.hooks', () => ({
  useHasSwitchedAccounts: () => ({ hasSwitched: false }),
}));
vi.mock('../../account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'aabbccdd', accountIndex: 0 }),
}));
vi.mock('./bitcoin-keychain', () => ({
  useBitcoinSoftwareSignerLookup: () => () => () => undefined,
}));
vi.mock('./native-segwit-account.hooks', () => ({}));
vi.mock('./taproot-account.hooks', () => ({}));

let storedUnlockId: string;

beforeEach(async () => {
  vi.stubGlobal('chrome', {
    storage: {
      onChanged: { addListener: () => undefined },
      local: {
        get: () => Promise.resolve({ 'persist:root': storedRoot() }),
      },
      session: { get: () => Promise.resolve({ walletUnlockId: storedUnlockId }) },
    },
  });
  await openStoredWallet();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(['software', 'ledger'])(
  'what a %s wallet signs is known to belong to the unlock and the account it was signed in',
  async type => {
    wallet.type = type;
    const tx = new btc.Transaction();
    const witnessUtxo = { script: PAYMENT.script, amount: 10_000n };
    tx.addInput({ txid: 'aa'.repeat(32), index: type.length, witnessUtxo });
    tx.addOutput({ script: PAYMENT.script, amount: 9_000n });
    storedUnlockId = `the unlock of ${type}`;
    keepUnlockId(storedUnlockId);
    const { result } = renderHook(() => useSignBitcoinTx());
    await result.current(tx.toPSBT(), []);
    keepUnlockId('a later unlock');
    tx.sign(KEY);
    tx.finalize();
    const signed = hex.encode(tx.extract());
    expect(unlockIdOf(signed)).toBe(`the unlock of ${type}`);
    expect(signedForIn(signed)).toEqual({
      accountId: 'aabbccdd:0',
      isAccountNamedByRequest: false,
      networkId: 'mainnet',
      isNetworkNamedBySite: false,
    });
  }
);
