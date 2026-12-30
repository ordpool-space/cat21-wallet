import { renderToStaticMarkup } from 'react-dom/server';

import { hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { describe, expect, it, vi } from 'vitest';

import { decodeBitcoinTx } from '@leather.io/bitcoin';
import type { OwnedUtxo } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { calculateMaxBitcoinSpend } from '@app/common/transactions/bitcoin/fees/calculate-max-bitcoin-spend';
import { useGenerateUnsignedBitcoinTx } from '@app/common/transactions/bitcoin/use-generate-bitcoin-tx';
import { useBitcoinCustomFee } from '@app/components/bitcoin-custom-fee/hooks/use-bitcoin-custom-fee';
import { BitcoinFeesLoader } from '@app/features/fee-editor/bitcoin/bitcoin-fees-loader';

import { coin, paymentAddress } from './plain-send-coins.fixtures';
import { usePlainSendFeeQuotes } from './plain-send-fees';

/**
 * The fee every plain-send screen shows is the fee the transaction pays: the
 * sum of its inputs minus the sum of its outputs. The transaction is built by
 * the send form's and `sendTransfer`'s own builder at the shown rate, with the
 * real coin selection; the keychain, the fee rates, the coins and the price are
 * mocked at the boundary. Rendered to markup, without a DOM: the signing
 * libraries do not load in jsdom.
 */

const RECIPIENT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const RATES = { low: 0.861, standard: 1.812, high: 3.012 };

const mocks = vi.hoisted(() => {
  const coins: { spendable: unknown[] } = { spendable: [] };
  return coins;
});

vi.mock('@app/query/bitcoin/fees/bitcoin-fee-rates.hooks', () => ({
  useBitcoinFeeRates: () => ({
    data: {
      low: { rate: RATES.low },
      standard: { rate: RATES.standard },
      high: { rate: RATES.high },
    },
    isError: false,
    isFetchedAfterMount: true,
    fetchStatus: 'idle',
    dataUpdatedAt: Date.now(),
  }),
}));
vi.mock('./use-plain-send-coins', () => ({
  usePlainSendCoins: () => ({ spendable: mocks.spendable, status: 'ready' }),
}));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => null,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-keychain', async () => {
  const { NETWORK } = await import('@scure/btc-signer');
  return { useBitcoinScureLibNetworkConfig: () => NETWORK };
});
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', async () => {
  const { paymentAddress: address } = await import('./plain-send-coins.fixtures');
  return { useCurrentAccountNativeSegwitIndexZeroPayer: () => ({ address }) };
});
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-payer', () => ({
  useBitcoinPayerFromInput: () => () => ({
    paymentType: 'p2wpkh',
    keyOrigin: "deadbeef/84'/0'/0'/0/0",
    payment: { script: new Uint8Array([0, 20, ...new Uint8Array(20).fill(7)]) },
  }),
}));

/** What a hook answers in a first render. */
function answerOf<T>(useAnswer: () => T): T {
  const answers: T[] = [];
  function Probe() {
    answers.push(useAnswer());
    return null;
  }
  renderToStaticMarkup(<Probe />);
  const [answer] = answers;
  return answer;
}

/** What the transaction built at `feeRate` pays: its inputs minus its outputs, in sats. */
function paidFee(utxos: OwnedUtxo[], amountSats: number, feeRate: number, isSendingMax = false) {
  const generateTx = answerOf(() => useGenerateUnsignedBitcoinTx({ throwError: true }));
  const amount = createMoney(amountSats, 'BTC');
  const built = generateTx(
    { amount, recipients: [{ address: RECIPIENT, amount }] },
    feeRate,
    [...utxos],
    isSendingMax
  );
  if (!built) throw new Error('No transaction');
  const tx = btc.Transaction.fromRaw(hexToBytes(built.hex));
  const inputSats = built.inputs.reduce((total, input) => total + input.value, 0);
  let outputSats = 0;
  for (let i = 0; i < tx.outputsLength; i++) outputSats += Number(tx.getOutput(i).amount);
  expect(tx.inputsLength).toBe(built.inputs.length);
  const fee = inputSats - outputSats;
  // The number the review page and the request window show.
  expect(built.fee).toBe(fee);
  // The review page reads the amount from the first output of the transaction.
  const [paid] = decodeBitcoinTx(built.hex).outputs;
  expect([Number(paid.amount), btc.Address().encode(btc.OutScript.decode(paid.script))]).toEqual([
    amountSats,
    RECIPIENT,
  ]);
  return { fee, outputs: tx.outputsLength, droppedChange: built.droppedChange };
}

/** The three fees the send form lists, by option. */
function listedFees(utxos: OwnedUtxo[], amountSats: number, isSendingMax = false) {
  const recipients = [{ address: RECIPIENT, amount: createMoney(amountSats, 'BTC') }];
  const { quotes } = answerOf(() =>
    usePlainSendFeeQuotes({ recipients, utxos, isSendingMax, enabled: true })
  );
  if (!quotes) throw new Error('No quotes');
  return {
    low: quotes.low?.value.amount.toNumber(),
    standard: quotes.standard?.value.amount.toNumber(),
    high: quotes.high?.value.amount.toNumber(),
  };
}

/** The fee under the custom rate field of the send form. */
function customFee(utxos: OwnedUtxo[], amountSats: number, feeRate: number) {
  mocks.spendable = utxos;
  const recipients = [{ address: RECIPIENT, amount: createMoney(amountSats, 'BTC') }];
  const feeAt = answerOf(() => useBitcoinCustomFee({ isSendingMax: false, recipients }));
  return feeAt(feeRate)?.fee;
}

