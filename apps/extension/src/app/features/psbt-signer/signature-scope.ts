import { OutScript, SigHash } from '@scure/btc-signer';
import { satRangesOfInput } from 'ordpool-sdk/core';

/**
 * What a signature fixes of the transaction it is made for (BIP 143 and BIP
 * 341, "hashPrevouts" and "hashOutputs" by sighash type): every input or its
 * own one, every output or the one at its own position. The one place that says
 * what others can change after signing; the dialog and the signer read it here.
 */
interface SignatureScope {
  inputs: 'every' | 'own';
  outputs: 'every' | 'own-position';
}

/** An input the wallet signs, with what its signature fixes. */
export interface ScopedInput {
  /** The input's position in the transaction. */
  position: number;
  scope: SignatureScope;
}

const scopes = new Map<number, SignatureScope>([
  [SigHash.DEFAULT, { inputs: 'every', outputs: 'every' }],
  [SigHash.ALL, { inputs: 'every', outputs: 'every' }],
  [SigHash.ALL_ANYONECANPAY, { inputs: 'own', outputs: 'every' }],
  [SigHash.SINGLE, { inputs: 'every', outputs: 'own-position' }],
  [SigHash.SINGLE_ANYONECANPAY, { inputs: 'own', outputs: 'own-position' }],
]);

/**
 * What a signature of this type fixes, or `null` for a type that fixes no
 * output or is not known. An input that names no type takes the default one.
 */
export function signatureScopeOf(sighashType: number | undefined): SignatureScope | null {
  return scopes.get(sighashType ?? SigHash.DEFAULT) ?? null;
}

/**
 * Whether the signature of this input fixes the output at `vout`. Each signature
 * stands for itself: nothing here rests on another one, because the wallet does
 * not know which other signature for a coin is used.
 */
export function isOutputFixed({ position, scope }: ScopedInput, vout: number): boolean {
  return scope.outputs === 'every' || position === vout;
}

/** Whether the signature of this input fixes the whole transaction. */
export function isTransactionFixed({ scope }: ScopedInput): boolean {
  return scope.inputs === 'every' && scope.outputs === 'every';
}

/**
 * Whether the signature of this input fixes the scripts and amounts of all
 * inputs, so that a wrong one makes it invalid. A taproot signature commits to
 * all of them, through the key and through a leaf alike, unless its type has
 * ANYONECANPAY (BIP 341, "Common signature message", `sha_amounts` and
 * `sha_scriptpubkeys`). One for a segwit v0 coin commits to its own only (BIP
 * 143), a legacy one to no amount.
 */
export function isEveryCoinFixed({ scope, script }: ScopedInput & { script: Uint8Array }) {
  return scope.inputs === 'every' && OutScript.decode(script).type === 'tr';
}

/** What sits on a coin: something on one sat (`null`: not known which), a rune, or not known. */
export type PlacedAsset =
  | { kind: 'sat'; offset: bigint | null }
  | { kind: 'rune' }
  | { kind: 'unknown' };

interface LandingArgs {
  /** The input that spends the coin. */
  signed: ScopedInput;
  asset: PlacedAsset;
  /** The amounts of every input and output, in the order of the transaction. */
  inputAmounts: readonly bigint[];
  outputAmounts: readonly bigint[];
}

/**
 * Whether an asset on a coin the wallet signs goes, in every transaction that
 * can use the signature, where it goes in this one. A sat goes by its place
 * among the sats of all inputs (ord's first-in first-out rule), so every input
 * and every output up to its own has to be fixed. Runes go by the runestone or to the first output that can
 * hold them, so all outputs have to be. An asset nobody could name is certain
 * only where nothing can change.
 */
export function isLandingCertain(args: LandingArgs): boolean {
  const { asset, signed, inputAmounts, outputAmounts } = args;
  if (signed.scope.inputs !== 'every') return false;
  if (isTransactionFixed(signed)) return true;
  if (asset.kind !== 'sat') return false;
  const { offset } = asset;
  const ways = satRangesOfInput(
    {
      inputValues: inputAmounts,
      outputs: outputAmounts.map(value => ({ value, script: '', address: null })),
    },
    signed.position
  );
  // Without a known place the last sat of the coin decides: it goes the farthest.
  const way = ways.find(({ to }) => offset !== null && offset < to) ?? ways.at(-1);
  if (!way || way.vout === null) return false;
  return outputAmounts.slice(0, way.vout + 1).every((_, vout) => isOutputFixed(signed, vout));
}
