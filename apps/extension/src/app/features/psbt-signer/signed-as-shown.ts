import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { OutScript, SigHash, type Transaction } from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';
import { RawOldTx } from '@scure/btc-signer/script';

import { isFinalInput } from './existing-signature';
import type {
  CoinAtInput,
  RequestApproval,
  ShownRequest,
  WalletAddresses,
} from './psbt-signing.types';
import { whatCanChangeCopy } from './what-can-change';

/** @knipignore -- the spec compares the sentence with it. */
export const signedAsShownCopy = {
  differs: 'The signature differs from what this request showed, so nothing was handed out.',
};

/**
 * The signatures of an input as `<which>:<signature>`, and the sighash type
 * each one names in its own bytes: the last byte of an ECDSA signature, the
 * 65th of a taproot one, whose 64-byte form is the default type.
 */
function signaturesOf(input: TransactionInput): Map<string, number> {
  const signatures = new Map<string, number>();
  for (const [publicKey, signature] of input.partialSig ?? []) {
    signatures.set(
      `${bytesToHex(publicKey)}:${bytesToHex(signature)}`,
      signature[signature.length - 1]
    );
  }
  function addTaproot(which: string, signature: Uint8Array) {
    signatures.set(`${which}:${bytesToHex(signature)}`, signature[64] ?? SigHash.DEFAULT);
  }
  if (input.tapKeySig) addTaproot('key', input.tapKeySig);
  for (const [{ leafHash, pubKey }, signature] of input.tapScriptSig ?? []) {
    addTaproot(`${bytesToHex(pubKey)}:${bytesToHex(leafHash)}`, signature);
  }
  return signatures;
}

/** Without a named type an ECDSA signature is ALL and a taproot one DEFAULT; both fix everything. */
function isTypeShown(shown: number | undefined, signed: number): boolean {
  const isDefault = !shown;
  return isDefault ? signed === SigHash.DEFAULT || signed === SigHash.ALL : signed === shown;
}

function coinOf({ index, nonWitnessUtxo, witnessUtxo }: TransactionInput) {
  const parentOutput = index === undefined ? undefined : nonWitnessUtxo?.outputs[index];
  return parentOutput ?? witnessUtxo;
}

function outpointOf({ index, txid }: TransactionInput): string | null {
  return txid === undefined ? null : `${bytesToHex(txid)}:${index}`;
}

/** Whether the input carries the very transaction its coin comes from. */
function isParentProven({ nonWitnessUtxo, txid }: TransactionInput): boolean {
  if (!nonWitnessUtxo || !txid) return false;
  const hash = sha256(sha256(RawOldTx.encode(nonWitnessUtxo))).reverse();
  return bytesToHex(hash) === bytesToHex(txid);
}

interface OursArgs {
  /** Our addresses, worked out for this check and not by the dialog. */
  wallet: WalletAddresses;
  addressOf(script: Uint8Array): string | null;
}

/** What a page passes on that showed nothing: no signature fits it. */
export const nothingShown: ShownRequest = {
  inputs: [],
  amounts: { groups: [], ownRules: [], unsigned: [], sent: 0n },
  contents: [],
  change: { text: null, assets: [] },
};

/** The part of a sighash type that says which outputs it covers, and its flag for the inputs. */
const outputsMask = 0x1f;
const anyoneCanPay = 0x80;

type AmountsByAddress = Map<string, bigint>;

function isEqual(a: AmountsByAddress, b: AmountsByAddress): boolean {
  return a.size === b.size && [...a].every(([address, amount]) => b.get(address) === amount);
}

/**
 * Throws unless the wallet hands out what the dialog showed. It reads the
 * finished transaction: that every input shown as signed has a new signature,
 * the type in the bytes of each, and from the coins and outputs what each gives
 * away and what it fixes. That has to be what was on screen: the type, the coin,
 * the amounts on the card, the protected output, and that something stays open.
 * The wallet makes no final scripts here, so new ones are refused, and so is an
 * answer without a transaction.
 *
 * Which addresses are ours comes from `wallet`, not from the dialog. The names
 * of assets are not checked, but that each content on screen was looked up for
 * the very coin the input spends.
 */
