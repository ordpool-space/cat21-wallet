import { createMoney } from '@leather.io/utils';

import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS as payment,
  TEST_ACCOUNT_1_TAPROOT_ADDRESS as taproot,
} from '../mocks/mocks';
import { calculateMaxSpend } from './calculate-max-spend';
import { determineUtxosForSpend, determineUtxosForSpendAll } from './coin-selection';
import { type InputData, filterUneconomicalUtxos, getSizeInfo } from './coin-selection.utils';

/**
 * A coin takes part in a send when it is worth more than its own input costs,
 * whatever other coins there are. The maximum and the transaction that sends
 * everything are the same calculation: where one is zero, the other is refused.
 */

function coin(txid: string, value: number, address: string = payment): InputData {
  return { txid, value, address };
}

function coins(count: number, txid: (index: number) => string, value: number): InputData[] {
  return Array.from({ length: count }, (_, index) => coin(txid(index), value));
}

function values(utxos: InputData[]): number[] {
  return utxos.map(({ value }) => value);
}

function total(utxos: InputData[]): number {
  return values(utxos).reduce((sum, value) => sum + value, 0);
}

function maxOver(utxos: InputData[], feeRate: number, recipient: string = payment) {
  const { amount, spendAllFee, spendableBitcoin } = calculateMaxSpend({
    recipient,
    utxos,
    feeRate,
  });
  return {
    sats: amount.amount.toNumber(),
    fee: spendAllFee,
    satsFromBtc: spendableBitcoin.shiftedBy(8).toNumber(),
  };
}

function sendAll(utxos: InputData[], feeRate: number, sats: number, recipient: string = payment) {
  return determineUtxosForSpendAll({
    utxos,
    feeRate,
    recipients: [{ address: recipient, amount: createMoney(sats, 'BTC') }],
  });
}

function send(utxos: InputData[], feeRate: number, sats: number) {
  return determineUtxosForSpend({
    utxos,
    feeRate,
    recipients: [{ address: payment, amount: createMoney(sats, 'BTC') }],
  });
}

const none = { sats: 0, fee: 0, satsFromBtc: 0 };

describe('a coin is judged by the fee of its own input', () => {
  test.each([
    { kind: 'P2WPKH', address: payment, inputVBytes: 68 },
    { kind: 'P2TR', address: taproot, inputVBytes: 57.5 },
  ])('$kind: $inputVBytes vbytes', ({ address, inputVBytes }) => {
    function sizeOf(count: number) {
      const utxos = Array.from({ length: count }, () => coin('a', 1, address));
      return getSizeInfo({ utxos, recipients: [] }).txVBytes;
    }
    // Over four inputs no part of a vbyte is left to round.
    expect(sizeOf(8) - sizeOf(4)).toBe(4 * inputVBytes);

    const cost = inputVBytes * 10;
    const kept = filterUneconomicalUtxos({
      utxos: [coin('a', cost, address), coin('b', cost + 1, address)],
      feeRate: 10,
      recipients: [],
    });
    expect(values(kept)).toEqual([cost + 1]);
  });

  test('small coins do not decide about a large one', () => {
    const utxos = [coin('large', 100_000), ...coins(14, index => `small-${index}`, 500)];
    const max = maxOver(utxos, 100);
    expect(max).toEqual({ sats: 89_000, fee: 11_000, satsFromBtc: 89_000 });
    expect(values(sendAll(utxos, 100, max.sats).inputs)).toEqual([100_000]);
    expect(values(send(utxos, 100, 50_000).inputs)).toEqual([100_000]);
  });

  test('a large coin does not carry the small ones of its transaction', () => {
    const utxos = [coin('one', 1_000_000), ...coins(10, () => 'one', 546)];
    const max = maxOver(utxos, 100);
    expect(max).toEqual({ sats: 989_000, fee: 11_000, satsFromBtc: 989_000 });
    expect(values(sendAll(utxos, 100, max.sats).inputs)).toEqual([1_000_000]);
  });

  test('small coins do not take out the large one of their transaction', () => {
    const utxos = [
      coin('one', 100_000),
      ...coins(20, () => 'one', 546),
      coin('another', 1_000_000),
    ];
    const max = maxOver(utxos, 100);
    const { inputs, fee } = sendAll(utxos, 100, max.sats);
    expect(values(inputs)).toEqual([100_000, 1_000_000]);
    expect(max.sats + fee.amount.toNumber()).toBe(1_100_000);
  });
});

