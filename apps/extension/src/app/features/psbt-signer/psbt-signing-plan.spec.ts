import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';
import { txidNamed } from '@tests/unit/esplora-tx-fetch';
import {
  foreignKey,
  psbtOf,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';

import { getPsbtTxInputs, getPsbtTxOutputs } from '@leather.io/bitcoin';

import { type SigningRequest, planPsbtSigning, signingPlanCopy } from './psbt-signing-plan';

const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
const txid = 'ab'.repeat(32);
/** The one output of a request without outputs of its own. */
const outputs = getPsbtTxOutputs(psbtOf([]));

type Input = Parameters<btc.Transaction['addInput']>[0];

function xOnly(publicKey: Uint8Array) {
  return publicKey.slice(1);
}
function coin(script: Uint8Array, extra: Input = {}): Input {
  return { witnessUtxo: { script, amount: 5_000n }, ...extra };
}
function plan(
  inputs: Input[],
  request: SigningRequest = { kind: 'own-inputs' },
  allowedSighash?: number[]
) {
  const tx = psbtOf(inputs.map((input, index) => ({ txid, index, ...input })));
  const psbt = btc.Transaction.fromPSBT(tx.toPSBT());
  return planPsbtSigning(
    getPsbtTxInputs(psbt),
    getPsbtTxOutputs(psbt),
    keys,
    request,
    allowedSighash
  );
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
    coin(treeWithOurInternalKey.script, {
      tapInternalKey: treeWithOurInternalKey.tapInternalKey,
      tapMerkleRoot: treeWithOurInternalKey.tapMerkleRoot,
    }),
    'taproot',
  ],
];

