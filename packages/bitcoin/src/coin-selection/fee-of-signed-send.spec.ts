import { bytesToHex } from '@noble/hashes/utils';
import { getPublicKey } from '@noble/secp256k1';
import * as btc from '@scure/btc-signer';

import { createMoney } from '@leather.io/utils';

import { calculateMaxSpend } from './calculate-max-spend';
import {
  type CoinSelectionOutput,
  determineUtxosForSpend,
  determineUtxosForSpendAll,
} from './coin-selection';
import type { InputData } from './coin-selection.utils';

/**
 * The fee of a send against the transaction it becomes once it is signed: a
 * node counts whole vbytes, so the fee is at least the rate times those.
 */

const paymentKey = new Uint8Array(32).fill(7);
const ordinalsKey = new Uint8Array(32).fill(9);
const kinds = {
  p2wpkh: btc.p2wpkh(getPublicKey(paymentKey, true)),
  p2tr: btc.p2tr(btc.utils.pubSchnorr(ordinalsKey)),
};
type Kind = keyof typeof kinds;

function addressOf(kind: Kind): string {
  const { address } = kinds[kind];
  if (!address) throw new Error(`no ${kind} address`);
  return address;
}

const COIN_SATS = 50_000;

function coinsOf(coinKinds: Kind[]): InputData[] {
  return coinKinds.map((kind, index) => ({
    txid: bytesToHex(new Uint8Array(32).fill(7).fill(index, 0, 1)),
    value: COIN_SATS,
    address: addressOf(kind),
  }));
}

/** An ECDSA signature with its sighash byte, at its longest: what the estimate assumes. */
const LONGEST_ECDSA_SIGNATURE = 72;

/**
 * The vsize of the selection's transaction with every input signed. About every
 * second ECDSA signature is a byte shorter; each one counts at its longest.
 */
function signedVsize(selection: { inputs: InputData[]; outputs: CoinSelectionOutput[] }): number {
  const { inputs, outputs } = selection;
  const tx = new btc.Transaction();
  for (const { txid, value, address } of inputs) {
    const isTaproot = address === addressOf('p2tr');
    tx.addInput({
      txid,
      index: 0,
      witnessUtxo: { script: kinds[isTaproot ? 'p2tr' : 'p2wpkh'].script, amount: BigInt(value) },
      ...(isTaproot ? { tapInternalKey: kinds.p2tr.tapInternalKey } : {}),
    });
  }
  for (const { address, value } of outputs)
    tx.addOutputAddress(address ?? addressOf('p2wpkh'), BigInt(value));
  if (inputs.some(input => input.address === addressOf('p2wpkh'))) tx.sign(paymentKey);
  if (inputs.some(input => input.address === addressOf('p2tr'))) tx.sign(ordinalsKey);
  tx.finalize();

  let { weight } = tx;
  for (let index = 0; index < tx.inputsLength; index++) {
    const [signature, publicKey] = tx.getInput(index).finalScriptWitness ?? [];
    if (signature && publicKey) weight += LONGEST_ECDSA_SIGNATURE - signature.length;
  }
  return Math.ceil(weight / 4);
}

/** The lowest whole sats at `rate`, which has up to three decimals, over `vsize`. */
function feeANodeAsks(vsize: number, rate: number): number {
  return Math.ceil((vsize * Math.round(rate * 1000)) / 1000);
}

/** The same coins as a send with a change output and as "Send max". */
function selectionsOf(coinKinds: Kind[], feeRate: number) {
  const utxos = coinsOf(coinKinds);
  const address = addressOf('p2wpkh');
  // Every coin is needed: what the amount leaves over pays the fee and the change.
  const vsizeAtMost = 100 + 68 * coinKinds.length;
  const leftOver = feeANodeAsks(vsizeAtMost, feeRate) + 1_000;
  const amount = createMoney(COIN_SATS * coinKinds.length - leftOver, 'BTC');
  const withChange = determineUtxosForSpend({ utxos, feeRate, recipients: [{ address, amount }] });
  expect(withChange.inputs).toHaveLength(coinKinds.length);
  expect(withChange.outputs).toHaveLength(2);

  const max = calculateMaxSpend({ recipient: address, utxos, feeRate });
  const everything = determineUtxosForSpendAll({
    utxos,
    feeRate,
    recipients: [{ address, amount: max.amount }],
  });
  expect(everything.inputs).toHaveLength(coinKinds.length);
  expect(everything.outputs).toHaveLength(1);
  expect(everything.fee.amount.toNumber()).toBe(max.spendAllFee);
  return [withChange, everything];
}

function repeat(kind: Kind, count: number): Kind[] {
  return Array.from({ length: count }, () => kind);
}

const spends: [string, Kind[]][] = [
  ['one p2wpkh coin', ['p2wpkh']],
  ['one p2tr coin', ['p2tr']],
  ['two p2wpkh coins', repeat('p2wpkh', 2)],
  ['two p2tr coins', repeat('p2tr', 2)],
  ['one coin of each kind', ['p2wpkh', 'p2tr']],
  ['12 p2wpkh coins', repeat('p2wpkh', 12)],
  ['12 p2tr coins', repeat('p2tr', 12)],
  ['12 coins of both kinds', [...repeat('p2wpkh', 5), ...repeat('p2tr', 7)]],
  // From 253 inputs on, the input count takes three bytes.
  ['252 p2tr coins', repeat('p2tr', 252)],
  ['253 p2wpkh coins', repeat('p2wpkh', 253)],
  ['253 p2tr coins', repeat('p2tr', 253)],
  ['253 coins of both kinds', [...repeat('p2wpkh', 100), ...repeat('p2tr', 153)]],
];

// The minimum relay rate, fractional rates and a whole one.
const rates = [0.1, 0.861, 1, 2.5, 7.013];

// Hundreds of coins are signed twice per rate, which takes seconds.
describe.each(spends)('a send of %s', { timeout: 60_000 }, (_coins, coinKinds) => {
  test.each(rates)('at %d sat/vB is sized as signed and pays the rate for it, no more', feeRate => {
    for (const selection of selectionsOf(coinKinds, feeRate)) {
      const vsize = signedVsize(selection);
      expect(selection.size).toBe(vsize);
      expect(selection.fee.amount.toNumber()).toBe(feeANodeAsks(vsize, feeRate));
    }
  });
});

// The output count takes three bytes from 253 outputs on; one is the change.
test.each([251, 252])('a send to %d recipients is sized as signed', count => {
  const recipient = { address: addressOf('p2tr'), amount: createMoney(1_000, 'BTC') };
  const selection = determineUtxosForSpend({
    utxos: coinsOf(repeat('p2wpkh', 12)),
    feeRate: 1,
    recipients: Array.from({ length: count }, () => recipient),
  });
  expect(selection.outputs).toHaveLength(count + 1);
  expect(selection.size).toBe(signedVsize(selection));
});
