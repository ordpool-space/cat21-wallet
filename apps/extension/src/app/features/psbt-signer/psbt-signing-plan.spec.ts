import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';
import {
  foreignKey,
  psbtOf,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';

import { getPsbtTxInputs } from '@leather.io/bitcoin';

import { coinOnNetworkCopy } from './coin-on-network';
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
function plan(
  inputs: Input[],
  request: SigningRequest = { kind: 'own-inputs' },
  allowedSighash?: number[]
) {
  const tx = psbtOf(inputs.map((input, index) => ({ txid, index, ...input })));
  const psbt = btc.Transaction.fromPSBT(tx.toPSBT());
  return planPsbtSigning(getPsbtTxInputs(psbt), keys, request, allowedSighash);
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
        txid,
        vout: 3,
        outpoint: `${txid}:3`,
        script: segwitPayment().script,
        amount: 5_000n,
        isProven: false,
      },
    ]);
  });

  it.each<[string, SigningRequest]>([
    ['asks for what is ours', { kind: 'own-inputs' }],
    ['names an index', { kind: 'site-named', positions: [0] }],
  ])('refuses a request without an own input that %s', (_, request) => {
    expect(plan([foreignP2wpkh, foreignP2tr], request)).toEqual({
      ownInputs: [],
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
      coins: [],
      targets: [],
      refusal: signingPlanCopy.noKey(position),
    });
  });

  it.each<SigningRequest>([{ kind: 'own-inputs' }, { kind: 'site-named', positions: [0] }])(
    'refuses a request ($kind) with an input that cannot be read',
    request => {
      expect(plan([ownP2wpkh, {}], request).refusal).toBe(signingPlanCopy.unreadable(1));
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
    });
    expect(targets.map(({ position, script }) => [position, bytesToHex(script)])).toEqual([
      [1, bytesToHex(wsh.script)],
    ]);
  });
});

describe('what a request says about its coins', () => {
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
    return planPsbtSigning([{ ...input, ...changes }], keys, { kind: 'own-inputs' }, undefined);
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
    expect(planWith(changes).refusal).toBe(coinOnNetworkCopy.mismatch);
  });
});
