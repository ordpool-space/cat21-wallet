import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import type { TransactionInput, TransactionOutput } from '@scure/btc-signer/psbt';

import { ecdsaPublicKeyToSchnorr, isDisallowedSighash } from '@leather.io/bitcoin';

import { isSignedBefore } from './existing-signature';
import { hasForeignLeaf, inputFormOf } from './input-form';
import { isMessageInput, isMessageOutput } from './message-form';
import { txidOf } from './parent-transaction';
import type { PsbtSigningPlan, SigningTarget, SpentCoin } from './psbt-signing.types';
import { isEveryCoinFixed, isOutputFixed, signatureScopeOf } from './signature-scope';

/** @knipignore -- the specs compare the sentences with it. */
export const signingPlanCopy = {
  noCoinData: 'This request does not say which coins it spends, so nothing was signed.',
  describedTwice: 'This request describes a coin in two different ways, so nothing was signed.',
  noKey: (position: number) =>
    `This account has no key for input ${position + 1}, which the request asks it to sign, so nothing was signed.`,
  noOwnCoin: 'This request has no coin this wallet can sign, so nothing was signed.',
  sameCoinTwice: 'This request spends the same coin twice, so nothing was signed.',
  sighashNotAllowed:
    'This request asks for a kind of signature this wallet does not give, so nothing was signed.',
  noFixedOutput:
    'This request asks for a signature that fixes no output of the transaction, so nothing was signed.',
  formUnknown: (position: number) =>
    `This request does not show how the coin of input ${position + 1} can be spent, so nothing was signed.`,
  noParent: (position: number) =>
    `This request does not carry the transaction the coin of input ${position + 1} comes from, so its amount is not certain and nothing was signed.`,
  messageNotShown:
    'This website may be asking you to sign a message as if it were a transaction. The wallet cannot show you that message, so nothing was signed.',
  notInDescriptor:
    'This account is not part of the descriptor in this request, so nothing was signed.',
};

/** The compressed public keys of the account's payment and ordinals addresses (0/0). */
export interface OwnPublicKeys {
  segwit: Uint8Array;
  taproot: Uint8Array;
}

/**
 * Which inputs the request asks the wallet to sign: the positions the site
 * named (or, for a descriptor, the positions it locks), else every own input.
 */
export type SigningRequest =
  | { kind: 'own-inputs' }
  | { kind: 'site-named'; positions: number[] }
  | { kind: 'descriptor'; positions: number[]; isOurs: boolean };

/** What a request without a descriptor asks for: the inputs the site named, or what is ours. */
export function signingRequestOf(signAtIndex: number[] | undefined): SigningRequest {
  return signAtIndex ? { kind: 'site-named', positions: signAtIndex } : { kind: 'own-inputs' };
}

/**
 * The byte strings by which a script names a key: the x-only key (also part of
 * the compressed form), the hash of the compressed key, and the taproot output
 * key that commits to the key alone.
 */
function namesOfKey(publicKey: Uint8Array): string[] {
  const xOnly = ecdsaPublicKeyToSchnorr(publicKey);
  const [outputKey] = btc.utils.taprootTweakPubkey(xOnly, new Uint8Array());
  return [xOnly, ripemd160(sha256(publicKey)), outputKey].map(bytesToHex);
}

function containsBytes(scriptHex: string, bytesHex: string): boolean {
  let at = scriptHex.indexOf(bytesHex);
  while (at !== -1 && at % 2 !== 0) at = scriptHex.indexOf(bytesHex, at + 1);
  return at !== -1;
}

/** Every script an input shows, the taproot internal key included. */
function scriptsOf(input: TransactionInput): Uint8Array[] {
  return [
    input.witnessUtxo?.script,
    input.index == null ? undefined : input.nonWitnessUtxo?.outputs[input.index]?.script,
    input.redeemScript,
    input.witnessScript,
    input.tapInternalKey,
    ...(input.tapLeafScript ?? []).map(([, script]) => script),
  ].filter(script => script != null);
}

/** Which of our keys an input's scripts name; the signer tries the payment key first. */
function ownKeyReader(keys: OwnPublicKeys) {
  const segwitNames = namesOfKey(keys.segwit);
  const taprootNames = namesOfKey(keys.taproot);
  return (input: TransactionInput): SigningTarget['key'] | null => {
    const scripts = scriptsOf(input).map(script => bytesToHex(script));
    function isIn(name: string) {
      return scripts.some(script => containsBytes(script, name));
    }
    if (segwitNames.some(isIn)) return 'segwit';
    if (taprootNames.some(isIn)) return 'taproot';
    return null;
  };
}

/**
 * The coin an input spends as the signer reads it, or why it cannot be read:
 * the PSBT does not say (no outpoint, no output), or it contradicts itself (a
 * parent transaction with another hash, or two copies of the output,
 * `witnessUtxo` and `nonWitnessUtxo`, that differ).
 */
export function readSpentCoin(input: TransactionInput): { coin: SpentCoin } | { refusal: string } {
  const { txid, index, nonWitnessUtxo: parent, witnessUtxo: short } = input;
  const full = index == null ? undefined : parent?.outputs[index];
  const output = full ?? short;
  if (txid == null || index == null || !output) {
    return { refusal: signingPlanCopy.noCoinData };
  }
  const parentTxid = bytesToHex(txid);
  const isOtherParent = parent !== undefined && (!full || txidOf(parent) !== parentTxid);
  const isOtherCopy =
    full !== undefined &&
    short !== undefined &&
    (bytesToHex(full.script) !== bytesToHex(short.script) || full.amount !== short.amount);
  if (isOtherParent || isOtherCopy) return { refusal: signingPlanCopy.describedTwice };
  return {
    coin: {
      txid: parentTxid,
      vout: index,
      outpoint: `${parentTxid}:${index}`,
      script: output.script,
      amount: output.amount,
      isProven: parent !== undefined,
    },
  };
}

