import ecc from '@bitcoinerlab/secp256k1';
import * as btc from '@scure/btc-signer';
import { getInputType } from '@scure/btc-signer/utxo';
import { listTransaction } from '@tests/unit/esplora-tx-fetch';
import { carriesOwnSignature } from '@tests/unit/own-signature';
import {
  foreignKey,
  psbtOf,
  secondAccountKeys,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';
import { script as bitcoinScript } from 'bitcoinjs-lib';

import { getPsbtTxInputs } from '@leather.io/bitcoin';

import { outputsFixedBySignatures } from './carried-signatures';

const { ALL, ALL_ANYONECANPAY, DEFAULT, NONE, NONE_ANYONECANPAY } = btc.SigHash;
const { SINGLE, SINGLE_ANYONECANPAY } = btc.SigHash;
const txid = 'ab'.repeat(32);
const amount = 5_000n;
const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
const ownKeys = [keys.segwit, keys.taproot, secondAccountKeys.segwit.publicKey];
const paid = { script: btc.p2wpkh(foreignKey.publicKey).script, amount: 900n };
const changed = { ...paid, amount: 800n };

type Input = Parameters<btc.Transaction['addInput']>[0];
interface Form {
  privateKey: Uint8Array;
  isOurKeyAlone: boolean;
  input: Input;
}
function xOnly(publicKey: Uint8Array) {
  return publicKey.slice(1);
}
const nested = btc.p2sh(btc.p2wpkh(keys.segwit));
const legacy = btc.p2pkh(keys.segwit);
const policy = btc.p2wsh(btc.p2ms(1, [foreignKey.publicKey, keys.segwit]));
const leaf = btc.p2tr(
  xOnly(foreignKey.publicKey),
  btc.p2tr_pk(xOnly(keys.taproot)),
  undefined,
  true
);
function legacyParent() {
  const parent = new btc.Transaction({ allowUnknownInputs: true });
  parent.addInput({ txid, index: 0 });
  parent.addOutput({ script: legacy.script, amount });
  parent.addOutput({ script: legacy.script, amount });
  return parent.toBytes(true, false);
}
const legacyForm: Form = {
  privateKey: segwitKey.privateKey,
  isOurKeyAlone: true,
  input: { txid: listTransaction(legacyParent()), index: 1, nonWitnessUtxo: legacyParent() },
};
const forms: Record<string, Form> = {
  P2WPKH: {
    privateKey: segwitKey.privateKey,
    isOurKeyAlone: true,
    input: { txid, index: 1, witnessUtxo: { script: segwitPayment().script, amount } },
  },
  'nested P2WPKH': {
    privateKey: segwitKey.privateKey,
    isOurKeyAlone: true,
    input: {
      txid,
      index: 1,
      witnessUtxo: { script: nested.script, amount },
      redeemScript: nested.redeemScript,
    },
  },
  'a shared P2WSH': {
    privateKey: segwitKey.privateKey,
    isOurKeyAlone: false,
    input: {
      txid,
      index: 1,
      witnessUtxo: { script: policy.script, amount },
      witnessScript: policy.witnessScript,
    },
  },
  'the taproot key path': {
    privateKey: taprootKey.privateKey,
    isOurKeyAlone: true,
    input: {
      txid,
      index: 1,
      witnessUtxo: { script: taprootPayment().script, amount },
      tapInternalKey: xOnly(keys.taproot),
    },
  },
  'a taproot leaf': {
    privateKey: taprootKey.privateKey,
    isOurKeyAlone: false,
    input: {
      txid,
      index: 1,
      witnessUtxo: { script: leaf.script, amount },
      tapInternalKey: leaf.tapInternalKey,
      tapLeafScript: leaf.tapLeafScript,
    },
  },
};
const first: Input = {
  txid,
  index: 0,
  witnessUtxo: { script: btc.p2wpkh(foreignKey.publicKey).script, amount },
};

const added: Input = { ...first, index: 2 };

/** The transaction with a signature of this type on its input 1. */
function signedWith({ input, privateKey }: Form, sighashType: number, outputs = [paid, paid]) {
  const tx = psbtOf([first, { ...input, sighashType }], outputs);
  tx.signIdx(privateKey, 1, [sighashType]);
  return tx;
}
/** The same with SINGLE and one output only, a signature the library does not make. */
function signedWithoutOutput({ input, privateKey }: Form, sighashType: number) {
  const tx = psbtOf([first, { ...input, sighashType }], [paid]);
  const { last, lastScript, txType } = getInputType(tx.getInput(1));
  const script =
    last.type === 'wpkh' ? btc.OutScript.encode({ type: 'pkh', hash: last.hash }) : lastScript;
  const hash =
    txType === 'legacy'
      ? // The number 1 in the byte order of a hash (Bitcoin Core, `SignatureHash`: `uint256::ONE`).
        Uint8Array.from([1, ...new Uint8Array(31)])
      : tx.preimageWitnessV0(1, script, sighashType, amount);
  const signature = bitcoinScript.signature.encode(
    Buffer.from(ecc.sign(hash, privateKey)),
    sighashType
  );
  tx.updateInput(1, { partialSig: [[keys.segwit, signature]] }, true);
  return tx;
}
function fixedBy(tx: btc.Transaction, isOurKeyAlone: boolean) {
  const [, input] = getPsbtTxInputs(tx);
  return outputsFixedBySignatures(input, ownKeys, {
    isOurKeyAlone,
    position: 1,
    outputsLength: tx.outputsLength,
  });
}
/** Whether the signature on input 1 holds in the same transaction with other outputs, or more coins. */
function holdsWith(tx: btc.Transaction, outputs: (typeof paid)[], more: Input[] = []) {
  const { finalScriptSig: _, finalScriptWitness: __, ...input } = tx.getInput(1);
  const { txid: id, index, witnessUtxo } = input;
  const unsignedCoin = { txid: id, index, witnessUtxo };
  // The library takes no more coins once a signature stands, so the signature comes last.
  const other = psbtOf([tx.getInput(0) as Input, unsignedCoin, ...more], outputs);
  other.updateInput(1, input, true);
  try {
    return carriesOwnSignature(other, 1, keys);
  } catch {
    return false;
  }
}

describe('what a signature that is there already fixes of the outputs', () => {
  const types: [string, number, string][] = [
    ['ALL', ALL, 'every'],
    ['ALL with ANYONECANPAY', ALL_ANYONECANPAY, 'every-output'],
    ['SINGLE', SINGLE, 'one'],
    ['SINGLE with ANYONECANPAY', SINGLE_ANYONECANPAY, 'one'],
    ['NONE', NONE, 'none'],
    ['NONE with ANYONECANPAY', NONE_ANYONECANPAY, 'none'],
  ];
  it.each(
    Object.keys(forms).flatMap(form =>
      types.map(type => [form, ...type] as [string, ...typeof type])
    )
  )('is, for %s and %s, what the signature itself holds with', (name, _, type, fixed) => {
    const form = forms[name];
    const tx = signedWith(form, type);
    expect(fixedBy(tx, form.isOurKeyAlone)).toBe(fixed);
    expect(holdsWith(tx, [paid, paid])).toBe(true);
    const isEveryOutput = fixed === 'every' || fixed === 'every-output';
    expect(holdsWith(tx, [changed, paid])).toBe(!isEveryOutput);
    expect(holdsWith(tx, [paid, changed])).toBe(fixed === 'none');
    // 0x80 is the flag of the type that lets others add coins.
    expect(holdsWith(tx, [paid, paid], [added])).toBe((type & 0x80) !== 0);
  });

  it('is every output for the default type of taproot', () => {
    for (const name of ['the taproot key path', 'a taproot leaf']) {
      const tx = signedWith(forms[name], DEFAULT);
      expect(fixedBy(tx, forms[name].isOurKeyAlone)).toBe('every');
      expect(holdsWith(tx, [changed, paid])).toBe(false);
    }
  });

  it.each(['P2WPKH', 'nested P2WPKH', 'a shared P2WSH'])(
    'is no output for SINGLE without an output at its position, for %s',
    name => {
      for (const type of [SINGLE, SINGLE_ANYONECANPAY]) {
        const tx = signedWithoutOutput(forms[name], type);
        expect(fixedBy(tx, forms[name].isOurKeyAlone)).toBe('none');
        expect(holdsWith(tx, [changed])).toBe(true);
      }
    }
  );

  it('is no output for such a signature on a legacy coin', () => {
    expect(fixedBy(signedWithoutOutput(legacyForm, SINGLE), true)).toBe('none');
    expect(fixedBy(signedWith(legacyForm, SINGLE), true)).toBe('one');
  });

  it('is not known for such a signature on a taproot coin, which holds nowhere', () => {
    const form = forms['the taproot key path'];
    expect(() => signedWith(form, SINGLE, [paid])).toThrow();
    const { tapKeySig } = signedWith(form, SINGLE).getInput(1);
    const tx = psbtOf([first, { ...form.input, sighashType: SINGLE, tapKeySig }], [paid]);
    expect(holdsWith(tx, [paid])).toBe(false);
    expect(fixedBy(tx, true)).toBe('unknown');
  });

  it('is not known for a type that is none of the six', () => {
    const { partialSig } = signedWith(forms.P2WPKH, ALL).getInput(1);
    const { tapKeySig } = signedWith(forms['the taproot key path'], ALL).getInput(1);
    if (!partialSig || !tapKeySig) throw new Error('The spec signs both');
    const [[publicKey, ecdsa]] = partialSig;
    for (const type of [0x00, 0x04, 0x41, 0x80, 0xff]) {
      const [, input] = getPsbtTxInputs(signedWith(forms.P2WPKH, ALL));
      const typed = Uint8Array.from([...ecdsa.slice(0, -1), type]);
      const schnorr = Uint8Array.from([...tapKeySig.slice(0, 64), type]);
      const options = { isOurKeyAlone: true, position: 1, outputsLength: 2 };
      for (const carried of [
        { ...input, partialSig: [[publicKey, typed]] as typeof partialSig },
        { ...forms['the taproot key path'].input, tapKeySig: schnorr },
      ]) {
        expect(outputsFixedBySignatures(carried as typeof input, ownKeys, options)).toBe('unknown');
      }
    }
  });

  it('is nothing for an input without a signature of ours', () => {
    expect(fixedBy(psbtOf([first, forms.P2WPKH.input], [paid, paid]), true)).toBeNull();
    const shared = { ...forms['a shared P2WSH'], privateKey: foreignKey.privateKey };
    expect(fixedBy(signedWith(shared, NONE), false)).toBeNull();
  });

  it('is nothing for a taproot signature of somebody else, by leaf or by key', () => {
    const { privateKey, publicKey } = foreignKey;
    const key = xOnly(publicKey);
    const byLeaf = btc.p2tr(key, btc.p2tr_pk(key), undefined, true);
    const byKey = btc.p2tr(key);
    const leafPath = signedWith(
      {
        privateKey,
        isOurKeyAlone: false,
        input: {
          txid,
          index: 1,
          witnessUtxo: { script: byLeaf.script, amount },
          tapLeafScript: byLeaf.tapLeafScript,
        },
      },
      NONE
    );
    expect(leafPath.getInput(1).tapScriptSig).toHaveLength(1);
    expect(fixedBy(leafPath, false)).toBeNull();
    const keyPath = signedWith(
      {
        privateKey,
        isOurKeyAlone: false,
        input: {
          txid,
          index: 1,
          witnessUtxo: { script: byKey.script, amount },
          tapInternalKey: key,
        },
      },
      NONE
    );
    expect(keyPath.getInput(1).tapKeySig).toHaveLength(65);
    expect(fixedBy(keyPath, false)).toBeNull();
  });
});

describe('the final scripts of an input', () => {
  it.each(['P2WPKH', 'nested P2WPKH', 'the taproot key path'])(
    'are read for %s, whose signature stands at a known place',
    name => {
      for (const [type, fixed] of [
        [ALL, 'every'],
        [SINGLE_ANYONECANPAY, 'one'],
        [NONE, 'none'],
      ] as const) {
        const tx = signedWith(forms[name], type);
        tx.finalizeIdx(1);
        expect(fixedBy(tx, true)).toBe(fixed);
      }
    }
  );

  it('are not known for P2WPKH with a key of another length', () => {
    const tx = signedWith(forms.P2WPKH, ALL);
    tx.finalizeIdx(1);
    const [, input] = getPsbtTxInputs(tx);
    const [signature] = input.finalScriptWitness ?? [];
    const options = { isOurKeyAlone: true, position: 1, outputsLength: 2 };
    for (const length of [32, 65]) {
      const finalScriptWitness = [signature, new Uint8Array(length).fill(4)];
      const carried = { ...input, finalScriptWitness };
      expect(outputsFixedBySignatures(carried, ownKeys, options)).toBe('unknown');
    }
  });

  it('are read for a legacy coin', () => {
    const tx = signedWith(legacyForm, NONE);
    tx.finalizeIdx(1);
    expect(fixedBy(tx, true)).toBe('none');
  });

  it('are not known where a script decides which signature counts', () => {
    for (const name of ['a shared P2WSH', 'a taproot leaf']) {
      const tx = signedWith(forms[name], ALL);
      tx.finalizeIdx(1);
      expect(fixedBy(tx, false)).toBe('unknown');
    }
  });

  it('are not known with an annex and a signature that has no valid form', () => {
    const tx = signedWith(forms['the taproot key path'], ALL);
    tx.finalizeIdx(1);
    const [, input] = getPsbtTxInputs(tx);
    const [signature] = input.finalScriptWitness ?? [];
    const options = { isOurKeyAlone: true, position: 1, outputsLength: 2 };
    function fixedByWitness(finalScriptWitness: Uint8Array[]) {
      return outputsFixedBySignatures({ ...input, finalScriptWitness }, ownKeys, options);
    }
    const annex = Uint8Array.from([0x50, 1]);
    expect(fixedByWitness([signature, annex])).toBe('every');
    expect(fixedByWitness([signature.slice(0, 60), annex])).toBe('unknown');
  });
});

describe('several signatures of ours on one coin', () => {
  const shared = btc.p2wsh(btc.p2ms(1, [keys.segwit, secondAccountKeys.segwit.publicKey]));
  const input: Input = {
    txid,
    index: 1,
    witnessUtxo: { script: shared.script, amount },
    witnessScript: shared.witnessScript,
  };
  function signatureBy(privateKey: Uint8Array, type: number | null) {
    const tx = signedWith({ privateKey, isOurKeyAlone: false, input }, type ?? ALL);
    const [[publicKey, signature]] = tx.getInput(1).partialSig ?? [];
    const bytes = type === null ? Uint8Array.from([...signature.slice(0, -1), 0x04]) : signature;
    return [publicKey, bytes] as [Uint8Array, Uint8Array];
  }
  it.each([
    ['none', NONE, null],
    ['unknown', null, SINGLE],
    ['one', SINGLE, ALL],
    ['none', NONE, ALL],
    ['one', SINGLE, ALL_ANYONECANPAY],
    ['every-output', ALL_ANYONECANPAY, ALL],
  ])('count as the weakest of them: %s', (fixed, weak, strong) => {
    const [ours, second] = [segwitKey.privateKey, secondAccountKeys.segwit.privateKey];
    const options = { isOurKeyAlone: false, position: 1, outputsLength: 2 };
    const [, coin] = getPsbtTxInputs(psbtOf([first, input], [paid, paid]));
    const orders = [
      [signatureBy(ours, weak), signatureBy(second, strong)],
      [signatureBy(ours, strong), signatureBy(second, weak)],
    ];
    for (const partialSig of [...orders, ...orders.map(order => [...order].reverse())]) {
      expect(outputsFixedBySignatures({ ...coin, partialSig }, ownKeys, options)).toBe(fixed);
    }
  });
});
