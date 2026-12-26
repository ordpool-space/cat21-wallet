import { hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { RawPSBTV0, type TransactionInput } from '@scure/btc-signer/psbt';
import { RawOldTx } from '@scure/btc-signer/script';
import {
  foreignKey,
  psbtOf,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';
import {
  isMessageSigned,
  messageCoin,
  messageCoinOf,
  messageOutput,
  signedAt,
} from '@tests/unit/signed-message';
import { verifyBip322Signature } from 'ordpool-sdk/core';

import {
  createBitcoinAddress,
  encodeMessageWitnessData,
  getPsbtTxInputs,
  getPsbtTxOutputs,
  signBip322MessageSimple,
} from '@leather.io/bitcoin';

import { isMessageInput, isMessageOutput } from './message-form';
import type { ParentTransaction } from './parent-transaction';
import { type SigningRequest, planPsbtSigning, signingPlanCopy } from './psbt-signing-plan';

type Input = Parameters<btc.Transaction['addInput']>[0];

const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
const kinds = ['segwit', 'taproot'] as const;
const parents = ['withParent', 'withoutParent'] as const;
const text = 'A text the request does not show';
const refused =
  'This website may be asking you to sign a message as if it were a transaction. The wallet cannot show you that message, so nothing was signed.';
const { ALL, ALL_ANYONECANPAY, DEFAULT, SINGLE, SINGLE_ANYONECANPAY } = btc.SigHash;
const everyType = [DEFAULT, ALL, ALL_ANYONECANPAY, SINGLE, SINGLE_ANYONECANPAY];

function coinOf(script: Uint8Array) {
  return { script, amount: 5_000n };
}
const foreignScript = btc.p2wpkh(foreignKey.publicKey).script;
const foreignCoin: Input = {
  txid: 'cd'.repeat(32),
  index: 0,
  witnessUtxo: coinOf(foreignScript),
};
const coins = {
  segwit: { txid: 'ab'.repeat(32), index: 0, witnessUtxo: coinOf(segwitPayment().script) },
  taproot: { txid: 'ab'.repeat(32), index: 1, witnessUtxo: coinOf(taprootPayment().script) },
};
const payment = { script: foreignScript, amount: 1_000n };
const onlySecond: SigningRequest = { kind: 'site-named', positions: [1] };

function planOf(psbt: Uint8Array, request: SigningRequest = { kind: 'own-inputs' }) {
  const tx = btc.Transaction.fromPSBT(psbt);
  return planPsbtSigning(getPsbtTxInputs(tx), getPsbtTxOutputs(tx), keys, request, everyType);
}
function refusalOf(tx: btc.Transaction, request?: SigningRequest) {
  return planOf(tx.toPSBT(), request).refusal;
}

/** The request for a signature on a message alone, as a transaction of this version. */
function messageRequest(kind: (typeof kinds)[number], version: number) {
  const tx = new btc.Transaction({ version, allowUnknownOutputs: true });
  tx.addInput(messageCoin(text, kind).withoutParent);
  tx.addOutput(messageOutput, true);
  return tx;
}

const requests = (['mainnet', 'testnet'] as const).flatMap(mode =>
  kinds.flatMap(kind => parents.map(parent => [mode, kind, parent] as const))
);

describe('a request that counts as a signature on a message', () => {
  it.each(requests)('is refused on %s for the %s address, %s', (mode, kind, parent) => {
    const coin = messageCoin(text, kind, mode)[parent];
    const alone = psbtOf([coin], [messageOutput]);
    expect(isMessageSigned(signedAt(alone, [0]), coin, [0])).toBe(true);
    expect(refusalOf(alone)).toBe(refused);
    expect(refusalOf(alone, { kind: 'site-named', positions: [0] })).toBe(refused);
    for (const own of kinds) {
      const withCoin = psbtOf([coin, coins[own]], [messageOutput]);
      expect(isMessageSigned(signedAt(withCoin, [0, 1]), coin, [0, 1])).toBe(true);
      expect(refusalOf(withCoin)).toBe(refused);
      expect(refusalOf(withCoin, onlySecond)).toBe(refused);
    }
  });

  it('is one a verifier of simple signatures takes', () => {
    const { address } = taprootPayment();
    if (!address) throw new Error('The test account has no ordinals address');
    // A simple signature is one on a transaction of version 0.
    const request = messageRequest('taproot', 0);
    expect(refusalOf(request)).toBe(refused);
    const signed = signedAt(request, [0]);
    const witness = signed.getInput(0).finalScriptWitness ?? [];
    const signatureBase64 = encodeMessageWitnessData(
      witness.map(item => Buffer.from(item))
    ).toString('base64');
    const answer = verifyBip322Signature({ address, message: text, signatureBase64 });
    expect(answer).toEqual({ ok: true });
  });

  it.each(kinds)('is refused for a %s coin beside the message of another address', own => {
    const { txid, ...theirs } = messageCoinOf(foreignScript, text);
    if (typeof txid !== 'string') throw new Error('The message has no txid');
    for (const nonWitnessUtxo of [theirs.nonWitnessUtxo, undefined]) {
      const tx = psbtOf([{ ...theirs, txid, nonWitnessUtxo }, coins[own]], [messageOutput]);
      expect(isMessageSigned(signedAt(tx, [1]), { txid }, [1])).toBe(true);
      expect(refusalOf(tx)).toBe(refused);
    }
  });

  it.each([0, 1, 2])('is refused in a transaction of version %i', version => {
    expect(refusalOf(messageRequest('segwit', version))).toBe(refused);
  });
});

describe('each line of the rule on its own', () => {
  it.each(kinds)('refuses a %s coin of 0 sats, whatever is paid', kind => {
    const { withoutParent } = messageCoin(text, kind);
    for (const sighashType of everyType) {
      expect(refusalOf(psbtOf([{ ...withoutParent, sighashType }], [payment]))).toBe(refused);
    }
  });

  it('refuses one that a descriptor locks or that is signed already', () => {
    const { script, witnessScript } = btc.p2wsh(btc.p2pk(segwitKey.publicKey));
    const locked = { ...coins.segwit, witnessUtxo: { script, amount: 0n }, witnessScript };
    const request: SigningRequest = { kind: 'descriptor', positions: [0], isOurs: true };
    expect(refusalOf(psbtOf([locked], [payment]), request)).toBe(refused);
    const signed = psbtOf([messageCoin(text, 'segwit').withoutParent], [payment]);
    signed.signIdx(segwitKey.privateKey, 0);
    expect(refusalOf(signed)).toBe(refused);
  });

  it.each(kinds)('refuses a %s coin beside the parent of a message, whatever is paid', own => {
    const theirs = messageCoinOf(foreignScript, text);
    expect(refusalOf(psbtOf([theirs, coins[own]], [payment]))).toBe(refused);
    expect(refusalOf(psbtOf([coins[own], theirs], [payment]))).toBe(refused);
  });

  it.each([DEFAULT, ALL, ALL_ANYONECANPAY])(
    'refuses the output of a message as the only one, type %i',
    sighashType => {
      const noAmount = { ...foreignCoin, witnessUtxo: { script: foreignScript, amount: 0n } };
      for (const first of [noAmount, foreignCoin]) {
        for (const own of kinds) {
          const tx = psbtOf([first, { ...coins[own], sighashType }], [messageOutput]);
          expect(refusalOf(tx)).toBe(refused);
        }
      }
    }
  );

  it.each([SINGLE, SINGLE_ANYONECANPAY])(
    'refuses the output of a message where a signature fixes no other, type %i',
    sighashType => {
      for (const own of kinds) {
        const coin = { ...coins[own], sighashType };
        expect(refusalOf(psbtOf([coin], [messageOutput, payment]))).toBe(refused);
        expect(refusalOf(psbtOf([foreignCoin, coin], [payment, messageOutput]))).toBe(refused);
        expect(refusalOf(psbtOf([coin], [payment, messageOutput]))).toBeNull();
      }
    }
  );

  it.each(kinds)('refuses a %s coin beside the text of a proof of reserves', own => {
    for (const commitment of [`Proof-of-Reserves: ${text}`, '']) {
      for (const at of [0, 1]) {
        const raw = RawPSBTV0.decode(psbtOf([foreignCoin, coins[own]], [payment]).toPSBT());
        expect(planOf(RawPSBTV0.encode(raw)).refusal).toBeNull();
        raw.inputs[at] = { ...raw.inputs[at], porCommitment: utf8ToBytes(commitment) };
        const psbt = RawPSBTV0.encode(raw);
        // The field as BIP 174 writes it: a key of one byte, 0x09, and its value.
        const field = [1, 9, commitment.length, ...utf8ToBytes(commitment)];
        expect(Buffer.from(psbt).includes(Buffer.from(field))).toBe(true);
        expect(planOf(psbt).refusal).toBe(refused);
        expect(planOf(psbt, onlySecond).refusal).toBe(refused);
      }
    }
  });
});

describe('what goes on', () => {
  it.each(kinds)('is a payment of a %s coin with an anchor of 0 sats', own => {
    // Pay to anchor: OP_1 and the two bytes 4e73.
    const script = hexToBytes('51024e73');
    const anchor = { txid: 'ef'.repeat(32), index: 0, witnessUtxo: { script, amount: 0n } };
    expect(refusalOf(psbtOf([coins[own], anchor], [payment]))).toBeNull();
    expect(refusalOf(psbtOf([anchor, coins[own]], [payment]))).toBeNull();
  });

  it('is a payment with an OP_RETURN of 0 sats beside it', () => {
    expect(refusalOf(psbtOf([coins.segwit], [messageOutput, payment]))).toBeNull();
  });

  it('is an OP_RETURN with data, or with an amount, as the only output', () => {
    for (const output of [
      { script: hexToBytes('6a0401020304'), amount: 0n },
      { script: hexToBytes('6a'), amount: 1n },
    ]) {
      expect(refusalOf(psbtOf([coins.segwit], [output]))).toBeNull();
    }
  });

  it('is signMessage, which signs outside of this plan', async () => {
    const { address } = taprootPayment();
    if (!address) throw new Error('The test account has no ordinals address');
    const { signature } = await signBip322MessageSimple({
      address: createBitcoinAddress(address),
      message: text,
      network: 'mainnet',
      signPsbt(psbt) {
        const tx = btc.Transaction.fromPSBT(psbt.toBuffer());
        tx.updateInput(0, { tapInternalKey: taprootKey.publicKey.slice(1) });
        tx.signIdx(taprootKey.privateKey, 0);
        return Promise.resolve(tx);
      },
    });
    const answer = verifyBip322Signature({ address, message: text, signatureBase64: signature });
    expect(answer).toEqual({ ok: true });
  });
});

describe('the parts of the form', () => {
  const parent = RawOldTx.decode(messageCoin(text, 'taproot').parent);
  const [input] = parent.inputs;
  const [output] = parent.outputs;
  const read: TransactionInput = {};

  it('make an input one that carries a message', () => {
    expect(isMessageInput({ ...read, nonWitnessUtxo: parent })).toBe(true);
    expect(isMessageInput({ ...read, porCommitment: new Uint8Array() })).toBe(true);
    expect(isMessageInput(read)).toBe(false);
  });

  it.each<[string, Partial<ParentTransaction>]>([
    ['another version', { version: 1 }],
    [
      'a script as a coinbase has it',
      { inputs: [{ ...input, finalScriptSig: hexToBytes('03a0bb0d') }] },
    ],
    [
      'more than a hash in its script',
      { inputs: [{ ...input, finalScriptSig: hexToBytes(`0020${'11'.repeat(33)}`) }] },
    ],
    ['a coin it spends', { inputs: [{ ...input, txid: hexToBytes('11'.repeat(32)) }] }],
    ['another position', { inputs: [{ ...input, index: 0 }] }],
    ['a second input', { inputs: [input, input] }],
    ['an amount', { outputs: [{ ...output, amount: 1n }] }],
    ['a second output', { outputs: [output, output] }],
  ])('are not there in a parent with %s', (_, changes) => {
    expect(isMessageInput({ ...read, nonWitnessUtxo: { ...parent, ...changes } })).toBe(false);
  });

  it('are the amount and the script of an output', () => {
    expect(isMessageOutput(messageOutput)).toBe(true);
    expect(isMessageOutput({ ...messageOutput, amount: 1n })).toBe(false);
    expect(isMessageOutput({ ...messageOutput, script: hexToBytes('6a00') })).toBe(false);
  });

  it('have one sentence', () => {
    expect(signingPlanCopy.messageNotShown).toBe(refused);
  });
});
