import ecc from '@bitcoinerlab/secp256k1';
import * as btc from '@scure/btc-signer';
import {
  foreignKey,
  psbtOf,
  segwitPayment,
  taprootKey,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';

import { signatureScopeOf } from './signature-scope';
import { feeNamedByRequest } from './unknown-fee';

const { ALL, ALL_ANYONECANPAY, DEFAULT, SINGLE, SINGLE_ANYONECANPAY } = btc.SigHash;
const xOnly = taprootKey.publicKey.slice(1);
const foreign = btc.p2wpkh(foreignKey.publicKey).script;

function signedWith(...types: number[]) {
  return types.map((type, position) => {
    const scope = signatureScopeOf(type);
    if (!scope) throw new Error(`No scope for type ${type}`);
    return { position, scope, script: taprootPayment().script };
  });
}

describe('the fee a request names', () => {
  it.each<[string, number[], bigint | null]>([
    ['DEFAULT', [DEFAULT], 100n],
    ['ALL', [ALL], 100n],
    ['DEFAULT and ALL', [DEFAULT, ALL], 100n],
    ['SINGLE', [SINGLE], null],
    ['ALL and SINGLE', [ALL, SINGLE], null],
    ['ALL with ANYONECANPAY', [ALL_ANYONECANPAY], null],
    ['SINGLE with ANYONECANPAY', [SINGLE_ANYONECANPAY], null],
    ['no signature', [], null],
  ])('with %s', (_, types, fee) => {
    expect(feeNamedByRequest(signedWith(...types), [700n, 400n], [600n, 400n])).toBe(fee);
  });

  it.each([DEFAULT, ALL])('is none when a signature of type %i is no taproot one', type => {
    const [first, second] = signedWith(type, type);
    const other = { ...second, script: segwitPayment().script };
    const amounts: [bigint[], bigint[]] = [[700n, 400n], [1_000n]];
    expect(feeNamedByRequest([first, second], ...amounts)).toBe(100n);
    expect(feeNamedByRequest([first, other], ...amounts)).toBeNull();
    expect(feeNamedByRequest([other], ...amounts)).toBeNull();
  });

  it('is zero at least, or there is none', () => {
    expect(feeNamedByRequest(signedWith(ALL), [1_000n], [1_000n])).toBe(0n);
    expect(feeNamedByRequest(signedWith(ALL), [999n], [1_000n])).toBeNull();
  });
});

/** What a node checks the signature against: the coins as they are, and the transaction. */
interface OnChain {
  amounts: bigint[];
  scripts: Uint8Array[];
  paid: bigint[];
}

describe('a taproot signature', () => {
  const leaf = btc.p2tr(foreignKey.publicKey.slice(1), btc.p2tr_pk(xOnly), undefined, true);
  const forms = {
    key: { script: taprootPayment().script, extra: { tapInternalKey: xOnly } },
    leaf: {
      script: leaf.script,
      extra: {
        tapInternalKey: leaf.tapInternalKey,
        tapLeafScript: leaf.tapLeafScript,
        tapMerkleRoot: leaf.tapMerkleRoot,
      },
    },
  };
  const paid = [700n, 200n];

  function txWith({ script, extra }: (typeof forms)['key' | 'leaf'], paidOut: bigint[]) {
    return psbtOf(
      [
        { txid: 'ab'.repeat(32), index: 0, witnessUtxo: { script, amount: 500n }, ...extra },
        { txid: 'cd'.repeat(32), index: 0, witnessUtxo: { script: foreign, amount: 600n } },
      ],
      paidOut.map(amount => ({ script: segwitPayment().script, amount }))
    );
  }

  /** Signs a request that gives the second coin 600 sats, and checks it against `chain`. */
  function isValid(form: 'key' | 'leaf', type: number, difference: Partial<OnChain> = {}) {
    const tx = txWith(forms[form], paid);
    tx.updateInput(0, { sighashType: type }, true);
    tx.signIdx(taprootKey.privateKey, 0, [type]);
    const { tapKeySig, tapScriptSig = [] } = tx.getInput(0);
    const signature = form === 'key' ? tapKeySig : tapScriptSig[0]?.[1];
    if (!signature) throw new Error('The input is not signed');
    const chain = {
      amounts: [500n, 600n],
      scripts: [forms[form].script, foreign],
      paid,
      ...difference,
    };
    const [, leafScript] = leaf.tapLeafScript?.[0] ?? [];
    const hash = txWith(forms[form], chain.paid).preimageWitnessV1(
      0,
      chain.scripts,
      type,
      chain.amounts,
      undefined,
      form === 'leaf' ? leafScript?.subarray(0, -1) : undefined,
      form === 'leaf' ? leafScript?.at(-1) : undefined
    );
    const [outputKey] = btc.utils.taprootTweakPubkey(xOnly, new Uint8Array());
    return ecc.verifySchnorr(hash, form === 'key' ? outputKey : xOnly, signature.slice(0, 64));
  }
  const typed = [DEFAULT, ALL, SINGLE].flatMap(type =>
    (['key', 'leaf'] as const).map(form => ({ form, type }))
  );

  it.each(typed)(
    'of type $type through the $form holds for the named coins alone',
    ({ form, type }) => {
      expect(isValid(form, type)).toBe(true);
      expect(isValid(form, type, { amounts: [500n, 601n] })).toBe(false);
      const { script } = taprootPayment();
      expect(isValid(form, type, { scripts: [forms[form].script, script] })).toBe(false);
    }
  );

  it.each(typed)('of type $type through the $form fixes what it says of the outputs', args => {
    const { form, type } = args;
    expect(isValid(form, type, { paid: [700n, 100n] })).toBe(type === SINGLE);
    expect(isValid(form, type, { paid: [600n, 200n] })).toBe(false);
  });

  it.each([ALL_ANYONECANPAY, SINGLE_ANYONECANPAY])(
    'of type %i holds whatever the other coins are',
    type => {
      expect(isValid('key', type, { amounts: [500n, 601n] })).toBe(true);
      expect(isValid('key', type, { amounts: [501n, 600n] })).toBe(false);
    }
  );
});
