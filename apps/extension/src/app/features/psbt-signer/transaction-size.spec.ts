import * as btc from '@scure/btc-signer';
import { largeScriptCoin, oversizedInputs, scriptWithData } from '@tests/unit/oversized-inputs';
import { foreignKey, segwitKey } from '@tests/unit/psbt-signing-wallet';
import { describe, expect, it } from 'vitest';

import { transactionMeter } from './transaction-size';

type Input = Parameters<btc.Transaction['addInput']>[0];
const { privateKey, publicKey } = segwitKey;
const xOnly = publicKey.slice(1);
const foreignXOnly = foreignKey.publicKey.slice(1);
const multisig = btc.p2ms(2, [publicKey, foreignKey.publicKey]);
const wrapped = {
  key: btc.p2sh(btc.p2wpkh(publicKey)),
  script: btc.p2sh(btc.p2wsh(multisig)),
  legacy: btc.p2sh(multisig),
};
const inWitness = btc.p2wsh(multisig);
const byKey = btc.p2tr(xOnly);

function spending(script: Uint8Array, extra: Input = {}): Input {
  const witnessUtxo = { script, amount: 100_000n };
  return { txid: 'ab'.repeat(32), index: 0, witnessUtxo, ...extra };
}
interface Form {
  input: Input;
  isMultisig?: boolean;
  /** Vbytes the longest signatures add outside of the witness. */
  spread?: number;
}
const forms: [string, Form][] = [
  ['P2PKH', { input: spending(btc.p2pkh(publicKey).script) }],
  ['P2WPKH', { input: spending(btc.p2wpkh(publicKey).script) }],
  [
    'P2SH-P2WPKH',
    { input: spending(wrapped.key.script, { redeemScript: wrapped.key.redeemScript }) },
  ],
  ['P2TR through the key', { input: spending(byKey.script, { tapInternalKey: xOnly }) }],
  [
    'P2WSH multisig',
    {
      input: spending(inWitness.script, { witnessScript: inWitness.witnessScript }),
      isMultisig: true,
    },
  ],
  [
    'P2SH-P2WSH multisig',
    {
      input: spending(wrapped.script.script, {
        redeemScript: wrapped.script.redeemScript,
        witnessScript: wrapped.script.witnessScript,
      }),
      isMultisig: true,
    },
  ],
  [
    'P2SH multisig',
    {
      input: spending(wrapped.legacy.script, { redeemScript: wrapped.legacy.redeemScript }),
      isMultisig: true,
      spread: 2,
    },
  ],
];

function transactionOf(inputs: Input[]) {
  const tx = new btc.Transaction({
    allowLegacyWitnessUtxo: true,
    allowUnknownInputs: true,
    allowUnknownOutputs: true,
    disableScriptCheck: true,
  });
  for (const input of inputs) tx.addInput(input);
  // An input that is final already has signed for no output yet.
  tx.addOutput({ script: btc.p2wpkh(foreignKey.publicKey).script, amount: 1_000n }, true);
  tx.addOutput({ script: byKey.script, amount: 1_000n }, true);
  return tx;
}
function signedBy(tx: btc.Transaction, keys: Uint8Array[]) {
  const signed = tx.clone();
  for (const key of keys) signed.sign(key);
  return signed;
}

function isProven() {
  return true;
}
/** The two sizes with every input and output. */
function sizesOf(tx: btc.Transaction, isCoinProven: (position: number) => boolean) {
  return transactionMeter(tx, isCoinProven).sizeOf(
    [...Array(tx.inputsLength).keys()],
    [...Array(tx.outputsLength).keys()]
  );
}
function leastVsize(tx: btc.Transaction, isCoinProven: (position: number) => boolean) {
  return sizesOf(tx, isCoinProven).least;
}
/** What is left of an input whose coin says nothing: an empty script, and the outputs. */
const { script: paidScript } = btc.p2wpkh(foreignKey.publicKey);
const sizeOfNothing = 8 + 2 + 41 + 2 * 8 + (1 + paidScript.length) + (1 + byKey.script.length);