/** The fees of a site's `sendTransfer` request: its options and a custom rate. */
function siteRequestFees(utxos: OwnedUtxo[], amountSats: number, feeRate: number) {
  const recipients = [{ address: RECIPIENT, amount: createMoney(amountSats, 'BTC') }];
  const shown: Record<string, number> = {};
  renderToStaticMarkup(
    <BitcoinFeesLoader
      keepsLastRates={false}
      account={{ account: {} } as never}
      recipients={recipients}
      utxos={utxos}
    >
      {({ fees, getCustomFee }) => {
        shown.low = fees.slow.txFee?.amount.toNumber() ?? 0;
        shown.standard = fees.standard.txFee?.amount.toNumber() ?? 0;
        shown.high = fees.fast.txFee?.amount.toNumber() ?? 0;
        shown.custom = getCustomFee(feeRate).txFee?.amount.toNumber() ?? 0;
        return null;
      }}
    </BitcoinFeesLoader>
  );
  return shown;
}

const oneCoin = [coin('1', paymentAddress, 100_000)];
const twoCoins = [coin('1', paymentAddress, 60_000), coin('2', paymentAddress, 40_000)];

describe.each([
  { name: 'one coin', utxos: oneCoin },
  { name: 'two coins', utxos: twoCoins },
])('the fee shown is the fee paid, over $name', ({ utxos }) => {
  // From no change output at any rate to one at every rate.
  it.each([99_300, 99_200, 99_000, 98_000, 70_000])('sending %i sats', amountSats => {
    const shown: Record<string, number | undefined>[] = [];
    const paid: Record<string, number>[] = [];
    const paidAt = {
      low: paidFee(utxos, amountSats, RATES.low).fee,
      standard: paidFee(utxos, amountSats, RATES.standard).fee,
      high: paidFee(utxos, amountSats, RATES.high).fee,
    };
    const custom = paidFee(utxos, amountSats, 2.5).fee;

    shown.push(listedFees(utxos, amountSats));
    paid.push(paidAt);
    shown.push({ custom: customFee(utxos, amountSats, 2.5) });
    paid.push({ custom });
    shown.push(siteRequestFees(utxos, amountSats, 2.5));
    paid.push({ ...paidAt, custom });

    expect(shown).toEqual(paid);
  });
});

describe('the amounts above reach both kinds of transaction', () => {
  it('99 300 sats leave no change output at the high rate, 70 000 sats leave one', () => {
    expect(paidFee(oneCoin, 99_300, RATES.high).outputs).toBe(1);
    expect(paidFee(oneCoin, 70_000, RATES.high).outputs).toBe(2);
  });
});

describe('the change that is part of the fee', () => {
  it.each([
    { left: 0, dropped: 0, outputs: 1 },
    { left: 1, dropped: 1, outputs: 1 },
    { left: 293, dropped: 293, outputs: 1 },
    { left: 294, dropped: 0, outputs: 2 },
  ])('$left sats left after the fee at the rate: $dropped', ({ left, dropped, outputs }) => {
    const atRate = paidFee(oneCoin, 70_000, 2.5).fee;
    expect(paidFee(oneCoin, 100_000 - atRate - left, 2.5)).toEqual({
      fee: atRate + dropped,
      outputs,
      droppedChange: dropped,
    });
  });
});

describe('send max', () => {
  // The amount is computed again for the option chosen (`useBtcChooseFee`).
  it.each(['low', 'standard', 'high'] as const)(
    'the fee shown for the %s option is the fee paid at it',
    option => {
      for (const utxos of [oneCoin, twoCoins]) {
        const feeRate = RATES[option];
        const formAmount = calculateMaxBitcoinSpend({
          address: RECIPIENT,
          utxos,
          feeRate: RATES.standard,
        }).amount.amount.toNumber();
        const sentAmount = calculateMaxBitcoinSpend({
          address: RECIPIENT,
          utxos,
          feeRate,
        }).amount.amount.toNumber();
        const { fee, outputs, droppedChange } = paidFee(utxos, sentAmount, feeRate, true);
        expect(outputs).toBe(1);
        expect(droppedChange).toBe(0);
        // The amount in the form is another one, so only the transaction tells what is sent.
        expect(sentAmount === formAmount).toBe(option === 'standard');
        expect(listedFees(utxos, formAmount, true)[option]).toBe(fee);
        expect(sentAmount + fee).toBe(100_000);
      }
    }
  );

  it.each([
    {
      name: 'a large coin and small ones',
      sats: [100_000, 500, 500, 500],
      feeRate: 100,
      max: 89_000,
    },
    { name: 'a coin that pays its input only', sats: [1_000], feeRate: 10, max: 0 },
    { name: 'a rest below the smallest output', sats: [1_393], feeRate: 10, max: 0 },
    { name: 'a rest of the smallest output', sats: [1_394], feeRate: 10, max: 294 },
  ])('$name: the maximum is what is sent, $max sats', ({ sats, feeRate, max }) => {
    const utxos = sats.map((value, index) => coin(String(index + 1), paymentAddress, value));
    const { amount, spendAllFee } = calculateMaxBitcoinSpend({
      address: RECIPIENT,
      utxos,
      feeRate,
    });
    expect(amount.amount.toNumber()).toBe(max);
    if (max === 0) {
      expect(spendAllFee).toBe(0);
      expect(() => paidFee(utxos, 546, feeRate, true)).toThrow('InsufficientFunds');
      return;
    }
    expect(paidFee(utxos, max, feeRate, true)).toEqual({
      fee: spendAllFee,
      outputs: 1,
      droppedChange: 0,
    });
  });
});