/**
 * What a request has the wallet sign, from the PSBT alone. The dialog names the
 * coins from it and the signer signs from it, so both see the same inputs. A
 * request is signed as asked or refused as a whole: every input has to say
 * which coin it spends, each coin is spent once, at least one is ours, and each
 * one the wallet signs has our key, a form and an amount the request proves, and
 * a sighash type that fixes an output and that the request may use. Nothing is
 * signed that can count as a signature on a message whose text the dialog does
 * not have (BIP 322 and BIP 127): no coin of 0 sats, which is what such a
 * signature spends, no coin beside an input that carries the message, and
 * nothing that fixes the output of a signed message and no other.
 */
export function planPsbtSigning(
  inputs: TransactionInput[],
  outputs: TransactionOutput[],
  keys: OwnPublicKeys,
  request: SigningRequest,
  allowedSighash: number[] | undefined
): PsbtSigningPlan {
  const keyAt = inputs.length > 0 ? inputs.map(ownKeyReader(keys)) : [];
  const ownInputs = keyAt.flatMap((key, position) => (key ? [position] : []));
  const coins: SpentCoin[] = [];

  function refuse(refusal: string): PsbtSigningPlan {
    return {
      ownInputs,
      ownRules: [],
      coins: [],
      signedBefore: [],
      targets: [],
      areCoinsFixed: false,
      refusal,
    };
  }
  if (request.kind === 'descriptor' && !request.isOurs) {
    return refuse(signingPlanCopy.notInDescriptor);
  }

  if (inputs.some(isMessageInput)) return refuse(signingPlanCopy.messageNotShown);

  for (const input of inputs) {
    const read = readSpentCoin(input);
    if ('refusal' in read) return refuse(read.refusal);
    coins.push(read.coin);
  }
  if (new Set(coins.map(({ outpoint }) => outpoint)).size !== coins.length) {
    return refuse(signingPlanCopy.sameCoinTwice);
  }

  const foreignLeaf = inputs.findIndex((input, at) => hasForeignLeaf(input, coins[at].script));
  if (foreignLeaf !== -1) return refuse(signingPlanCopy.formUnknown(foreignLeaf));

  const positions =
    request.kind === 'own-inputs'
      ? ownInputs
      : [...new Set(request.positions)].sort((a, b) => a - b);
  // A descriptor's script carries the payment key; the PSBT need not repeat it.
  if (positions.length === 0 || (request.kind !== 'descriptor' && ownInputs.length === 0)) {
    return refuse(signingPlanCopy.noOwnCoin);
  }
  function formAt(position: number, key: SigningTarget['key']) {
    return inputFormOf(inputs[position], coins[position].script, keys[key]);
  }
  const targets: SigningTarget[] = [];
  for (const position of positions) {
    const coin = position < 0 ? undefined : coins.at(position);
    const key = keyAt[position] ?? (request.kind === 'descriptor' ? 'segwit' : null);
    if (!coin || !key) return refuse(signingPlanCopy.noKey(position));
    const { sighashType } = inputs[position];
    if (isDisallowedSighash(sighashType, allowedSighash)) {
      return refuse(signingPlanCopy.sighashNotAllowed);
    }
    const scope = signatureScopeOf(sighashType);
    if (!scope || (scope.outputs === 'own-position' && position >= outputs.length)) {
      return refuse(signingPlanCopy.noFixedOutput);
    }
    const [fixed, ...others] = outputs.filter((_, at) => isOutputFixed({ position, scope }, at));
    const isMessage = others.length === 0 && fixed !== undefined && isMessageOutput(fixed);
    if (coin.amount === 0n || isMessage) return refuse(signingPlanCopy.messageNotShown);
    // The descriptor itself gives the script of the inputs it locks.
    const form =
      request.kind === 'descriptor'
        ? { spentBy: 'own-rules' as const, coversAmount: true }
        : formAt(position, key);
    if (!form) return refuse(signingPlanCopy.formUnknown(position));
    if (!form.coversAmount && !coin.isProven) return refuse(signingPlanCopy.noParent(position));
    targets.push({ position, key, sighashType, scope, spentBy: form.spentBy, ...coin });
  }
  const signedBefore = positions.filter(position => isSignedBefore(inputs[position], keys));
  const ownRules = ownInputs.filter(position => {
    const key = keyAt[position];
    return key && formAt(position, key)?.spentBy === 'own-rules';
  });
  if (request.kind === 'descriptor') ownRules.push(...positions);
  const toSign = targets.filter(({ position }) => !signedBefore.includes(position));
  const isAnySignedBefore =
    signedBefore.length > 0 || ownInputs.some(position => isSignedBefore(inputs[position], keys));
  return {
    ownInputs,
    ownRules: [...new Set(ownRules)],
    coins,
    signedBefore,
    targets: toSign,
    areCoinsFixed: toSign.length > 0 && !isAnySignedBefore && toSign.every(isEveryCoinFixed),
    refusal: null,
  };
}

/**
 * The coins the dialog compares with the network. A request refused as a hidden message has no
 * coins in its plan, but what it says about them is still on screen.
 */
export function coinsToCompare(plan: PsbtSigningPlan, inputs: TransactionInput[]): SpentCoin[] {
  if (plan.refusal !== signingPlanCopy.messageNotShown) return plan.coins;
  return inputs.flatMap(input => {
    const read = readSpentCoin(input);
    return 'coin' in read ? [read.coin] : [];
  });
}
