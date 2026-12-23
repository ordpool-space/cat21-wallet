import { bytesToHex } from '@noble/hashes/utils';
import { SigHash, type Transaction } from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';

import { isFinalInput } from './existing-signature';
import type { ShownRequest } from './psbt-signing.types';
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

/** What a page passes on that showed nothing: no signature fits it. */
export const nothingShown: ShownRequest = {
  inputs: [],
  amounts: { groups: [], ownRules: [], unsigned: [], sent: 0n },
  change: { text: null, assets: [] },
  wallet: { own: new Set(), home: [] },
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
 * It takes from the dialog what it showed and which addresses are ours. It does
 * not check the names of assets.
 */
export function assertSignedAsShown(
  before: Transaction,
  after: Transaction | undefined,
  shown: ShownRequest,
  addressOf: (script: Uint8Array) => string | null
): asserts after is Transaction {
  if (!after || bytesToHex(before.unsignedTx) !== bytesToHex(after.unsignedTx)) {
    throw new Error(signedAsShownCopy.differs);
  }
  const { amounts, change, inputs, wallet } = shown;
  const positions = Array.from({ length: after.inputsLength }, (_, position) => position);
  const spent = positions.map(position => {
    const input = after.getInput(position);
    const { amount, script } = coinOf(input) ?? {};
    return { input, amount, address: script ? addressOf(script) : null };
  });
  const paid = Array.from({ length: after.outputsLength }, (_, vout) => {
    const { amount, script } = after.getOutput(vout);
    return { amount, address: script ? addressOf(script) : null };
  });

  function isOurs(position: number): boolean {
    const { address } = spent[position];
    return address !== null && wallet.own.has(address);
  }
  function lossThrough(position: number, type: number): AmountsByAddress {
    const isSingle = (type & outputsMask) === SigHash.SINGLE;
    const isAlone = isSingle && (type & anyoneCanPay) !== 0;
    const loss: AmountsByAddress = new Map();
    function add(address: string | null, amount: bigint) {
      if (address !== null) loss.set(address, (loss.get(address) ?? 0n) + amount);
    }
    for (const at of isAlone ? [position] : positions) {
      if (isOurs(at)) add(spent[at].address, spent[at].amount ?? 0n);
    }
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

  function isAsShown(position: number): boolean {
    const { input, amount, address } = spent[position];
    const earlierInput = before.getInput(position);
    if (!isFinalInput(earlierInput) && isFinalInput(input)) return false;
    const earlier = signaturesOf(earlierInput);
    const added = [...signaturesOf(input)].filter(([signature]) => !earlier.has(signature));
    const entry = inputs.find(candidate => candidate.position === position);
    if (added.length === 0) return entry === undefined;
    const group = amounts.groups.find(({ positions: signed }) => signed.includes(position));
    if (!entry || !group || input.txid === undefined || amount === undefined) return false;
    const onCard = new Map(group.amounts.map(row => [row.address, row.amount]));
    const isCoinShown =
      isOurs(position) ||
      amounts.ownRules.some(
        coin => coin.position === position && coin.amount === amount && coin.address === address
      );
    return (
      isCoinShown &&
      entry.outpoint === `${bytesToHex(input.txid)}:${input.index}` &&
      entry.amount === amount &&
      added.every(
        ([, type]) =>
          isTypeShown(entry.sighashType, type) &&
          isEqual(onCard, lossThrough(position, type)) &&
          isOpennessShown(position, type)
      )
    );
  }
  /** Every coin of ours the wallet does not sign here has its line. */
  function isUnsignedShown(position: number): boolean {
    return (
      !isOurs(position) ||
      inputs.some(entry => entry.position === position) ||
      amounts.unsigned.some(
        coin => coin.position === position && coin.amount === spent[position].amount
      )
    );
  }
  if (!positions.every(position => isAsShown(position) && isUnsignedShown(position))) {
    throw new Error(signedAsShownCopy.differs);
  }
}