export function assertSignedAsShown(
  before: Transaction,
  after: Transaction | undefined,
  { coins, shown }: Pick<RequestApproval, 'coins' | 'shown'>,
  { wallet, addressOf }: OursArgs
): asserts after is Transaction {
  if (!after || bytesToHex(before.unsignedTx) !== bytesToHex(after.unsignedTx)) {
    throw new Error(signedAsShownCopy.differs);
  }
  const { amounts, change, contents, inputs } = shown;
  const positions = Array.from({ length: after.inputsLength }, (_, position) => position);
  const spent = positions.map(position => {
    const input = after.getInput(position);
    const { amount, script } = coinOf(input) ?? {};
    const outpoint = outpointOf(input);
    return {
      input,
      amount,
      outpoint,
      address: script ? addressOf(script) : null,
      isTaproot: script !== undefined && OutScript.decode(script).type === 'tr',
      // The coins were read again right before the signature, and `found` is what the dialog showed.
      isAmountKnown:
        isParentProven(input) ||
        coins.some(coin => coin.outpoint === outpoint && coin.shown === 'found'),
    };
  });
  const paid = Array.from({ length: after.outputsLength }, (_, vout) => {
    const { amount, script } = after.getOutput(vout);
    return { amount, address: script ? addressOf(script) : null };
  });

  function isOurs(position: number): boolean {
    const { address } = spent[position];
    return address !== null && wallet.own.has(address);
  }
  /** Whether whoever uses these signatures can only do so with the amount the request gives. */
  function isAmountCertain(at: number, signed: { position: number; type: number }[]): boolean {
    return (
      spent[at].isAmountKnown ||
      signed.some(({ position }) => position === at) ||
      (signed.length > 0 &&
        signed.every(({ position, type }) => spent[position].isTaproot && !(type & anyoneCanPay)))
    );
  }
  function coinsSpentWith(position: number, type: number): number[] {
    const isAlone = (type & outputsMask) === SigHash.SINGLE && (type & anyoneCanPay) !== 0;
    return (isAlone ? [position] : positions).filter(isOurs);
  }
  function lossThrough(position: number, type: number, certain: number[]): AmountsByAddress {
    const isSingle = (type & outputsMask) === SigHash.SINGLE;
    const loss: AmountsByAddress = new Map();
    function add(address: string | null, amount: bigint) {
      if (address !== null) loss.set(address, (loss.get(address) ?? 0n) + amount);
    }
    for (const at of certain) add(spent[at].address, spent[at].amount ?? 0n);
    for (const { address, amount = 0n } of isSingle ? [paid[position]] : paid) {
      if (address !== null && wallet.home.includes(address)) add(address, -amount);
    }
    return new Map([...loss].filter(([, amount]) => amount !== 0n));
  }
  /** Whether the dialog said that others can change what this type leaves open. */
  function isOpennessShown(position: number, type: number): boolean {
    const isSingle = (type & outputsMask) === SigHash.SINGLE;
    if (isSingle) {
      const { protectedOutput } =
        amounts.groups.find(group => group.positions.includes(position)) ?? {};
      return (
        change.text?.startsWith(whatCanChangeCopy.changeable) === true &&
        protectedOutput?.amount === paid[position].amount &&
        protectedOutput?.address === paid[position].address
      );
    }
    return (type & anyoneCanPay) === 0 || change.text !== null;
  }

  /** The new signatures of an input with the type each names, or `null` when one cannot be judged. */
  function addedTypes(position: number): number[] | null {
    const earlier = before.getInput(position);
    const { input } = spent[position];
    if (!isFinalInput(earlier) && isFinalInput(input)) return null;
    const known = signaturesOf(earlier);
    return [...signaturesOf(input)].flatMap(([signature, type]) =>
      known.has(signature) ? [] : [type]
    );
  }
  /** The content on screen was looked up for the coin this input spends. */
  function isContentShown(position: number): boolean {
    const { outpoint } = spent[position];
    return contents.some(coin => coin.position === position && coin.outpoint === outpoint);
  }
  function isSameCoin({ position, outpoint }: CoinAtInput): boolean {
    return spent[position]?.outpoint === outpoint;
  }

  function isAsShown(position: number): boolean {
    const { amount, address, outpoint } = spent[position];
    const added = addedTypes(position);
    if (added === null) return false;
    const entry = inputs.find(candidate => candidate.position === position);
    if (added.length === 0) return entry === undefined;
    const group = amounts.groups.find(({ positions: signed }) => signed.includes(position));
    if (!entry || !group || amount === undefined) return false;
    const signed = group.positions.flatMap(at =>
      (addedTypes(at) ?? []).map(type => ({ position: at, type }))
    );
    const onCard = new Map(group.amounts.map(row => [row.address, row.amount]));
    const isCoinShown =
      isOurs(position) ||
      amounts.ownRules.some(
        coin => coin.position === position && coin.amount === amount && coin.address === address
      );
    return (
      isCoinShown &&
      isContentShown(position) &&
      entry.outpoint === outpoint &&
      entry.amount === amount &&
      added.every(type => {
        const ours = coinsSpentWith(position, type);
        const certain = ours.filter(at => isAmountCertain(at, signed));
        return (
          isTypeShown(entry.sighashType, type) &&
          isEqual(onCard, lossThrough(position, type, certain)) &&
          ours.every(at => certain.includes(at) || isNamedMissing(group.missing, at)) &&
          isOpennessShown(position, type)
        );
      })
    );
  }
  function isNamedMissing(missing: string[], position: number): boolean {
    const { address } = spent[position];
    return address !== null && missing.includes(address);
  }
  /** Every coin of ours the wallet does not sign here has its line. */
  function isUnsignedShown(position: number): boolean {
    const { address, outpoint } = spent[position];
    return (
      !isOurs(position) ||
      inputs.some(entry => entry.position === position) ||
      (isContentShown(position) &&
        amounts.unsigned.some(
          coin =>
            coin.position === position && coin.outpoint === outpoint && coin.address === address
        ))
    );
  }
  if (
    !positions.every(position => isAsShown(position) && isUnsignedShown(position)) ||
    !change.assets.every(({ coin }) => isSameCoin(coin))
  ) {
    throw new Error(signedAsShownCopy.differs);
  }
}
