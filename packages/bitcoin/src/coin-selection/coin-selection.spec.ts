import { BTC_P2WPKH_DUST_AMOUNT } from '@leather.io/constants';
import { createMoney, createNullArrayOfLength, sumNumbers } from '@leather.io/utils';

import {
  invalidAddress,
  legacyAddress,
  recipientAddress,
  segwitAddress,
  taprootAddress,
} from '../mocks/mocks';
import { isBitcoinAddress } from '../validation/bitcoin-address';
import { calculateMaxSpend } from './calculate-max-spend';
import { determineUtxosForSpend, determineUtxosForSpendAll } from './coin-selection';
import { generateMockTaprootTransactions, generateMockTransactions } from './coin-selection.mocks';
import { filterUneconomicalUtxos, getSizeInfo } from './coin-selection.utils';

const demoUtxos = [
  { txid: 'a1', value: 8200, address: recipientAddress },
  { txid: 'a2', value: 8490, address: recipientAddress },
  { txid: 'a3', value: 8790, address: recipientAddress },
  { txid: 'a4', value: 19, address: recipientAddress },
  { txid: 'a5', value: 2000, address: recipientAddress },
  { txid: 'a6', value: 2340, address: recipientAddress },
  { txid: 'a7', value: 1230, address: recipientAddress },
  { txid: 'a8', value: 120, address: recipientAddress },
  { txid: 'a9', value: 8, address: recipientAddress },
  { txid: 'a10', value: 1002, address: recipientAddress },
  { txid: 'a11', value: 1382, address: recipientAddress },
  { txid: 'a12', value: 1400, address: recipientAddress },
  { txid: 'a13', value: 909, address: recipientAddress },
];

function generate10kSpendWithDummyUtxoSet(recipient: string) {
  if (!isBitcoinAddress(recipient)) {
    throw new Error('Invalid Bitcoin address');
  }
  return determineUtxosForSpend({
    utxos: demoUtxos,
    feeRate: 20,
    recipients: [{ address: recipient, amount: createMoney(10_000, 'BTC') }],
  });
}