describe('the least size of a transaction', () => {
  it.each(forms)('is the finished one or a little less for %s', (_, form) => {
    const { input, isMultisig = false, spread = 1 } = form;
    const tx = transactionOf([input]);
    const least = leastVsize(tx, isProven);
    const signed = signedBy(tx, isMultisig ? [privateKey, foreignKey.privateKey] : [privateKey]);
    expect(leastVsize(signed, isProven)).toBe(least);
    signed.finalize();
    expect(signed.vsize).toBeGreaterThanOrEqual(least);
    expect(signed.vsize - least).toBeLessThanOrEqual(spread);
  });

  it('counts every input and output', () => {
    const inputs = [forms[1][1], forms[3][1], forms[1][1]].map(({ input }, index) => ({
      ...input,
      index,
    }));
    const tx = transactionOf(inputs);
    const signed = signedBy(tx, [privateKey]);
    signed.finalize();
    expect(signed.vsize - leastVsize(tx, isProven)).toBeGreaterThanOrEqual(0);
    expect(signed.vsize - leastVsize(tx, isProven)).toBeLessThanOrEqual(1);
  });

  describe('of a taproot coin with a large leaf', () => {
    const script = scriptWithData(xOnly);
    function through(internalKey: Uint8Array, leaves: Uint8Array[] = [script]) {
      const tree = leaves.map(leaf => ({ script: leaf }));
      const coin = btc.p2tr(internalKey, tree, undefined, true);
      const [leaf] = (coin.tapLeafScript ?? []).filter(([, known]) => known.length > 1_000);
      const { tapInternalKey, tapMerkleRoot } = coin;
      return spending(coin.script, { tapInternalKey, tapMerkleRoot, tapLeafScript: [leaf] });
    }
    const withKey = leastVsize(transactionOf([spending(byKey.script)]), isProven);

    it('has the leaf when it is the only way to spend the coin', () => {
      const tx = transactionOf([through(btc.TAPROOT_UNSPENDABLE_KEY)]);
      const least = leastVsize(tx, isProven);
      const signed = signedBy(tx, [privateKey]);
      expect(leastVsize(signed, isProven)).toBe(least);
      signed.finalize();
      expect(signed.vsize - least).toBeGreaterThanOrEqual(0);
      // The signature, which a script does not name.
      expect(signed.vsize - least).toBeLessThanOrEqual(17);
    });

    it.each([
      ['the key can spend it', through(foreignXOnly)],
      [
        'it has another leaf',
        through(btc.TAPROOT_UNSPENDABLE_KEY, [script, btc.p2tr_pk(xOnly).script]),
      ],
      [
        'the leaf is of another coin',
        { ...through(btc.TAPROOT_UNSPENDABLE_KEY), ...spending(byKey.script) },
      ],
    ])('does not have it when %s', (_, input) => {
      const tx = transactionOf([input]);
      expect(leastVsize(tx, isProven)).toBe(withKey);
      expect(input.tapLeafScript?.[0][1].length).toBeGreaterThan(100_000);
    });
  });

  it.each(oversizedInputs)('is the same without the $name', ({ script, extra }) => {
    const { redeemScript, witnessScript } = extra;
    // Only the scripts that belong to the coin are left.
    const belonging = {
      ...(redeemScript && redeemScript.length < 100 ? { redeemScript } : {}),
      ...(witnessScript && witnessScript.length < 100 ? { witnessScript } : {}),
    };
    const plain = leastVsize(transactionOf([spending(script, belonging)]), isProven);
    expect(leastVsize(transactionOf([spending(script, extra)]), isProven)).toBe(plain);
    expect(plain).toBeLessThan(250);
  });

  it('has the scripts of a coin only once the coin is proven', () => {
    const { script, witnessScript } = largeScriptCoin;
    const tx = transactionOf([
      spending(script, { witnessScript }),
      { ...forms[1][1].input, index: 1 },
    ]);
    expect(leastVsize(tx, isProven)).toBeGreaterThan(25_000);
    expect(leastVsize(tx, position => position === 1)).toBeLessThan(250);
    expect(leastVsize(transactionOf([forms[1][1].input]), () => false)).toBe(sizeOfNothing);
  });

  it.each([
    ['a script hash without its script', spending(inWitness.script)],
    ['a script that is not known', spending(new Uint8Array([0x6a, 0x51]))],
    ['a script that cannot be read', spending(new Uint8Array([0x4c]))],
  ])('counts no signature for %s', (_, input) => {
    expect(leastVsize(transactionOf([input]), isProven)).toBe(sizeOfNothing);
  });

  it('is the one of the inputs and outputs it is asked for', () => {
    const [first, second] = [forms[1][1].input, { ...forms[3][1].input, index: 1 }];
    const both = transactionMeter(transactionOf([first, second]), isProven).sizeOf;
    const alone = transactionOf([second]);
    expect(both([1], [0, 1])).toEqual(sizesOf(alone, isProven));
    // Without the P2WPKH output: 8 bytes of amount, one of length and 22 of script.
    expect(both([1], [1]).least).toBe(leastVsize(alone, isProven) - 31);
  });
});

