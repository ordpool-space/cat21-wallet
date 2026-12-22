import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import {
  foreignKey,
  psbtOf,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';

import { getPsbtTxInputs } from '@leather.io/bitcoin';

import { type SigningRequest, planPsbtSigning, signingPlanCopy } from './psbt-signing-plan';

const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
const txid = 'ab'.repeat(32);

type Input = Parameters<btc.Transaction['addInput']>[0];

function xOnly(publicKey: Uint8Array) {
  return publicKey.slice(1);
}
function coin(script: Uint8Array, extra: Input = {}): Input {
  return { witnessUtxo: { script, amount: 5_000n }, ...extra };
}
function plan(inputs: Input[], request: SigningRequest = { kind: 'own-inputs' }) {
  const tx = psbtOf(inputs.map((input, index) => ({ txid, index, ...input })));
  return planPsbtSigning(getPsbtTxInputs(btc.Transaction.fromPSBT(tx.toPSBT())), keys, request);
}
/** A transaction whose output 0 is the given script. */
function parentOf(script: Uint8Array, amount: bigint) {
  const parent = new btc.Transaction();
  parent.addInput({
    txid: '01'.repeat(32),
    index: 0,
    witnessUtxo: { script: btc.p2wpkh(foreignKey.publicKey).script, amount: 20_000n },
  });
  parent.addOutput({ script, amount });
  parent.sign(foreignKey.privateKey);
  parent.finalize();
  return parent;
}

const foreignP2wpkh = coin(btc.p2wpkh(foreignKey.publicKey).script);
const foreignP2tr = coin(btc.p2tr(xOnly(foreignKey.publicKey)).script);
const nested = btc.p2sh(btc.p2wpkh(foreignKey.publicKey));
const foreignP2sh = coin(nested.script, { redeemScript: nested.redeemScript });
const ownP2wpkh = coin(segwitPayment().script);

function wshOf(publicKey: Uint8Array) {
  const wsh = btc.p2wsh(btc.p2pk(publicKey));
  return coin(wsh.script, { witnessScript: wsh.witnessScript });
}
function leafOf(publicKey: Uint8Array) {
  const { script, tapInternalKey, tapMerkleRoot, tapLeafScript } = btc.p2tr(
    xOnly(foreignKey.publicKey),
    btc.p2tr_pk(xOnly(publicKey)),
    undefined,
    true
  );
  return coin(script, { tapInternalKey, tapMerkleRoot, tapLeafScript });
}
const ownNested = btc.p2sh(btc.p2wpkh(segwitKey.publicKey));
const treeWithOurInternalKey = btc.p2tr(
  xOnly(taprootKey.publicKey),
  btc.p2tr_pk(xOnly(foreignKey.publicKey)),
  undefined,
  true
);

const ownInputs: [string, Input, 'segwit' | 'taproot'][] = [
  ['the payment address', ownP2wpkh, 'segwit'],
  ['the ordinals address, without its internal key', coin(taprootPayment().script), 'taproot'],
  ['a P2PKH of the payment key', coin(btc.p2pkh(segwitKey.publicKey).script), 'segwit'],
  [
    'a P2SH-wrapped P2WPKH of the payment key',
    coin(ownNested.script, { redeemScript: ownNested.redeemScript }),
    'segwit',
  ],
  ['a P2WSH with the payment key', wshOf(segwitKey.publicKey), 'segwit'],
  ['a P2WSH with the ordinals key', wshOf(taprootKey.publicKey), 'taproot'],
  ['a taproot leaf with the payment key', leafOf(segwitKey.publicKey), 'segwit'],
  ['a taproot leaf with the ordinals key', leafOf(taprootKey.publicKey), 'taproot'],
  [
    'a taproot tree under our internal key',
    coin(treeWithOurInternalKey.script, { tapInternalKey: treeWithOurInternalKey.tapInternalKey }),
    'taproot',
  ],
];

describe('which inputs of a request the wallet signs', () => {
  it.each(ownInputs)('names and signs %s', (_, input, key) => {
    const { ownInputs, targets, refusal } = plan([foreignP2wpkh, input]);
    expect(refusal).toBeNull();
    expect(ownInputs).toEqual([1]);
    expect(targets.map(target => [target.position, target.outpoint, target.key])).toEqual([
      [1, `${txid}:1`, key],
    ]);
  });

  it('signs an own input next to foreign inputs of any type', () => {
    const { ownInputs, targets, refusal } = plan([
      foreignP2wpkh,
      foreignP2tr,
      foreignP2sh,
      ownP2wpkh,
      wshOf(foreignKey.publicKey),
      leafOf(foreignKey.publicKey),
    ]);
    expect(refusal).toBeNull();
    expect(ownInputs).toEqual([3]);
    expect(targets).toEqual([
      {
        position: 3,
        key: 'segwit',
        txid,
        vout: 3,
        outpoint: `${txid}:3`,
        script: segwitPayment().script,
        amount: 5_000n,
      },
    ]);
  });

  it('has nothing to sign when no input is ours', () => {
    expect(plan([foreignP2wpkh, foreignP2tr])).toEqual({
      ownInputs: [],
      targets: [],
      refusal: null,
    });
  });

  it('signs only the indexes the site named, each once, and still names the others', () => {
    const { ownInputs, targets } = plan([ownP2wpkh, ownP2wpkh], {
      kind: 'site-named',
      positions: [1, 1],
    });
    expect(ownInputs).toEqual([0, 1]);
    expect(targets.map(({ position }) => position)).toEqual([1]);
  });

  it.each([
    ['holds none of our keys', 0],
    ['is not in the transaction', 7],
    ['is negative', -1],
    ['is not a number', NaN],
  ])('refuses an index the site named that %s', (_, position) => {
    expect(
      plan([foreignP2wpkh, ownP2wpkh], { kind: 'site-named', positions: [1, position] })
    ).toEqual({ ownInputs: [1], targets: [], refusal: signingPlanCopy.noKey(position) });
  });

  it('refuses to sign what is ours while an input cannot be read', () => {
    expect(plan([ownP2wpkh, {}]).refusal).toBe(signingPlanCopy.unreadable(1));
  });

  it('signs a named index next to an input that cannot be read', () => {
    const { targets, refusal } = plan([ownP2wpkh, {}], { kind: 'site-named', positions: [0] });
    expect(refusal).toBeNull();
    expect(targets.map(({ position }) => position)).toEqual([0]);
  });

  it('refuses an input whose two copies of the coin differ', () => {
    const { script } = segwitPayment();
    const parent = parentOf(script, 9_000n);
    const tx = psbtOf([
      {
        txid: parent.id,
        index: 0,
        nonWitnessUtxo: parent.extract(),
        witnessUtxo: { script, amount: 9_000n },
      },
    ]);
    const [input] = getPsbtTxInputs(tx);
    expect(planPsbtSigning([input], keys, { kind: 'own-inputs' }).targets[0].amount).toBe(9_000n);
    for (const witnessUtxo of [
      { script, amount: 5_000n },
      { script: taprootPayment().script, amount: 9_000n },
    ]) {
      const differing = { ...input, witnessUtxo };
      expect(planPsbtSigning([differing], keys, { kind: 'own-inputs' }).refusal).toBe(
        signingPlanCopy.unreadable(0)
      );
    }
  });

  it('signs the inputs a descriptor locks, whose script the PSBT need not carry', () => {
    const wsh = btc.p2wsh(btc.p2ms(1, [foreignKey.publicKey, segwitKey.publicKey]));
    const { targets } = plan([foreignP2wpkh, coin(wsh.script)], {
      kind: 'descriptor',
      positions: [1],
    });
    expect(targets.map(({ position, script }) => [position, bytesToHex(script)])).toEqual([
      [1, bytesToHex(wsh.script)],
    ]);
  });
});

describe('what a request says about its coins', () => {
  it.todo('refuses the same coin at two inputs');
  it.todo('counts a whole parent transaction as proof of the coin, when its hash is the txid');
});