describe(determineUtxosForSpend.name, () => {
  /* HACK -- Cat21: `isFreedAgain` puts a coin behind all others, whatever its value. */
  test('spends a coin that came free again only when the others do not cover the send', () => {
    const freed = { txid: 'f1', value: 90_000, address: recipientAddress, isFreedAgain: true };
    const others = [
      { txid: 'o1', value: 30_000, address: recipientAddress },
      { txid: 'o2', value: 20_000, address: recipientAddress },
    ];
    function spentFor(sats: number) {
      const recipients = [{ address: recipientAddress, amount: createMoney(sats, 'BTC') }];
      const { inputs } = determineUtxosForSpend({
        utxos: [freed, ...others],
        recipients,
        feeRate: 1,
      });
      return inputs.map(({ txid }) => txid);
    }
    expect(spentFor(10_000)).toEqual(['o1']);
    expect(spentFor(40_000)).toEqual(['o1', 'o2']);
    expect(spentFor(60_000)).toEqual(['o1', 'o2', 'f1']);
  });

  /* HACK -- Cat21: Bitcoin Core counts an output as dust when its value is
     below the threshold (`IsDust`: value < GetDustThreshold), and 294 sats is
     the P2WPKH threshold, so change of exactly 294 sats is kept, not given to
     the miner. The fee is read from the same selection with a larger coin, so
     the coin below leaves exactly 294 sats of change. */
  describe('change at the P2WPKH dust threshold', () => {
    const amount = createMoney(40_000, 'BTC');
    const recipients = [{ address: recipientAddress, amount }];
    const probe = determineUtxosForSpend({
      utxos: [{ txid: 'd1', value: 100_000, address: recipientAddress }],
      recipients,
      feeRate: 1,
    });
    const fee = probe.fee.amount.toNumber();

    test('keeps change of exactly 294 sats', () => {
      const selection = determineUtxosForSpend({
        utxos: [
          { txid: 'd2', value: 40_000 + fee + BTC_P2WPKH_DUST_AMOUNT, address: recipientAddress },
        ],
        recipients,
        feeRate: 1,
      });
      expect(selection.outputs.map(output => output.value)).toEqual([
        40_000n,
        BigInt(BTC_P2WPKH_DUST_AMOUNT),
      ]);
    });

    test('drops change of 293 sats, below the threshold', () => {
      const selection = determineUtxosForSpend({
        utxos: [
          {
            txid: 'd3',
            value: 40_000 + fee + BTC_P2WPKH_DUST_AMOUNT - 1,
            address: recipientAddress,
          },
        ],
        recipients,
        feeRate: 1,
      });
      expect(selection.outputs.map(output => output.value)).toEqual([40_000n]);
    });
  });

  /* HACK -- Cat21: the fee is what the inputs leave over (inputs minus outputs), so
     it names what the transaction pays with and without a change output. */
  describe('the fee is what the inputs leave over', () => {
    const amountSats = 40_000;
    const recipients = [{ address: recipientAddress, amount: createMoney(amountSats, 'BTC') }];

    function leftOver(selection: ReturnType<typeof determineUtxosForSpend>) {
      const inputSats = selection.inputs.reduce((total, utxo) => total + utxo.value, 0);
      const outputSats = selection.outputs.reduce((total, o) => total + Number(o.value), 0);
      return inputSats - outputSats;
    }

    /** `count` coins that together hold `total` sats, all of them needed for the amount. */
    function coinsOf(total: number, count: number) {
      const share = Math.floor(total / count);
      return Array.from({ length: count }, (_, i) => ({
        txid: `share${i}`,
        value: i === 0 ? total - share * (count - 1) : share,
        address: recipientAddress,
      }));
    }

    /** The size-based fee of a send of `amountSats` over `count` coins with a change output. */
    function feeAtRate(count: number, feeRate: number) {
      const utxos = coinsOf(amountSats * 2, count);
      return Math.ceil(getSizeInfo({ utxos, recipients }).txVBytes * feeRate);
    }

    // 1 sat/vB over one and over three native segwit inputs, with two outputs: 141 and 277 sats.
    test.each([
      { inputs: 1, left: 0, fee: 141, change: [] },
      { inputs: 1, left: 1, fee: 142, change: [] },
      { inputs: 1, left: 293, fee: 434, change: [] },
      { inputs: 1, left: 294, fee: 141, change: [294n] },
      { inputs: 1, left: 295, fee: 141, change: [295n] },
      { inputs: 3, left: 0, fee: 277, change: [] },
      { inputs: 3, left: 1, fee: 278, change: [] },
      { inputs: 3, left: 293, fee: 570, change: [] },
      { inputs: 3, left: 294, fee: 277, change: [294n] },
      { inputs: 3, left: 295, fee: 277, change: [295n] },
    ])(
      '$inputs input(s), $left sats left after the fee at the rate: fee $fee',
      ({ inputs, left, fee, change }) => {
        const total = amountSats + feeAtRate(inputs, 1) + left;
        const selection = determineUtxosForSpend({
          utxos: coinsOf(total, inputs),
          recipients,
          feeRate: 1,
        });
        expect(selection.inputs).toHaveLength(inputs);
        expect(selection.outputs.map(o => o.value)).toEqual([BigInt(amountSats), ...change]);
        expect(selection.fee.amount.toNumber()).toBe(fee);
        expect(leftOver(selection)).toBe(fee);
      }
    );

    // Change goes to a native segwit address, whose dust threshold is 294 sats, whoever is paid.
    test.each([
      { type: 'P2WPKH', address: recipientAddress },
      { type: 'P2TR', address: taprootAddress },
      { type: 'P2WSH', address: 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3' },
      { type: 'P2SH', address: '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy' },
      { type: 'P2PKH', address: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2' },
    ])('names the change that becomes no output, paying a $type address', ({ address }) => {
      const paying = [{ address, amount: createMoney(amountSats, 'BTC') }];
      const atRate = getSizeInfo({ utxos: coinsOf(80_000, 1), recipients: paying }).txVBytes;
      const dropped = [0, 1, 293, 294, 295].map(left => {
        const { droppedChange, outputs, fee } = determineUtxosForSpend({
          utxos: coinsOf(amountSats + Math.ceil(atRate) + left, 1),
          recipients: paying,
          feeRate: 1,
        });
        expect(fee.amount.toNumber()).toBe(Math.ceil(atRate) + droppedChange.amount.toNumber());
        return [droppedChange.amount.toNumber(), outputs.length];
      });
      expect(dropped).toEqual([
        [0, 1],
        [1, 1],
        [293, 1],
        [0, 2],
        [0, 2],
      ]);
    });

    test('for every amount around the dust threshold, at several rates, over one to five coins', () => {
      let withChange = 0;
      let withoutChange = 0;
      for (const count of [1, 2, 3, 5]) {
        for (const feeRate of [0.1, 0.861, 1, 3.012, 17.5, 60]) {
          for (let left = 0; left <= 600; left++) {
            const total = amountSats + feeAtRate(count, feeRate) + left;
            const selection = determineUtxosForSpend({
              utxos: coinsOf(total, count),
              recipients,
              feeRate,
            });
            expect(selection.fee.amount.toNumber()).toBe(leftOver(selection));
            expect(selection.fee.amount.toNumber()).toBeGreaterThanOrEqual(
              feeAtRate(selection.inputs.length, feeRate)
            );
            if (selection.outputs.length === 2) withChange++;
            else withoutChange++;
          }
        }
      }
      // Both sides of the threshold were reached.
      expect(withChange).toBeGreaterThan(0);
      expect(withoutChange).toBeGreaterThan(0);
    });
  });

  describe('Estimated size', () => {
    test('that Native Segwit, 1 input 2 outputs weighs 140 vBytes', () => {
      const estimation = determineUtxosForSpend({
        utxos: [{ txid: 'b1', value: 50_000, address: recipientAddress }],
        recipients: [
          {
            address: recipientAddress,
            amount: createMoney(40_000, 'BTC'),
          },
        ],
        feeRate: 20,
      });
      expect(estimation.txVBytes).toBeGreaterThan(140);
      expect(estimation.txVBytes).toBeLessThan(142);
    });

    test('that Native Segwit, 2 input 2 outputs weighs 200vBytes', () => {
      const estimation = determineUtxosForSpend({
        utxos: [
          { txid: 'c1', value: 50_000, address: recipientAddress },
          { txid: 'c2', value: 50_000, address: recipientAddress },
        ],
        recipients: [
          {
            address: recipientAddress,
            amount: createMoney(60_000, 'BTC'),
          },
        ],
        feeRate: 20,
      });
      expect(estimation.txVBytes).toBe(209);
    });

    test('that Native Segwit, 10 input 2 outputs weighs 200vBytes', () => {
      const estimation = determineUtxosForSpend({
        utxos: [
          { txid: 'd1', value: 20_000, address: recipientAddress },
          { txid: 'd2', value: 20_000, address: recipientAddress },
          { txid: 'd3', value: 10_000, address: recipientAddress },
          { txid: 'd4', value: 10_000, address: recipientAddress },
          { txid: 'd5', value: 10_000, address: recipientAddress },
          { txid: 'd6', value: 10_000, address: recipientAddress },
          { txid: 'd7', value: 10_000, address: recipientAddress },
          { txid: 'd8', value: 10_000, address: recipientAddress },
          { txid: 'd9', value: 10_000, address: recipientAddress },
          { txid: 'd10', value: 10_000, address: recipientAddress },
        ],
        recipients: [
          {
            address: recipientAddress,
            amount: createMoney(100_000, 'BTC'),
          },
        ],
        feeRate: 20,
      });
      expect(estimation.txVBytes).toBe(753);
    });
  });

  describe('sorting algorithm', () => {
    test('that it filters out dust utxos', () => {
      const result = generate10kSpendWithDummyUtxoSet(recipientAddress);
      const hasDust = result.filteredUtxos.some(utxo => utxo.value <= BTC_P2WPKH_DUST_AMOUNT);
      expect(hasDust).toBeFalsy();
    });

    test('that it sorts utxos in decending order', () => {
      const result = generate10kSpendWithDummyUtxoSet(recipientAddress);
      result.inputs.forEach((u, i) => {
        const nextUtxo = result.inputs[i + 1];
        if (!nextUtxo) return;
        expect(u.value >= nextUtxo.value).toEqual(true);
      });
    });
  });

  test('that it accepts a wrapped segwit address', () =>
    expect(() => generate10kSpendWithDummyUtxoSet(segwitAddress)).not.toThrowError());

  test('that it accepts a legacy addresses', () =>
    expect(() => generate10kSpendWithDummyUtxoSet(legacyAddress)).not.toThrowError());

  test('that it throws an error with non-legit address', () => {
    expect(() => generate10kSpendWithDummyUtxoSet(invalidAddress)).toThrowError();
  });

  test('that given a set of utxos, legacy is more expensive', () => {
    const legacy = generate10kSpendWithDummyUtxoSet(legacyAddress);
    const segwit = generate10kSpendWithDummyUtxoSet(segwitAddress);
    expect(legacy.fee.amount.isGreaterThan(segwit.fee.amount)).toBeTruthy();
  });

  test('that given a set of utxos, wrapped segwit is more expensive than native', () => {
    const segwit = generate10kSpendWithDummyUtxoSet(segwitAddress);
    const native = generate10kSpendWithDummyUtxoSet(recipientAddress);
    expect(segwit.fee.amount.isGreaterThan(native.fee.amount)).toBeTruthy();
  });

  test('that given a set of utxos, taproot is more expensive than native segwit', () => {
    // Non-obvious behaviour.
    // P2TR outputs = 34 vBytes
    // P2WPKH outputs = 22 vBytes
    const native = generate10kSpendWithDummyUtxoSet(recipientAddress);
    const taproot = generate10kSpendWithDummyUtxoSet(taprootAddress);
    expect(taproot.fee.amount.isGreaterThan(native.fee.amount)).toBeTruthy();
  });

  test('against a random set of generated utxos', () => {
    const testData = createNullArrayOfLength(50).map((_, i) => ({
      txid: `rnd${i}`,
      value: Math.ceil(Math.random() * 10000),
      address: recipientAddress,
    }));
    const amount = 29123n;
    const result = determineUtxosForSpend({
      utxos: testData,
      recipients: [
        {
          address: recipientAddress,
          amount: createMoney(Number(amount), 'BTC'),
        },
      ],
      feeRate: 3,
    });
    expect(result.outputs[0].value).toEqual(29123n);

    expect(result.outputs[1].value.toString()).toEqual(
      sumNumbers(result.inputs.map(i => i.value))
        .minus(result.fee.amount)
        .minus(amount.toString())
        .toString()
    );
  });

  test('that spending all economical spendable utxos does not result in dust utxos', () => {
    const feeRate = 3;
    const recipients = [
      {
        address: recipientAddress,
        amount: createMoney(1, 'BTC'),
      },
    ];
    const filteredUtxos = filterUneconomicalUtxos({
      utxos: demoUtxos.sort((a, b) => b.value - a.value),
      feeRate,
      recipients,
    });
    const amount = filteredUtxos.reduce((total, utxo) => total + utxo.value, 0) - 2259;
    recipients[0].amount = createMoney(amount, 'BTC');

    const result = determineUtxosForSpend({
      utxos: filteredUtxos,
      recipients: [
        {
          address: recipientAddress,
          amount: createMoney(amount, 'BTC'),
        },
      ],
      feeRate,
    });
    expect(result.inputs.length).toEqual(10);
    expect(result.outputs.length).toEqual(1);
    expect(result.fee.amount.isEqualTo(2259)).toBeTruthy();
  });

  test('that spending all utxos with sendMax does not result in dust utxos', () => {
    const utxos = [
      { txid: '123', value: 1000, address: recipientAddress },
      { txid: '1323', value: 2000, address: recipientAddress },
      { txid: '132355', value: 3000, address: recipientAddress },
    ];
    const recipients = [
      {
        address: recipientAddress,
        amount: createMoney(Number(1), 'BTC'),
      },
    ];
    const sizeInfo = getSizeInfo({
      utxos,
      isSendMax: true,
      recipients,
    });
    const feeRate = 3;
    const fee = Math.floor(sizeInfo.txVBytes * feeRate);
    const amount = utxos.reduce((total, utxo) => total + utxo.value, 0) - fee;
    recipients[0].amount = createMoney(amount, 'BTC');

    const result = determineUtxosForSpendAll({
      utxos: utxos,
      recipients,
      feeRate,
    });
    expect(result.inputs.length).toEqual(utxos.length);
    expect(result.outputs.length).toEqual(1);
    expect(result.fee.amount.isEqualTo(738)).toBeTruthy();
    expect(fee).toEqual(738);
  });

  test('that spending all taproot utxos with sendMax produces lower fee than native segwit', () => {
    const taprootUtxos = generateMockTaprootTransactions([1000, 2000, 3000]);
    const segwitUtxos = generateMockTransactions([1000, 2000, 3000]);
    const feeRate = 2;

    const taprootResult = determineUtxosForSpendAll({
      utxos: taprootUtxos,
      recipients: [{ address: recipientAddress, amount: createMoney(5000, 'BTC') }],
      feeRate,
    });
    const segwitResult = determineUtxosForSpendAll({
      utxos: segwitUtxos,
      recipients: [{ address: recipientAddress, amount: createMoney(5000, 'BTC') }],
      feeRate,
    });

    expect(taprootResult.inputs.length).toEqual(3);
    expect(taprootResult.outputs.length).toEqual(1);
    expect(taprootResult.fee.amount.isLessThan(segwitResult.fee.amount)).toBeTruthy();
    expect(taprootResult.size).toBeGreaterThan(200);
    expect(taprootResult.size).toBeLessThan(220);
  });
});

/* HACK -- Cat21: a send-max amount is computed for one rate (`calculateMaxSpend`); at
   that rate the fee and the amount together are the inputs. */
describe('send max', () => {
  test.each([0.1, 0.861, 1.812, 3.012, 17.5, 60])(
    'at %s sat/vB the fee is what the inputs leave over',
    feeRate => {
      for (const utxos of [
        generateMockTransactions([200_000]),
        generateMockTransactions([200_000, 60_000, 25_001]),
      ]) {
        const { amount } = calculateMaxSpend({ recipient: recipientAddress, utxos, feeRate });
        const { inputs, outputs, fee, droppedChange } = determineUtxosForSpendAll({
          utxos,
          recipients: [{ address: recipientAddress, amount }],
          feeRate,
        });
        expect(inputs).toHaveLength(utxos.length);
        expect(outputs).toHaveLength(1);
        const inputSats = inputs.reduce((total, utxo) => total + utxo.value, 0);
        expect(fee.amount.toNumber()).toBe(inputSats - Number(outputs[0].value));
        expect(droppedChange.amount.toNumber()).toBe(0);
      }
    }
  );

  test('the fee follows the rate asked for, whatever rate the amount was computed at', () => {
    const utxos = generateMockTransactions([200_000]);
    const { amount } = calculateMaxSpend({ recipient: recipientAddress, utxos, feeRate: 2 });
    const fees = [1, 2, 3].map(feeRate =>
      determineUtxosForSpendAll({
        utxos,
        recipients: [{ address: recipientAddress, amount }],
        feeRate,
      }).fee.amount.toNumber()
    );
    expect(fees).toEqual([110, 220, 330]);
  });
});

describe('mixed input types', () => {
  test('that spending from P2TR-only inputs produces correct fee estimation', () => {
    const taprootUtxos = generateMockTaprootTransactions([50_000]);
    const estimation = determineUtxosForSpend({
      utxos: taprootUtxos,
      recipients: [
        {
          address: recipientAddress,
          amount: createMoney(40_000, 'BTC'),
        },
      ],
      feeRate: 20,
    });
    expect(estimation.fee.amount.toNumber()).toBeGreaterThan(0);
    expect(estimation.inputs).toHaveLength(1);
    expect(estimation.txVBytes).toBeGreaterThanOrEqual(130);
    expect(estimation.txVBytes).toBeLessThan(155);
  });

  test('that spending from mixed P2WPKH + P2TR inputs uses correct vBytes', () => {
    const nativeSegwitUtxos = generateMockTransactions([30_000]);
    const taprootUtxos = generateMockTaprootTransactions([30_000]);
    const mixedUtxos = [...nativeSegwitUtxos, ...taprootUtxos];

    const estimation = determineUtxosForSpend({
      utxos: mixedUtxos,
      recipients: [
        {
          address: recipientAddress,
          amount: createMoney(50_000, 'BTC'),
        },
      ],
      feeRate: 20,
    });
    expect(estimation.inputs).toHaveLength(2);
    expect(estimation.fee.amount.toNumber()).toBeGreaterThan(0);
    expect(estimation.txVBytes).toBeGreaterThan(170);
    expect(estimation.txVBytes).toBeLessThan(210);
  });

  test('that spending all mixed P2WPKH + P2TR utxos includes inputs from both address types', () => {
    const nativeSegwitUtxos = generateMockTransactions([2000, 3000]);
    const taprootUtxos = generateMockTaprootTransactions([2000, 3000]);
    const allTaprootUtxos = generateMockTaprootTransactions([2000, 3000, 2000, 3000]);
    const mixedUtxos = [...nativeSegwitUtxos, ...taprootUtxos];
    const feeRate = 4;

    const mixedResult = determineUtxosForSpendAll({
      utxos: mixedUtxos,
      recipients: [{ address: recipientAddress, amount: createMoney(8000, 'BTC') }],
      feeRate,
    });
    const allTaprootResult = determineUtxosForSpendAll({
      utxos: allTaprootUtxos,
      recipients: [{ address: recipientAddress, amount: createMoney(8000, 'BTC') }],
      feeRate,
    });

    expect(mixedResult.inputs.length).toEqual(4);
    expect(mixedResult.outputs.length).toEqual(1);

    const hasSegwit = mixedResult.inputs.some(u => u.address.startsWith('tb1q'));
    const hasTaproot = mixedResult.inputs.some(u => u.address.startsWith('tb1p'));
    expect(hasSegwit).toBeTruthy();
    expect(hasTaproot).toBeTruthy();

    expect(mixedResult.size).toBeGreaterThan(280);
    expect(mixedResult.size).toBeLessThan(300);
    expect(mixedResult.fee.amount.isGreaterThan(allTaprootResult.fee.amount)).toBeTruthy();
  });

  test('that mixed P2WPKH + P2TR inputs are sorted by value descending', () => {
    const nativeSegwitUtxos = generateMockTransactions([15_000, 40_000]);
    const taprootUtxos = generateMockTaprootTransactions([25_000, 30_000]);
    const utxos = [...nativeSegwitUtxos, ...taprootUtxos];

    const result = determineUtxosForSpend({
      utxos,
      recipients: [
        {
          address: recipientAddress,
          amount: createMoney(50_000, 'BTC'),
        },
      ],
      feeRate: 20,
    });
    result.inputs.forEach((input, i) => {
      const nextInput = result.inputs[i + 1];
      if (!nextInput) return;
      expect(input.value >= nextInput.value).toEqual(true);
    });
  });
});