describe('the parts of a transaction', () => {
  it.each(forms)('add up to its least size or little less, for %s', (_, { input }) => {
    const tx = transactionOf([input, { ...input, index: 1 }]);
    const { empty, leastWithInput, withOutput } = transactionMeter(tx, isProven);
    const parts = empty + leastWithInput(0) + leastWithInput(1) + withOutput(0) + withOutput(1);
    const least = leastVsize(tx, isProven);
    expect(parts).toBeLessThanOrEqual(least);
    // The witness flag, the counts of inputs without a witness, and rounding up.
    expect(parts).toBeGreaterThan(least - 2);
  });
});

describe('the size the request states', () => {
  function statedVsize(input: Input) {
    return sizesOf(transactionOf([input]), isProven).stated;
  }

  it.each(forms)('is the least one for %s', (_, { input }) => {
    const sizes = sizesOf(transactionOf([input]), isProven);
    expect(sizes.stated).toBe(sizes.least);
  });

  it.each(oversizedInputs)('has the $name when it can spend the coin', input => {
    const { script, extra, canSpend } = input;
    const { least, stated } = sizesOf(transactionOf([spending(script, extra)]), isProven);
    if (canSpend) expect(stated).toBeGreaterThan(25_000);
    else expect(stated).toBe(least);
  });

  it('has a leaf the key can stand for, and the largest one of several', () => {
    const small = btc.p2tr_pk(foreignXOnly).script;
    const tree = [{ script: small }, { script: scriptWithData(xOnly) }];
    const coin = btc.p2tr(foreignXOnly, tree, undefined, true);
    const { tapInternalKey, tapLeafScript = [], tapMerkleRoot } = coin;
    const leaves = [...tapLeafScript].sort(([, a], [, b]) => a.length - b.length);
    for (const named of [leaves, [...leaves].reverse()]) {
      const input = spending(coin.script, { tapInternalKey, tapMerkleRoot, tapLeafScript: named });
      const signed = signedBy(transactionOf([input]), [privateKey]);
      const before = statedVsize(input);
      signed.finalize();
      expect(signed.vsize).toBe(before);
    }
  });

  it('is the one of a finished input, once its witness is there', () => {
    const tx = transactionOf([forms[4][1].input]);
    const signed = signedBy(tx, [privateKey, foreignKey.privateKey]);
    signed.finalize();
    expect(sizesOf(signed, isProven).stated).toBe(signed.vsize);
  });

  it('has the script of a coin that is not proven', () => {
    const { script, witnessScript } = largeScriptCoin;
    const tx = transactionOf([spending(script, { witnessScript })]);
    const { least, stated } = sizesOf(tx, () => false);
    expect(least).toBe(sizeOfNothing);
    expect(stated).toBe(leastVsize(tx, isProven));
  });
});
