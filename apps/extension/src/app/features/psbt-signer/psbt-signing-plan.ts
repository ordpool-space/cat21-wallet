import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';

import { ecdsaPublicKeyToSchnorr } from '@leather.io/bitcoin';

import type { PsbtSigningPlan, SigningTarget, SpentCoin } from './psbt-signing.types';

export const signingPlanCopy = {
  unreadable: (position: number) =>
    `The coin of input ${position + 1} cannot be read from this request, so nothing was signed.`,
  noKey: (position: number) =>
    `This account has no key for input ${position + 1}, which the request asks it to sign, so nothing was signed.`,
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
  | { kind: 'descriptor'; positions: number[] };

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
 * The coin an input spends as the signer reads it, or `null` when the PSBT does
 * not say: without an outpoint, without its output, or with two copies of the
 * output (`witnessUtxo`, `nonWitnessUtxo`) that differ, because the dialog
 * reads one of them and the signer the other.
 */
export function spentCoinOf(input: TransactionInput): SpentCoin | null {
  if (input.txid == null || input.index == null) return null;
  const full = input.nonWitnessUtxo?.outputs[input.index];
  if (input.nonWitnessUtxo && !full) return null;
  const short = input.witnessUtxo;
  const coin = full ?? short;
  if (!coin) return null;
  if (full && short) {
    const isSameScript = bytesToHex(full.script) === bytesToHex(short.script);
    if (!isSameScript || full.amount !== short.amount) return null;
  }
  const txid = bytesToHex(input.txid);
  return {
    txid,
    vout: input.index,
    outpoint: `${txid}:${input.index}`,
    script: coin.script,
    amount: coin.amount,
  };
}

/**
 * What a request has the wallet sign, from the PSBT alone. The dialog names the
 * coins from it and the signer signs from it, so both see the same inputs. A
 * request that asks for something the wallet cannot read or has no key for is
 * refused as a whole, never signed in part.
 */
export function planPsbtSigning(
  inputs: TransactionInput[],
  keys: OwnPublicKeys,
  request: SigningRequest
): PsbtSigningPlan {
  const keyAt = inputs.length > 0 ? inputs.map(ownKeyReader(keys)) : [];
  const ownInputs = keyAt.flatMap((key, position) => (key ? [position] : []));

  function refuse(refusal: string): PsbtSigningPlan {
    return { ownInputs, targets: [], refusal };
  }

  // Signing "what is ours" needs every input readable: an input the wallet
  // cannot read may be one of its own.
  if (request.kind === 'own-inputs') {
    const unreadable = inputs.findIndex(input => spentCoinOf(input) === null);
    if (unreadable !== -1) return refuse(signingPlanCopy.unreadable(unreadable));
  }

  const positions = request.kind === 'own-inputs' ? ownInputs : [...new Set(request.positions)];
  const targets: SigningTarget[] = [];
  for (const position of positions) {
    const input = inputs.at(position);
    if (!input || !Number.isInteger(position) || position < 0) {
      return refuse(signingPlanCopy.noKey(position));
    }
    // A descriptor's script carries the payment key; the PSBT need not repeat it.
    const key = keyAt[position] ?? (request.kind === 'descriptor' ? 'segwit' : null);
    if (!key) return refuse(signingPlanCopy.noKey(position));
    const coin = spentCoinOf(input);
    if (!coin) return refuse(signingPlanCopy.unreadable(position));
    targets.push({ position, key, ...coin });
  }
  return { ownInputs, targets, refusal: null };
}
