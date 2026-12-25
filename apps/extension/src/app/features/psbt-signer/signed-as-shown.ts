import { bytesToHex } from '@noble/hashes/utils';
import { OutScript, SigHash, type Transaction } from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';

import { outputsFixedBySignatures } from './carried-signatures';
import { isFinalInput } from './existing-signature';
import { veryHighFeeOf } from './high-fee';
import { inputFormOf } from './input-form';
import { isCoinProven } from './parent-transaction';
import { possibleTransactions } from './possible-transactions';
import type {
  CoinAtInput,
  CoinOnNetwork,
  RequestApproval,
  ShownRequest,
  WalletAddresses,
} from './psbt-signing.types';
import { SignatureDiffersError } from './signature-not-given';
import { signatureScopeOf } from './signature-scope';
import type { AddressAmount, AmountGroup, SignedAmounts } from './signed-amounts';
import { feeNamedByRequest } from './unknown-fee';
import { type AssetsAtRisk, type OpenAfterSigning, unknownAsset } from './what-can-change';

/** @knipignore -- the spec compares the sentence with it. */
export const signedAsShownCopy = {
  differs: 'The signature differs from what this request showed, so the website got no signature.',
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

/** What a page passes on that showed nothing: no signature fits it. */
export const nothingShown: ShownRequest = {
  inputs: [],
  amounts: { groups: [], ownRules: [], unsigned: [], sent: 0n },
  contents: [],
  change: { open: null, assets: [] },
  unknownFee: null,
  highFee: null,
  fastestRate: null,
  ticked: [],
};

/** The part of a sighash type that says which outputs it covers, and its flag for the inputs. */
const outputsMask = 0x1f;
const anyoneCanPay = 0x80;

function isSingle(type: number): boolean {
  return (type & outputsMask) === SigHash.SINGLE;
}
function isOpenForCoins(type: number): boolean {
  return (type & anyoneCanPay) !== 0;
}

/** Data as text that is the same for the same data, whatever the order of its keys. */
function textOf(data: unknown): string {
  return JSON.stringify(data, (_, value: unknown) => {
    if (typeof value === 'bigint') return `${value}n`;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
  });
}
function byAddress(amounts: AddressAmount[]): AddressAmount[] {
  return [...amounts].sort((a, b) => (a.address < b.address ? -1 : 1));
}

/** A coin as the finished transaction spends it. */
interface FinishedInput extends CoinAtInput {
  before: TransactionInput;
  after: TransactionInput;
  script: Uint8Array;
  amount: bigint;
  address: string | null;
  /** The type each new signature names. */
  types: number[];
  isProven: boolean;
}

interface FinishedArgs {
  /** What the read right before the signature gave for each coin. */
  coins: ReadonlyMap<string, CoinOnNetwork>;
  addressOf(script: Uint8Array): string | null;
}

/** The input with its new signatures, or `null` when it does not say what it spends or cannot be judged. */
function finishedInput(
  position: number,
  before: TransactionInput,
  after: TransactionInput,
  { coins, addressOf }: FinishedArgs
): FinishedInput | null {
  const { index, nonWitnessUtxo, txid, witnessUtxo } = after;
  if (txid === undefined || index === undefined) return null;
  const coin = nonWitnessUtxo?.outputs[index] ?? witnessUtxo;
  if (!coin || (!isFinalInput(before) && isFinalInput(after))) return null;
  const { amount, script } = coin;
  const described = { txid: bytesToHex(txid), vout: index, script, amount };
  const outpoint = `${described.txid}:${index}`;
  const read = coins.get(outpoint);
  const known = signaturesOf(before);
  return {
    position,
    outpoint,
    before,
    after,
    script,
    amount,
    address: addressOf(script),
    types: [...signaturesOf(after)].flatMap(([signature, type]) =>
      known.has(signature) ? [] : [type]
    ),
    isProven:
      isCoinProven(nonWitnessUtxo, described) ||
      (read?.state === 'found' && isCoinProven(read.parent, described)),
  };
}

interface OursArgs extends FinishedArgs {
  /** Our addresses and keys, worked out for this check and not by the dialog. */
  wallet: WalletAddresses;
}

/**
 * What the dialog has to have shown for exactly these signatures, worked out
 * from the finished transaction, or `null` when nothing it can show fits them.
 * Only what the coins carry is taken from the screen: the check cannot know it.
 */
function toBeShown(
  before: Transaction,
  after: Transaction,
  contents: ShownRequest['contents'],
  { coins, wallet, addressOf }: OursArgs
) {
  const inputs = Array.from({ length: after.inputsLength }, (_, position) =>
    finishedInput(position, before.getInput(position), after.getInput(position), {
      coins,
      addressOf,
    })
  ).filter(input => input !== null);
  if (inputs.length !== after.inputsLength) return null;
  const paid = Array.from({ length: after.outputsLength }, (_, vout) => {
    const { amount = 0n, script } = after.getOutput(vout);
    return { amount, address: script ? addressOf(script) : null };
  });

  const signed = inputs.flatMap(input => {
    const [type] = input.types;
    // Two signatures of an input name the type of the input, so they name the same one.
    return type === undefined ? [] : [{ ...input, type }];
  });
  if (signed.some(({ type, types }) => types.some(other => other !== type))) return null;
  function isSigned({ position }: CoinAtInput): boolean {
    return signed.some(input => input.position === position);
  }
  function isOurs({ address }: FinishedInput): boolean {
    return address !== null && wallet.own.has(address);
  }
  function hasOwnRules({ after: input, script }: FinishedInput): boolean {
    return wallet.keys.some(key => inputFormOf(input, script, key)?.spentBy === 'own-rules');
  }
  const unsigned = inputs.filter(
    input => !isSigned(input) && (isOurs(input) || hasOwnRules(input))
  );
  function signedBefore(input: FinishedInput) {
    return outputsFixedBySignatures(input.before, wallet.keys, {
      isOurKeyAlone: isOurs(input),
      position: input.position,
      outputsLength: paid.length,
    });
  }
  // A taproot signature is invalid for any other script or amount, unless its type has ANYONECANPAY.
  // One that was there before may be of any kind, so it ends that.
  const areCoinsFixed =
    signed.length > 0 &&
    signed.every(
      ({ script, type }) => OutScript.decode(script).type === 'tr' && !isOpenForCoins(type)
    ) &&
    unsigned.every(input => signedBefore(input) === null);
  if (!areCoinsFixed && !inputs.every(({ isProven }) => isProven)) return null;

  function placeOf({ address, amount, outpoint, position }: FinishedInput) {
    return { address, amount, outpoint, position };
  }
  function lossOf(spent: FinishedInput[], back: typeof paid): AddressAmount[] {
    const loss = new Map<string, bigint>();
    for (const { address, amount } of spent) {
      if (address !== null) loss.set(address, (loss.get(address) ?? 0n) + amount);
    }
    for (const { address, amount } of back) {
      if (address !== null && wallet.home.includes(address)) {
        loss.set(address, (loss.get(address) ?? 0n) - amount);
      }
    }
    const rows = [...loss].map(([address, amount]) => ({ address, amount }));
    return byAddress(rows.filter(({ amount }) => amount !== 0n));
  }
  function cardOf(
    positions: number[],
    spent: FinishedInput[],
    back: typeof paid,
    protectedOutput: AmountGroup['protectedOutput']
  ): AmountGroup {
    const others = spent.filter(({ position }) => !positions.includes(position));
    return {
      positions,
      spentWith: others.map(({ position }) => position),
      amounts: lossOf(spent, back),
      protectedOutput,
    };
  }

  const ours = inputs.filter(isOurs);
  const single = signed.filter(({ type }) => isSingle(type));
  const whole = signed.filter(({ type }) => !isSingle(type));
  const cards = [
    ...(whole.length > 0
      ? [
          cardOf(
            whole.map(({ position }) => position),
            ours,
            paid,
            null
          ),
        ]
      : []),
    ...single.map(({ position, type }) => {
      const spent = isOpenForCoins(type) ? ours.filter(coin => coin.position === position) : ours;
      return cardOf([position], spent, [paid[position]], paid[position]);
    }),
  ];
  const counted = cards.flatMap(({ positions, spentWith }) => [...positions, ...spentWith]);
  const uncounted = ours.filter(({ position }) => !counted.includes(position));

  function open(): OpenAfterSigning | null {
    if (single.length === 0) {
      return whole.some(({ type }) => isOpenForCoins(type)) ? { kind: 'coins-added' } : null;
    }
    if (whole.length > 0) return { kind: 'output-on-some-cards' };
    const [{ position }] = single;
    return single.length > 1
      ? { kind: 'output-per-card' }
      : { kind: 'one-output', output: paid[position] };
  }
  function contentOf({ outpoint, position }: CoinAtInput) {
    return contents.find(coin => coin.position === position && coin.outpoint === outpoint)?.carries;
  }
  /** What needs a tick: where a sat goes is certain with one fixed output only for the first coin in it. */
  function atRisk({
    amount,
    outpoint,
    position,
    type,
  }: (typeof signed)[number]): Omit<AssetsAtRisk, 'token'>[] {
    const isAllFixed = !isSingle(type) && !isOpenForCoins(type);
    const { assets = [], isComplete = false } = contentOf({ outpoint, position }) ?? {};
    if (isAllFixed) return [];
    const isSatCertain =
      isSingle(type) && !isOpenForCoins(type) && position === 0 && amount <= paid[0].amount;
    const named = assets.filter(({ asset }) => asset.kind !== 'sat' || !isSatCertain);
    const names = [...named.map(({ name }) => name), ...(isComplete ? [] : [unknownAsset])];
    if (names.length === 0) return [];
    const { address } = paid[position] ?? {};
    const isPaidToUs = isSingle(type) && !!address && wallet.home.includes(address);
    const exchange = isPaidToUs ? { value: amount, paid: paid[position] } : null;
    return [{ position, outpoint, names, exchange }];
  }

  if (![...signed, ...unsigned].every(contentOf)) return null;
  const scoped = signed.flatMap(({ position, script, type }) => {
    const scope = signatureScopeOf(type);
    return scope ? [{ position, scope, script }] : [];
  });
  if (scoped.length !== signed.length) return null;
  const isFeeKnown = inputs.every(({ isProven }) => isProven);
  const amounts = {
    inputAmounts: inputs.map(({ amount }) => amount),
    outputAmounts: paid.map(({ amount }) => amount),
  };
  const feeNamed = feeNamedByRequest(scoped, amounts.inputAmounts, amounts.outputAmounts);
  return {
    signed,
    isFeeKnown,
    feeNamed,
    needsFeeTick: feeNamed === null || ![...signed, ...unsigned].every(({ isProven }) => isProven),
    possible:
      isFeeKnown || feeNamed !== null
        ? possibleTransactions({
            tx: after,
            ...amounts,
            signed: scoped,
            others: unsigned.map(input => ({
              position: input.position,
              outputs: signedBefore(input),
            })),
            isProven: position => inputs[position].isProven,
          })
        : null,
    change: { open: open(), assets: signed.flatMap(atRisk) },
    amounts: {
      groups: [...(uncounted.length > 0 ? [cardOf([], uncounted, [], null)] : []), ...cards],
      ownRules: signed.filter(input => !isOurs(input)).map(placeOf),
      unsigned: unsigned.map(input => ({
        ...placeOf(input),
        spentBy: isOurs(input) ? 'our-key' : 'own-rules',
        signedFor: signedBefore(input),
        carries: contentOf(input),
      })),
      sent: lossOf(ours, paid).reduce((sum, { amount }) => sum + amount, 0n),
    },
  };
}

function inOneOrder(amounts: SignedAmounts): SignedAmounts {
  return {
    ...amounts,
    groups: amounts.groups.map(group => ({ ...group, amounts: byAddress(group.amounts) })),
  };
}

/**
 * Throws unless the wallet hands out what the dialog showed. It reads the
 * finished transaction: the type in the bytes of each new signature, the coins
 * and the outputs. From these it works out everything the dialog has to have
 * shown, and compares it as a whole: the inputs, each card with its amounts,
 * coins and protected output, each line about a coin, what stays open, and each
 * box, which has to be ticked. A fee that rests on a coin nobody proved has a
 * box too, unless the signatures fix the one the request names and every coin of
 * ours is proven. So has a very high one, by what the new signatures fix and the
 * size its proven coins give that. Every coin has to be proven once more by the
 * transaction it comes from, unless each signature is invalid for any other coin.
 * The wallet makes no final scripts here, so new ones are refused, and so is an
 * answer without a transaction.
 *
 * Which addresses are ours comes from `wallet`, not from the dialog. What a coin
 * carries is not checked, but that it was looked up for the very coin the input
 * spends, and that each part of the dialog says the same about it.
 */
export function assertSignedAsShown(
  before: Transaction,
  after: Transaction | undefined,
  shown: RequestApproval['shown'],
  ours: OursArgs
): asserts after is Transaction {
  if (!after || bytesToHex(before.unsignedTx) !== bytesToHex(after.unsignedTx)) {
    throw new SignatureDiffersError(signedAsShownCopy.differs);
  }
  const expected = toBeShown(before, after, shown.contents, ours);
  if (expected === null) throw new SignatureDiffersError(signedAsShownCopy.differs);
  const { signed, amounts, change, feeNamed, isFeeKnown, needsFeeTick, possible } = expected;

  const areInputsShown =
    shown.inputs.length === signed.length &&
    signed.every(({ amount, outpoint, position, type }) =>
      shown.inputs.some(
        input =>
          input.position === position &&
          input.outpoint === outpoint &&
          input.amount === amount &&
          isTypeShown(input.sighashType, type)
      )
    );
  const areContentsOfTheseCoins = shown.contents.every(({ outpoint, position }) => {
    if (position >= after.inputsLength) return false;
    const { index, txid } = after.getInput(position);
    return txid !== undefined && outpoint === `${bytesToHex(txid)}:${index}`;
  });
  const { fastestRate, highFee, unknownFee } = shown;
  const isFeeAgreed =
    unknownFee === null
      ? isFeeKnown
      : unknownFee.named === feeNamed &&
        (unknownFee.token === null ? !needsFeeTick : shown.ticked.includes(unknownFee.token));
  // The sizes are the ones of the dialog, or above them where a coin has been proven since, so a
  // fee can be less high than it said. The highest one does not depend on them.
  const allowed = possible ? [...possible.highest, possible.request] : [];
  const highest = allowed.reduce((most, { fee }) => (fee > most ? fee : most), 0n);
  const isHighFeeAgreed =
    highFee === null
      ? !possible || veryHighFeeOf(possible, fastestRate) === null
      : highFee.fee === highest && shown.ticked.includes(highFee.token);
  const boxes = shown.change.assets.map(({ token: _, ...box }) => box);
  if (
    !areInputsShown ||
    !areContentsOfTheseCoins ||
    !isFeeAgreed ||
    !isHighFeeAgreed ||
    textOf(inOneOrder(shown.amounts)) !== textOf(amounts) ||
    textOf({ open: shown.change.open, assets: boxes }) !== textOf(change) ||
    !shown.change.assets.every(({ token }) => shown.ticked.includes(token))
  ) {
    throw new SignatureDiffersError(signedAsShownCopy.differs);
  }
}