describe('which inputs of a request the wallet signs', () => {
  it.each(ownInputs)('names and signs %s', (_, input, key) => {
    const { ownInputs, targets, refusal } = plan([foreignP2wpkh, input]);
    expect(refusal).toBeNull();
    expect(ownInputs).toEqual([1]);
    expect(targets.map(target => [target.position, target.outpoint, target.key])).toEqual([
      [1, `${txidNamed(txid)}:1`, key],
    ]);
  });

  it('signs an own input next to foreign inputs of any type', () => {
    const { ownInputs, coins, targets, refusal } = plan([
      foreignP2wpkh,
      foreignP2tr,
      foreignP2sh,
      ownP2wpkh,
      wshOf(foreignKey.publicKey),
      leafOf(foreignKey.publicKey),
    ]);
    expect(refusal).toBeNull();
    expect(coins.map(({ vout }) => vout)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(ownInputs).toEqual([3]);
    expect(targets).toEqual([
      {
        position: 3,
        key: 'segwit',
        txid: txidNamed(txid),
        vout: 3,
        outpoint: `${txidNamed(txid)}:3`,
        script: segwitPayment().script,
        amount: 5_000n,
        isProven: false,
        sighashType: undefined,
        scope: { inputs: 'every', outputs: 'every' },
        spentBy: 'our-key',
      },
    ]);
  });

  it.each<[string, SigningRequest]>([
    ['asks for what is ours', { kind: 'own-inputs' }],
    ['names an index', { kind: 'site-named', positions: [0] }],
  ])('refuses a request without an own input that %s', (_, request) => {
    expect(plan([foreignP2wpkh, foreignP2tr], request)).toEqual({
      ownInputs: [],
      ownRules: [],
      signedBefore: [],
      areCoinsFixed: false,
      coins: [],
      targets: [],
      refusal: signingPlanCopy.noOwnCoin,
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
    ).toEqual({
      ownInputs: [1],
      ownRules: [],
      signedBefore: [],
      areCoinsFixed: false,
      coins: [],
      targets: [],
      refusal: signingPlanCopy.noKey(position),
    });
  });

  it.each<SigningRequest>([{ kind: 'own-inputs' }, { kind: 'site-named', positions: [0] }])(
    'refuses a request ($kind) with an input that cannot be read',
    request => {
      expect(plan([ownP2wpkh, {}], request).refusal).toBe(signingPlanCopy.noCoinData);
    }
  );

  it('refuses a sighash type of an input it signs unless the request may use it', () => {
    const sighashType = btc.SigHash.SINGLE_ANYONECANPAY;
    const single = { ...ownP2wpkh, sighashType };
    expect(plan([single]).refusal).toBe(signingPlanCopy.sighashNotAllowed);
    expect(plan([single], undefined, [btc.SigHash.SINGLE]).refusal).toBe(
      signingPlanCopy.sighashNotAllowed
    );
    expect(plan([single], undefined, [sighashType]).refusal).toBeNull();
    expect(plan([ownP2wpkh, { ...foreignP2wpkh, sighashType }]).refusal).toBeNull();
    for (const allowed of [btc.SigHash.DEFAULT, btc.SigHash.ALL]) {
      expect(plan([{ ...ownP2wpkh, sighashType: allowed }]).refusal).toBeNull();
    }
  });

  it('signs the inputs a descriptor locks, whose script the PSBT need not carry', () => {
    const wsh = btc.p2wsh(btc.p2ms(1, [foreignKey.publicKey, segwitKey.publicKey]));
    const { targets } = plan([foreignP2wpkh, coin(wsh.script)], {
      kind: 'descriptor',
      positions: [1],
      isOurs: true,
    });
    expect(targets.map(({ position, script }) => [position, bytesToHex(script)])).toEqual([
      [1, bytesToHex(wsh.script)],
    ]);
  });
});

describe('what a request has to show about a coin the wallet signs', () => {
  const legacy = btc.p2pkh(segwitKey.publicKey).script;

  it('is the whole parent transaction of a legacy one, with the amount it has there', () => {
    expect(plan([coin(legacy)]).refusal).toBe(signingPlanCopy.noParent(0));
    const parent = parentOf(legacy, 9_000n);
    const full = { txid: parent.id, index: 0, nonWitnessUtxo: parent.extract() };
    const { targets, refusal } = plan([full]);
    expect(refusal).toBeNull();
    expect(targets.map(({ amount, spentBy }) => [amount, spentBy])).toEqual([[9_000n, 'our-key']]);
    const [input] = getPsbtTxInputs(psbtOf([full]));
    const differing = { ...input, witnessUtxo: { script: legacy, amount: 5_000n } };
    expect(
      planPsbtSigning([differing], outputs, keys, { kind: 'own-inputs' }, undefined).refusal
    ).toBe(signingPlanCopy.describedTwice);
  });

  it('is how it can be spent', () => {
    const { tapInternalKey } = treeWithOurInternalKey;
    expect(plan([coin(treeWithOurInternalKey.script, { tapInternalKey })]).refusal).toBe(
      signingPlanCopy.formUnknown(0)
    );
  });

  it('leaves an own input that is not signed out of it', () => {
    const request: SigningRequest = { kind: 'site-named', positions: [1] };
    const { ownInputs, refusal, targets } = plan([coin(legacy), ownP2wpkh], request);
    expect(refusal).toBeNull();
    expect(ownInputs).toEqual([0, 1]);
    expect(targets.map(({ position }) => position)).toEqual([1]);
  });

  it('names a coin with its own rules, signed or not', () => {
    const request: SigningRequest = { kind: 'site-named', positions: [1] };
    const inputs = [wshOf(segwitKey.publicKey), wshOf(segwitKey.publicKey), foreignP2wpkh];
    expect(plan(inputs, request).ownRules).toEqual([0, 1]);
  });

  it('is nothing for an input that is final or carries a signature of ours', () => {
    const tx = psbtOf([0, 1, 2].map(index => ({ txid, index, ...ownP2wpkh })));
    tx.signIdx(segwitKey.privateKey, 0);
    tx.signIdx(segwitKey.privateKey, 1);
    tx.finalizeIdx(0);
    const { signedBefore, targets } = planPsbtSigning(
      getPsbtTxInputs(tx),
      outputs,
      keys,
      { kind: 'own-inputs' },
      undefined
    );
    expect(signedBefore).toEqual([0, 1]);
    expect(targets.map(({ position }) => position)).toEqual([2]);
  });

  it.each([btc.SigHash.NONE, btc.SigHash.NONE_ANYONECANPAY])(
    'is an output its signature fixes: type %i is refused, also when it is allowed',
    sighashType => {
      const input = { ...ownP2wpkh, sighashType };
      expect(plan([input]).refusal).toBe(signingPlanCopy.sighashNotAllowed);
      expect(plan([input], undefined, [sighashType]).refusal).toBe(signingPlanCopy.noFixedOutput);
    }
  );

  it.each([btc.SigHash.SINGLE, btc.SigHash.SINGLE_ANYONECANPAY])(
    'is the output at the position of an input with type %i',
    sighashType => {
      const input = { ...ownP2wpkh, sighashType };
      expect(plan([input], undefined, [sighashType]).refusal).toBeNull();
      expect(plan([foreignP2wpkh, input], undefined, [sighashType]).refusal).toBe(
        signingPlanCopy.noFixedOutput
      );
    }
  );

  it('is a descriptor that names our key', () => {
    const request: SigningRequest = { kind: 'descriptor', positions: [0], isOurs: false };
    expect(plan([wshOf(segwitKey.publicKey)], request).refusal).toBe(
      signingPlanCopy.notInDescriptor
    );
  });
});

describe('whether the signatures are invalid for any other coin', () => {
  const { ALL, ALL_ANYONECANPAY, DEFAULT, SINGLE, SINGLE_ANYONECANPAY } = btc.SigHash;
  const ordinals = coin(taprootPayment().script);
  const leaf = leafOf(taprootKey.publicKey);
  function areFixed(inputs: Input[], request?: SigningRequest) {
    const allowed = [ALL_ANYONECANPAY, SINGLE, SINGLE_ANYONECANPAY];
    const { areCoinsFixed, refusal } = plan(inputs, request, allowed);
    expect(refusal).toBeNull();
    return areCoinsFixed;
  }

  it.each([
    ['the key', ordinals],
    ['a leaf', leaf],
  ])('is so for %s of taproot without ANYONECANPAY', (_, input) => {
    for (const sighashType of [undefined, DEFAULT, ALL, SINGLE]) {
      expect(areFixed([{ ...input, sighashType }, foreignP2wpkh])).toBe(true);
    }
    for (const sighashType of [ALL_ANYONECANPAY, SINGLE_ANYONECANPAY]) {
      expect(areFixed([{ ...input, sighashType }])).toBe(false);
    }
  });

  it.each([
    ['P2WPKH', ownP2wpkh],
    ['P2WSH', wshOf(segwitKey.publicKey)],
    ['P2SH-P2WPKH', coin(ownNested.script, { redeemScript: ownNested.redeemScript })],
    ['the key of taproot with ANYONECANPAY', { ...ordinals, sighashType: ALL_ANYONECANPAY }],
    ['a leaf with ANYONECANPAY', { ...leaf, sighashType: ALL_ANYONECANPAY }],
  ])('is not so with one signature for %s', (_, input) => {
    expect(areFixed([ordinals, input])).toBe(false);
    expect(areFixed([leaf, input])).toBe(false);
    // Left out, it makes no signature.
    expect(areFixed([ordinals, input], { kind: 'site-named', positions: [0] })).toBe(true);
  });

  it('is not so next to an input that carries a signature of ours', () => {
    const tx = psbtOf([ownP2wpkh, ordinals].map((input, index) => ({ txid, index, ...input })));
    tx.signIdx(segwitKey.privateKey, 0);
    const inputs = getPsbtTxInputs(tx);
    expect(planPsbtSigning(inputs, outputs, keys, { kind: 'own-inputs' }, undefined)).toMatchObject(
      {
        signedBefore: [0],
        areCoinsFixed: false,
      }
    );
  });

  it('is not so either when the site did not name that input', () => {
    const tx = psbtOf([ordinals, ownP2wpkh].map((input, index) => ({ txid, index, ...input })));
    const request: SigningRequest = { kind: 'site-named', positions: [0] };
    function areFixedNow() {
      const { areCoinsFixed, refusal } = planPsbtSigning(
        getPsbtTxInputs(tx),
        outputs,
        keys,
        request,
        undefined
      );
      return { areCoinsFixed, refusal };
    }
    expect(areFixedNow()).toEqual({ areCoinsFixed: true, refusal: null });
    tx.signIdx(segwitKey.privateKey, 1);
    expect(areFixedNow()).toEqual({ areCoinsFixed: false, refusal: null });
  });
});

describe('what a request says about its coins', () => {
  it('refuses a leaf that is not part of the coin, at any input', () => {
    const { tapLeafScript } = leafOf(foreignKey.publicKey);
    for (const input of [foreignP2tr, coin(taprootPayment().script)]) {
      const { refusal } = plan([ownP2wpkh, { ...input, tapLeafScript }], {
        kind: 'site-named',
        positions: [0],
      });
      expect(refusal).toBe(signingPlanCopy.formUnknown(1));
    }
  });

  it('refuses the same coin at two inputs', () => {
    expect(plan([ownP2wpkh, { ...ownP2wpkh, index: 0 }]).refusal).toBe(
      signingPlanCopy.sameCoinTwice
    );
    expect(plan([ownP2wpkh, { ...ownP2wpkh, index: 0, txid: 'cd'.repeat(32) }]).refusal).toBeNull();
  });

  const { script } = segwitPayment();
  const amount = 9_000n;
  const parent = parentOf(script, amount);
  const [input] = getPsbtTxInputs(
    psbtOf([
      {
        txid: parent.id,
        index: 0,
        nonWitnessUtxo: parent.extract(),
        witnessUtxo: { script, amount },
      },
    ])
  );
  function planWith(changes: Partial<TransactionInput>) {
    return planPsbtSigning(
      [{ ...input, ...changes }],
      outputs,
      keys,
      { kind: 'own-inputs' },
      undefined
    );
  }

  it('takes the whole parent transaction as proof of the coin', () => {
    const outpoint = `${parent.id}:0`;
    const coin = { txid: parent.id, vout: 0, outpoint, script, amount };
    expect(planWith({}).coins).toEqual([{ ...coin, isProven: true }]);
    expect(planWith({ witnessUtxo: undefined }).coins).toEqual([{ ...coin, isProven: true }]);
    expect(planWith({ nonWitnessUtxo: undefined }).coins).toEqual([{ ...coin, isProven: false }]);
  });

  it.each<[string, Partial<TransactionInput>]>([
    ['has another txid', { txid: hexToBytes('cd'.repeat(32)) }],
    ['has no such output', { index: 1 }],
    ['has another amount', { witnessUtxo: { script, amount: 5_000n } }],
    ['has another script', { witnessUtxo: { script: taprootPayment().script, amount } }],
  ])('refuses an input whose parent transaction %s', (_, changes) => {
    expect(planWith(changes).refusal).toBe(signingPlanCopy.describedTwice);
  });
});
