import { renderToStaticMarkup } from 'react-dom/server';

import { hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { logger } from '@shared/logger';

import { coin, paymentAddress } from '@app/features/plain-send-coins/plain-send-coins.fixtures';

import { useGenerateUnsignedBitcoinTx } from './use-generate-bitcoin-tx';

/* What a send leaves in the log, which is kept in the storage and which "Copy diagnostics to
   clipboard" copies. The transaction is built with the real coin selection; only the keychain
   is mocked. Rendered without a DOM: the signing libraries do not load in jsdom. */

vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-keychain', async () => {
  const { NETWORK } = await import('@scure/btc-signer');
  return { useBitcoinScureLibNetworkConfig: () => NETWORK };
});
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', async () => {
  const { paymentAddress: address } = await import(
    '@app/features/plain-send-coins/plain-send-coins.fixtures'
  );
  return { useCurrentAccountNativeSegwitIndexZeroPayer: () => ({ address }) };
});
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-payer', () => ({
  useBitcoinPayerFromInput: () => () => ({
    paymentType: 'p2wpkh',
    keyOrigin: "deadbeef/84'/0'/0'/0/0",
    payment: { script: new Uint8Array([0, 20, ...new Uint8Array(20).fill(7)]) },
  }),
}));

const recipient = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const logged = (['debug', 'info', 'warn', 'error'] as const).map(level =>
  vi.spyOn(logger, level).mockImplementation(() => undefined)
);

/** The transaction a send of `sats` builds, from two coins of the account. */
function build({ sats, isSendingMax }: { sats: number; isSendingMax: boolean }) {
  const built: ReturnType<ReturnType<typeof useGenerateUnsignedBitcoinTx>>[] = [];
  function Send() {
    const amount = createMoney(sats, 'BTC');
    const utxos = [coin('1', paymentAddress, 60_000), coin('2', paymentAddress, 40_000)];
    const generate = useGenerateUnsignedBitcoinTx({ throwError: true });
    built.push(
      generate({ amount, recipients: [{ address: recipient, amount }] }, 2, utxos, isSendingMax)
    );
    return null;
  }
  renderToStaticMarkup(<Send />);
  return btc.Transaction.fromRaw(hexToBytes(built[0]?.hex ?? ''));
}

beforeEach(() => {
  logged.forEach(level => level.mockClear());
});

describe('the log of a send', () => {
  it.each([
    { name: 'with change', send: { sats: 70_000, isSendingMax: false }, inputs: 2, outputs: 2 },
    { name: 'of everything', send: { sats: 99_000, isSendingMax: true }, inputs: 2, outputs: 1 },
  ])('names how many coins and outputs, no amount and no address: $name', values => {
    const { send, inputs, outputs } = values;
    const tx = build(send);
    expect([tx.inputsLength, tx.outputsLength]).toEqual([inputs, outputs]);
    expect(logged.flatMap(level => level.mock.calls)).toEqual([
      ['Coin selection', { inputs, outputs }],
    ]);
  });
});
