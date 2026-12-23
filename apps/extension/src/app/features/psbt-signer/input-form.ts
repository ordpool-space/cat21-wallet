import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { tapLeafHash } from '@scure/btc-signer/payment';
import type { TransactionInput } from '@scure/btc-signer/psbt';
import { compareBytes, tagSchnorr } from '@scure/btc-signer/utils';

import { ecdsaPublicKeyToSchnorr } from '@leather.io/bitcoin';

/** How a coin that one of our keys signs for can be spent. */
export interface InputForm {
  /** `our-key`: by our key alone. `own-rules`: also by others, or only under conditions. */
  spentBy: 'our-key' | 'own-rules';
  /** A legacy signature does not cover the coin's amount. */
  coversAmount: boolean;
}

function isSame(a: Uint8Array | undefined, b: Uint8Array): boolean {
  return a !== undefined && bytesToHex(a) === bytesToHex(b);
}
function hash160(bytes: Uint8Array) {
  return ripemd160(sha256(bytes));
}

/** Whether a script names one of these as an item of its own. */
function hasItem(script: Uint8Array, items: Uint8Array[]): boolean {
  return btc.Script.decode(script).some(
    item => item instanceof Uint8Array && items.some(wanted => isSame(item, wanted))
  );
}

type TapLeaf = NonNullable<TransactionInput['tapLeafScript']>[number];

/**
 * Whether an output key commits to this leaf: the control block leads from the
 * leaf to the root, and the root with the internal key to the output key (BIP
 * 341, "Script validation rules").
 */
function isLeafOf(outputKey: Uint8Array, [{ version, internalKey, merklePath }, leaf]: TapLeaf) {
  const leafVersion = leaf[leaf.length - 1];
  let root = tapLeafHash(leaf.subarray(0, -1), leafVersion);
  for (const node of merklePath) {
    const [left, right] = compareBytes(root, node) < 0 ? [root, node] : [node, root];
    root = tagSchnorr('TapBranch', left, right);
  }
  const [tweaked, parity] = btc.utils.taprootTweakPubkey(internalKey, root);
  return isSame(tweaked, outputKey) && version === leafVersion + parity;
}

/** Whether an input names a taproot leaf that the coin with this output script does not have. */
export function hasForeignLeaf({ tapLeafScript = [] }: TransactionInput, script: Uint8Array) {
  if (tapLeafScript.length === 0) return false;
  try {
    const output = btc.OutScript.decode(script);
    return output.type !== 'tr' || !tapLeafScript.every(leaf => isLeafOf(output.pubkey, leaf));
  } catch {
    // Leaves and an output script that cannot be read do not belong together.
    return true;
  }
}

function taprootForm(
  { tapInternalKey, tapLeafScript = [], tapMerkleRoot }: TransactionInput,
  outputKey: Uint8Array,
  xOnly: Uint8Array
): InputForm | null {
  const isInternalKeyOurs = !tapInternalKey || isSame(tapInternalKey, xOnly);
  const hasScripts = tapLeafScript.length > 0 || !!tapMerkleRoot?.length;
  function isOutputOf(root: Uint8Array) {
    return isSame(btc.utils.taprootTweakPubkey(xOnly, root)[0], outputKey);
  }
  if (!hasScripts) {
    return isInternalKeyOurs && isOutputOf(new Uint8Array())
      ? { spentBy: 'our-key', coversAmount: true }
      : null;
  }
  const isOurKeyPath =
    isSame(tapInternalKey, xOnly) && isOutputOf(tapMerkleRoot ?? new Uint8Array());
  if (!tapLeafScript.every(leaf => isLeafOf(outputKey, leaf))) return null;
  const ourLeaves = tapLeafScript.filter(([, script]) => hasItem(script.subarray(0, -1), [xOnly]));
  return isOurKeyPath || ourLeaves.length > 0 ? { spentBy: 'own-rules', coversAmount: true } : null;
}

/** The form of an output script, or of what it wraps: `inner` is the script its hash stands for. */
function hashedForm(
  output: ReturnType<typeof btc.OutScript.decode>,
  input: TransactionInput,
  publicKey: Uint8Array
): InputForm | null {
  if (output.type === 'wpkh' || output.type === 'pkh') {
    return isSame(output.hash, hash160(publicKey))
      ? { spentBy: 'our-key', coversAmount: output.type === 'wpkh' }
      : null;
  }
  if (output.type !== 'wsh') return null;
  const { witnessScript } = input;
  if (!witnessScript || !isSame(output.hash, sha256(witnessScript))) return null;
  return hasItem(witnessScript, [publicKey, hash160(publicKey)])
    ? { spentBy: 'own-rules', coversAmount: true }
    : null;
}

/**
 * How the coin of `input` can be spent, where `publicKey` is the key of ours
 * its scripts name. `null` when the request does not show it: a script is
 * missing, does not belong to the coin, or has no address.
 */
export function inputFormOf(
  input: TransactionInput,
  script: Uint8Array,
  publicKey: Uint8Array
): InputForm | null {
  try {
    const output = btc.OutScript.decode(script);
    if (output.type === 'tr') {
      return taprootForm(input, output.pubkey, ecdsaPublicKeyToSchnorr(publicKey));
    }
    if (output.type !== 'sh') return hashedForm(output, input, publicKey);
    const { redeemScript } = input;
    if (!redeemScript || !isSame(output.hash, hash160(redeemScript))) return null;
    const wrapped = btc.OutScript.decode(redeemScript);
    if (wrapped.type === 'wpkh' || wrapped.type === 'wsh') {
      return hashedForm(wrapped, input, publicKey);
    }
    return hasItem(redeemScript, [publicKey, hash160(publicKey)])
      ? { spentBy: 'own-rules', coversAmount: false }
      : null;
  } catch {
    // A script that cannot be decoded says nothing about how the coin is spent.
    return null;
  }
}