describe('the coins together pay for the transaction', () => {
  test.each([
    { value: 10_000, feeRate: 100 },
    { value: 1_000, feeRate: 10 },
  ])('one coin of $value sats at $feeRate sat/vB does not', ({ value, feeRate }) => {
    const utxos = [coin('a', value)];
    // The coin is worth its own input, so the total is what refuses it.
    expect(filterUneconomicalUtxos({ utxos, feeRate, recipients: [] })).toHaveLength(1);
    expect(maxOver(utxos, feeRate)).toEqual(none);
    expect(() => sendAll(utxos, feeRate, 546)).toThrow('InsufficientFunds');
    expect(() => send(utxos, feeRate, 546)).toThrow('InsufficientFunds');
  });

  test.each([
    { kind: 'P2WPKH', recipient: payment, smallest: 294 },
    { kind: 'P2TR', recipient: taproot, smallest: 330 },
    {
      kind: 'P2WSH',
      recipient: 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3',
      smallest: 330,
    },
    { kind: 'P2PKH', recipient: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', smallest: 546 },
    { kind: 'P2SH', recipient: '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', smallest: 546 },
  ])('$kind gets $smallest sats or nothing is sent', ({ recipient, smallest }) => {
    const { fee } = maxOver([coin('a', 100_000)], 5, recipient);

    const enough = [coin('a', fee + smallest)];
    expect(maxOver(enough, 5, recipient)).toEqual({ sats: smallest, fee, satsFromBtc: smallest });
    const { outputs } = sendAll(enough, 5, smallest, recipient);
    expect(outputs).toEqual([{ address: recipient, value: BigInt(smallest) }]);

    const tooLittle = [coin('a', fee + smallest - 1)];
    expect(maxOver(tooLittle, 5, recipient)).toEqual(none);
    expect(() => sendAll(tooLittle, 5, smallest, recipient)).toThrow('InsufficientFunds');

    // Coins that would pay do not make an output below the limit.
    const plenty = [coin('a', 100_000)];
    expect(() => sendAll(plenty, 5, smallest - 1, recipient)).toThrow('InsufficientFunds');
    expect(() => sendAll(plenty, 5, 0, recipient)).toThrow('InsufficientFunds');
  });
});

describe('two recipients, each with an output that a node relays', () => {
  const smallest = { [payment]: 294, [taproot]: 330 };
  function sendAllToBoth(utxos: InputData[], sats: Record<string, number>, order: string[]) {
    return determineUtxosForSpendAll({
      utxos,
      feeRate: 5,
      recipients: order.map(address => ({ address, amount: createMoney(sats[address], 'BTC') })),
    });
  }

  test.each([
    { first: 'P2WPKH', order: [payment, taproot] },
    { first: 'P2TR', order: [taproot, payment] },
  ])('$first first', ({ order }) => {
    const plenty = [coin('a', 100_000)];
    const fee = sendAllToBoth(plenty, smallest, order).fee.amount.toNumber();

    const enough = [coin('a', fee + 294 + 330)];
    const { outputs } = sendAllToBoth(enough, smallest, order);
    expect(outputs).toEqual(order.map(address => ({ address, value: BigInt(smallest[address]) })));

    // The coins pay for both outputs, not for one of them.
    const tooLittle = [coin('a', fee + 294 + 330 - 1)];
    expect(() => sendAllToBoth(tooLittle, smallest, order)).toThrow('InsufficientFunds');

    // Neither recipient makes up for the other.
    for (const short of order) {
      const sats = { [payment]: 50_000, [taproot]: 40_000, [short]: smallest[short] - 1 };
      expect(() => sendAllToBoth(plenty, sats, order)).toThrow('InsufficientFunds');
    }
  });
});

test('the maximum is the amount sent, or zero where nothing can be sent', () => {
  const sets = [
    [600],
    [1_000],
    [2_000, 700],
    [5_000, 5_000, 546],
    [12_000, 600, 600, 600],
    [100_000, 20_000, 546, 546],
  ].map(sats => sats.map((value, index) => coin(index % 2 ? 'even' : 'odd', value)));
  const outcomes = { sent: 0, refused: 0 };

  for (const utxos of sets) {
    for (const feeRate of [0.1, 1, 2.5, 7.013, 10, 30, 100, 400]) {
      const max = maxOver(utxos, feeRate);
      if (max.sats === 0) {
        expect(max).toEqual(none);
        expect(() => sendAll(utxos, feeRate, 546)).toThrow('InsufficientFunds');
        outcomes.refused++;
        continue;
      }
      const { inputs, outputs, fee } = sendAll(utxos, feeRate, max.sats);
      expect(outputs).toEqual([{ address: payment, value: BigInt(max.sats) }]);
      expect(fee.amount.toNumber()).toBe(max.fee);
      expect(total(inputs)).toBe(max.sats + max.fee);
      expect(max.satsFromBtc).toBe(max.sats);
      outcomes.sent++;
    }
  }
  // Both outcomes are among the cases.
  expect(outcomes.sent).toBeGreaterThan(10);
  expect(outcomes.refused).toBeGreaterThan(10);
});
