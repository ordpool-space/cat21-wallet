import * as btc from '@scure/btc-signer';
import { tapLeafHash } from '@scure/btc-signer/payment';
import { foreignKey, segwitKey } from '@tests/unit/psbt-signing-wallet';
import { describe, expect, it } from 'vitest';

import { leastVsize } from './transaction-size';

type Input = Parameters<btc.Transaction['addInput']>[0];
const { privateKey, publicKey } = segwitKey;
const xOnly = publicKey.slice(1);
const foreignXOnly = foreignKey.publicKey.slice(1);
const byLeaf = btc.p2tr(foreignXOnly, btc.p2tr_pk(xOnly), undefined, true);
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
const { tapInternalKey, tapLeafScript, tapMerkleRoot } = byLeaf;
interface Form {
  input: Input;
  isByLeaf?: boolean;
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
    'P2TR through a leaf',
    {
      input: spending(byLeaf.script, { tapInternalKey, tapLeafScript, tapMerkleRoot }),
      isByLeaf: true,
    },
  ],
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
  tx.addOutput({ script: btc.p2wpkh(foreignKey.publicKey).script, amount: 1_000n });
  tx.addOutput({ script: byKey.script, amount: 1_000n });
  return tx;
}
function signedBy(tx: btc.Transaction, keys: Uint8Array[]) {
  const signed = tx.clone();
  for (const key of keys) signed.sign(key);
  return signed;
}

describe('the least size of a transaction', () => {
  it.each(forms)('is the finished one or a little less for %s', (_, form) => {
    const { input, isByLeaf = false, isMultisig = false, spread = 1 } = form;
    const tx = transactionOf([input]);
    const least = leastVsize(tx, () => isByLeaf);
    const signed = signedBy(tx, isMultisig ? [privateKey, foreignKey.privateKey] : [privateKey]);
    expect(leastVsize(signed)).toBe(least);
    signed.finalize();
    expect(signed.vsize).toBeGreaterThanOrEqual(least);
    expect(signed.vsize - least).toBeLessThanOrEqual(spread);
    expect(leastVsize(signed)).toBe(signed.vsize);
  });

  it('counts every input and output', () => {
    const inputs = [forms[1][1], forms[3][1], forms[1][1]].map(({ input }, index) => ({
      ...input,
      index,
    }));
    const tx = transactionOf(inputs);
    const signed = signedBy(tx, [privateKey]);
    signed.finalize();
    expect(leastVsize(signed)).toBe(signed.vsize);
    expect(signed.vsize - leastVsize(tx)).toBeGreaterThanOrEqual(0);
    expect(signed.vsize - leastVsize(tx)).toBeLessThanOrEqual(1);
  });

  describe('with a leaf that holds a lot', () => {
    const data = Array.from({ length: 20 }, () => new Uint8Array(520));
    const script = btc.Script.encode([0, 'IF', ...data, 'ENDIF', xOnly, 'CHECKSIG']);
    const coin = btc.p2tr(foreignXOnly, { script }, undefined, true);
    const tx = transactionOf([
      spending(coin.script, { tapInternalKey: foreignXOnly, tapLeafScript: coin.tapLeafScript }),
    ]);
    const [[control, leaf]] = coin.tapLeafScript ?? [];
    const revealed = tx.clone();
    revealed.updateInput(0, {
      finalScriptWitness: [
        new Uint8Array(64),
        leaf.slice(0, -1),
        btc.TaprootControlBlock.encode(control),
      ],
    });

    it('has the leaf once our key signs through it', () => {
      const signed = tx.clone();
      const key = { pubKey: xOnly, leafHash: tapLeafHash(script) };
      signed.updateInput(0, { tapScriptSig: [[key, new Uint8Array(64)]] }, true);
      expect(leastVsize(signed)).toBe(revealed.vsize);
      expect(leastVsize(tx, () => true)).toBe(revealed.vsize);
    });

    it('does not have it while the key path is possible', () => {
      const withKey = transactionOf([spending(byKey.script)]);
      expect(leastVsize(tx)).toBe(leastVsize(withKey));
      const signed = tx.clone();
      signed.updateInput(0, { tapKeySig: new Uint8Array(64) }, true);
      expect(leastVsize(signed)).toBe(leastVsize(withKey));
      expect(revealed.vsize).toBeGreaterThan(10 * leastVsize(withKey));
    });
  });

  it.each([
    ['a script hash without its script', spending(inWitness.script)],
    ['a script that is not known', spending(new Uint8Array([0x6a, 0x51]))],
    ['a script that cannot be read', spending(new Uint8Array([0x4c]))],
  ])('counts no signature for %s', (_, input) => {
    const { script } = btc.p2wpkh(foreignKey.publicKey);
    // Version and lock time, two counts, the input with an empty script, and the outputs.
    const outputs = 2 * 8 + (1 + script.length) + (1 + byKey.script.length);
    expect(leastVsize(transactionOf([input]))).toBe(8 + 2 + 41 + outputs);
  });
});
