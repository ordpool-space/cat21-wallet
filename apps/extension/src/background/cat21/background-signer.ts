/**
 * The autonomous signer of the background (B-31, plan "The background runs the
 * agent, without a popup"): signs a PSBT for the agent with no window, after
 * the pipeline checked mode and policy for one account.
 *
 * Per call, in this order, and nothing is signed if a step refuses:
 *   1. the account has a policy with agent mode on (its limits are what the
 *      booking checks) that equals the policy the pipeline checked at the
 *      call's start, read again right before step 6: agent mode switched off
 *      (`no-policy`) or any other field changed (`policy-changed`) since the
 *      call started stops it before anything is booked or signed;
 *   2. the public values of the account and network the policy was checked
 *      for (`readAccountPublic`, pinned to both: another active account or
 *      network is refused). It decrypts the seed to derive them and hands
 *      out only public values;
 *   3. which inputs are this account's: an input whose previous output
 *      pays the account's payment (native segwit) or ordinals (taproot)
 *      script. An input whose previous output the PSBT does not carry is
 *      refused, since nobody can tell whose it is, and so is one whose two
 *      copies of the previous output disagree. An own taproot input must be
 *      a plain key-path spend of the account's key;
 *      An own input on the payment script must also be known from the coin
 *      scan to sit at the payment address (`coin-not-at-payment-address`): the
 *      PSBT's builder writes the script, the scan says where the coin is, and
 *      a coin whose address is not known does not match.
 *      Before all of that no input may be a coin a broadcast of this wallet
 *      spent or may have (`coin-already-spent`, `coin-maybe-spent`), checked
 *      again right before step 6 and, as step 6 may wait, right before the
 *      signature, where the booking stays; when those coins cannot be read nothing is
 *      signed (`spent-coins-unreadable`);
 *   4. the inputs to sign, always an explicit list: `'all'` (a PSBT the
 *      wallet built: mint, transfer) becomes every index, and then every
 *      input must be the account's. The list must be exactly the account's
 *      inputs: one of another party is refused (`foreign-input-named`), and
 *      so is an input of this account the list leaves out
 *      (`own-input-not-named`), the case of a buyer's bid that slips in
 *      another coin of the seller's;
 *   5. the cat: an own input on the ordinals address leaves only for the
 *      typed purpose the service declares (`SignPurpose`: sale at or above
 *      the floor and paid, or transfer of the whole coin to a named
 *      recipient), never to the payment address;
 *   6. the spend, booked with the limits in one step
 *      (`SpendLedger.bookIfAllowed`): the account's inputs minus what goes
 *      back to its payment address. An output to its ordinals address counts
 *      as spent, so a self-mint books its postage and a bid the seller's coin
 *      the cat sits on: spending stops early, never late. A sale (accept)
 *      spends nothing and books nothing. The booking stays when anything
 *      after it fails;
 *   7. the keys (`withAccountKeys`, pinned to the same account and network),
 *      checked to be the account of step 2, sign the list.
 *
 * Errors leave as `SignerError` with a fixed reason: its own, or the reason of
 * key access or the ledger, never the text or the cause of an error
 * underneath, so no seed, key or storage detail reaches a caller.
 */
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import {
  type AgentPolicy,
  CAT21_SESSION_VALIDITY_MS,
  buildCat21SessionMessage,
} from 'ordpool-sdk/core';

import { getBtcSignerLibNetworkConfigByMode } from '@leather.io/bitcoin';

import { COIN_NOT_AT_PAYMENT_ADDRESS, type CoinAddresses } from '@shared/cat21/coin-addresses';
import { type SpentCoinRefusal, refusalOf } from '@shared/cat21/spent-coin-refusals';
import type { SpendOutcome } from '@shared/cat21/spent-outpoints';

import { finalizeRemainingInputs } from '@app/pages/cat21-confirm/finalize-remaining-inputs';

import { sentBackSats, spendSats } from './action-spend';
import type { SignedTx } from './cat21-rpc.service';
import type { LimitBookings } from './daily-limit-booking';
import {
  type AccountPublic,
  type AccountSigning,
  type ExpectedAccount,
  KeyAccessError,
  type KeyAccessRefusal,
  isWalletUnlocked,
  readAccountPublic,
  withAccountKeys,
} from './key-access';
import { type SpendLedger, SpendLedgerError, type SpendLedgerFailure } from './spend-ledger';
import type { SignPurpose } from './types';

type SignerRefusal =
  | 'no-policy'
  | 'invalid-psbt'
  | 'invalid-indexes'
  | 'unknown-input'
  | 'foreign-input-named'
  | 'own-input-not-named'
  | 'cat-input-without-intent'
  | 'cat-input-mismatch'
  | 'cat-output-mismatch'
  | 'cat-to-payment'
  | 'below-floor'
  | 'price-not-paid'
  | 'counterparty-not-allowed'
  | 'account-changed'
  | 'invalid-account'
  | 'policy-changed'
  | 'session-message-refused'
  | typeof COIN_NOT_AT_PAYMENT_ADDRESS
  | SpentCoinRefusal
  | 'sign-failed'
  | KeyAccessRefusal
  | SpendLedgerFailure;

export class SignerError extends Error {
  constructor(public readonly reason: SignerRefusal) {
    super(reason);
    this.name = 'SignerError';
  }
}

interface BackgroundSignerDeps {
  keyAccess: {
    readAccountPublic(expected: ExpectedAccount): Promise<AccountPublic>;
    withAccountKeys<T>(
      expected: ExpectedAccount,
      run: (account: AccountSigning) => Promise<T>
    ): Promise<T>;
  };
  ledger: Pick<SpendLedger, 'bookIfAllowed' | 'book'>;
  /** The account and network the pipeline checked mode and policy for. */
  expected(): ExpectedAccount;
  /**
   * The account's stored policy, read fresh at each call: the signer reads it
   * at the start and again right before it books and signs, so agent mode
   * switched off during a call stops that call.
   */
  policy(accountId: string): Promise<AgentPolicy | undefined>;
  /**
   * The policy the pipeline checked the call against (its caps, fee ceiling,
   * allowlists), read at the call's start. Every later read must equal it,
   * else `policy-changed`: a tightening while the call ran stops it. Null for
   * a signer that only books manual signatures (`bookManualSpend`), whose
   * autonomous methods then refuse with `no-policy`.
   */
  checkedPolicy: AgentPolicy | null;
  /**
   * Where the coin scan behind this signature found each coin, read at the
   * signature. A coin missing from it is refused, never taken as fine.
   */
  coinAddresses(): CoinAddresses;
  /**
   * Which of these outpoints a broadcast of this wallet spent or may have
   * (`createSpentCoins`); a rejection signs nothing. Only the autonomous methods
   * ask: a person bumps a fee by spending the same coins again.
   */
  spentAmong(outpoints: readonly string[]): Promise<ReadonlyMap<string, SpendOutcome>>;
  /** Milliseconds since the epoch, for the session message's validity. */
  now(): number;
}

/**
 * The validity of an orderbook session message, when the message is exactly the
 * SDK's session message for `ordinalsAddress` with a canonical ISO timestamp
 * after now and at most `CAT21_SESSION_VALIDITY_MS` ahead (the window the
 * popup's session cache asks for); otherwise null.
 */
function sessionValidUntil(message: string, ordinalsAddress: string, nowMs: number): string | null {
  const prefix = buildCat21SessionMessage({ address: ordinalsAddress, validUntilIso: '' });
  if (!message.startsWith(prefix)) return null;
  const validUntilIso = message.slice(prefix.length);
  const validUntilMs = Date.parse(validUntilIso);
  if (Number.isNaN(validUntilMs) || new Date(validUntilMs).toISOString() !== validUntilIso) {
    return null;
  }
  if (validUntilMs <= nowMs || validUntilMs - nowMs > CAT21_SESSION_VALIDITY_MS) return null;
  // The whole message, rebuilt by the SDK from the two values: while the
  // timestamp ends the message this equals the prefix check; a format with
  // anything after the timestamp fails here instead of being signed.
  return message === buildCat21SessionMessage({ address: ordinalsAddress, validUntilIso })
    ? validUntilIso
    : null;
}

export type { AccountPublic, ExpectedAccount } from './key-access';

/**
 * Key access on the service worker's storage areas (`chrome.storage.session`
 * and `.local`), in the form `createBackgroundSigner` takes, and whether the
 * wallet is unlocked (the session key's existence, never its value). The one
 * way the rest of the background reaches key access.
 */
export function keyAccessOn(areas: Parameters<typeof readAccountPublic>[0]) {
  return {
    readAccountPublic(expected: ExpectedAccount): Promise<AccountPublic> {
      return readAccountPublic(areas, expected);
    },
    withAccountKeys<T>(
      expected: ExpectedAccount,
      run: (account: AccountSigning) => Promise<T>
    ): Promise<T> {
      return withAccountKeys(areas, expected, run);
    },
    isUnlocked(): Promise<boolean> {
      return isWalletUnlocked(areas.session);
    },
  };
}

/** Whether two policies have the same value in every field the SDK names. */
function samePolicy(a: AgentPolicy, b: AgentPolicy): boolean {
  function sameList(x: readonly string[] | undefined, y: readonly string[] | undefined) {
    return (x ?? []).length === (y ?? []).length && (x ?? []).every((v, i) => v === (y ?? [])[i]);
  }
  return (
    a.enabled === b.enabled &&
    a.maxSpendPerActionSats === b.maxSpendPerActionSats &&
    a.dailyCapSats === b.dailyCapSats &&
    a.maxFeeRateSatPerVbyte === b.maxFeeRateSatPerVbyte &&
    a.floorPriceSatsPerCat === b.floorPriceSatsPerCat &&
    sameList(a.allowedCounterparties, b.allowedCounterparties) &&
    sameList(a.allowedOperations, b.allowedOperations)
  );
}

/**
 * The public values of the account a read tool reports (`wallet_status`,
 * `list_cats`), pinned to the stored active account and network like a
 * signature's. Key access decrypts to derive them; only public values leave.
 */
export function readPublicAccount(
  keyAccess: { readAccountPublic(expected: ExpectedAccount): Promise<AccountPublic> },
  expected: ExpectedAccount
): Promise<AccountPublic> {
  return refusing(() => keyAccess.readAccountPublic(expected));
}

/** Runs `step` and lets only a `SignerError` with a fixed reason out. */
async function refusing<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    if (err instanceof SignerError) throw err;
    if (err instanceof KeyAccessError) throw new SignerError(err.refusal);
    if (err instanceof SpendLedgerError) throw new SignerError(err.reason);
    throw new SignerError('sign-failed');
  }
}

function readPsbt(psbt: Uint8Array): btc.Transaction {
  try {
    return btc.Transaction.fromPSBT(psbt);
  } catch {
    throw new SignerError('invalid-psbt');
  }
}

/**
 * The script and value of the output input `index` spends, as the PSBT carries
 * it. A PSBT that carries it twice (`witnessUtxo` and the previous transaction)
 * must carry the same output in both: the signature hash reads one and this
 * check the other, so a disagreement could book less than is signed for.
 */
function previousOutput(tx: btc.Transaction, index: number): { script: Uint8Array; sats: number } {
  const input = tx.getInput(index);
  const fromTx =
    input.nonWitnessUtxo && input.index !== undefined
      ? input.nonWitnessUtxo.outputs[input.index]
      : undefined;
  const prev = input.witnessUtxo ?? fromTx;
  if (!prev) throw new SignerError('unknown-input');
  if (
    input.witnessUtxo &&
    fromTx &&
    (fromTx.amount !== input.witnessUtxo.amount ||
      hex.encode(fromTx.script) !== hex.encode(input.witnessUtxo.script))
  ) {
    throw new SignerError('unknown-input');
  }
  const sats = Number(prev.amount);
  if (!Number.isSafeInteger(sats)) throw new SignerError('unknown-input');
  return { script: prev.script, sats };
}

/**
 * An own taproot input is a key-path spend of the account's BIP86 key: a script
 * tree, a leaf or another internal key would have the key sign under a tweak
 * the PSBT's author chose.
 */
function checkOwnTaproot(tx: btc.Transaction, index: number, ordinalsPublicKey: string): void {
  const input = tx.getInput(index);
  const internal = input.tapInternalKey ? hex.encode(input.tapInternalKey) : null;
  if (
    input.tapMerkleRoot ||
    (input.tapLeafScript?.length ?? 0) > 0 ||
    (internal !== null && internal !== ordinalsPublicKey.slice(2))
  ) {
    throw new SignerError('unsupported-input');
  }
}

function scriptOf(address: string, account: Pick<AccountPublic, 'network'>): string {
  const network = getBtcSignerLibNetworkConfigByMode(account.network);
  return hex.encode(btc.OutScript.encode(btc.Address(network).decode(address)));
}

function explicitIndexes(inputIndexes: 'all' | number[], inputsLength: number): number[] {
  const listed =
    inputIndexes === 'all' ? Array.from({ length: inputsLength }, (_, i) => i) : inputIndexes;
  const valid =
    listed.length > 0 &&
    new Set(listed).size === listed.length &&
    listed.every(i => Number.isInteger(i) && i >= 0 && i < inputsLength);
  if (!valid) throw new SignerError('invalid-indexes');
  return [...listed];
}

/** The checks of `SignPurpose` on a PSBT whose own inputs are already known. */
function checkCatPurpose(
  tx: btc.Transaction,
  args: {
    purpose: SignPurpose;
    ownCats: number[];
    payment: string;
    ordinals: string | null;
    balanceChangeSats: number;
    policy: AgentPolicy;
    account: AccountPublic;
  }
): void {
  const { purpose, ownCats, payment } = args;
  if (purpose.kind === 'no-cat') {
    if (ownCats.length > 0) throw new SignerError('cat-input-without-intent');
    return;
  }
  const catInput = tx.getInput(0);
  const isTheCat =
    ownCats.length === 1 &&
    ownCats[0] === 0 &&
    catInput.txid !== undefined &&
    hex.encode(catInput.txid) === purpose.catOutpoint.txid &&
    catInput.index === purpose.catOutpoint.vout;
  if (!isTheCat) throw new SignerError('cat-input-mismatch');

  const catOutput = tx.outputsLength > 0 ? tx.getOutput(0) : undefined;
  if (!catOutput?.script || (catOutput.amount ?? 0n) < 1n) {
    throw new SignerError('cat-output-mismatch');
  }
  if (hex.encode(catOutput.script) === payment) throw new SignerError('cat-to-payment');

  if (purpose.kind === 'cat-sale') {
    if (
      !Number.isSafeInteger(purpose.priceSats) ||
      purpose.priceSats < args.policy.floorPriceSatsPerCat
    ) {
      throw new SignerError('below-floor');
    }
    if (args.balanceChangeSats < purpose.priceSats) throw new SignerError('price-not-paid');
    return;
  }
  const recipient = scriptOf(purpose.recipientAddress, args.account);
  const allowed = args.policy.allowedCounterparties;
  if (
    allowed.length > 0 &&
    recipient !== args.ordinals &&
    !allowed.includes(purpose.recipientAddress)
  ) {
    throw new SignerError('counterparty-not-allowed');
  }
  if (
    hex.encode(catOutput.script) !== recipient ||
    catOutput.amount !== previousOutputAmount(tx, 0)
  ) {
    throw new SignerError('cat-output-mismatch');
  }
}

function previousOutputAmount(tx: btc.Transaction, index: number): bigint {
  return BigInt(previousOutput(tx, index).sats);
}

/** The coin input `index` spends as `<txid>:<vout>`; empty when the PSBT names none. */
function outpointOfInput(tx: btc.Transaction, index: number): string {
  const input = tx.getInput(index);
  return input.txid ? `${hex.encode(input.txid)}:${input.index}` : '';
}

/**
 * Refuses an input on the payment script whose coin the scan did not find at
 * an address with that script. The script on the input is what the builder
 * wrote for the payment address, so it cannot tell another address's coin;
 * a signature over it would be one no node accepts.
 */
function checkCoinAtPaymentAddress(
  tx: btc.Transaction,
  index: number,
  coinAddresses: CoinAddresses,
  account: Pick<AccountPublic, 'network'>
): void {
  const outpoint = outpointOfInput(tx, index);
  const address = Object.hasOwn(coinAddresses, outpoint) ? coinAddresses[outpoint] : null;
  let coinScript: string | null;
  try {
    coinScript = address === null ? null : scriptOf(address, account);
  } catch {
    coinScript = null;
  }
  if (coinScript !== hex.encode(previousOutput(tx, index).script)) {
    throw new SignerError(COIN_NOT_AT_PAYMENT_ADDRESS);
  }
}

/** The public values of an account that tell which inputs are its own. */
type OwnAccount = Pick<
  AccountPublic,
  'network' | 'paymentAddress' | 'ordinalsAddress' | 'ordinalsPublicKey'
>;

/**
 * Which inputs are the account's and what a signature over the named ones
 * spends: an input is the account's when its previous output pays the
 * account's payment or ordinals script (an own taproot input must be a plain
 * key-path spend of its key); the named list must be exactly the account's
 * inputs, and those on the payment script must be coins the scan found at the
 * payment address; the spend is the account's inputs minus what goes back to its
 * payment address.
 */
function ownSpend(
  tx: btc.Transaction,
  inputIndexes: 'all' | number[],
  account: OwnAccount,
  coinAddresses: CoinAddresses
): {
  indexes: number[];
  ownCats: number[];
  payment: string;
  ordinals: string | null;
  /** What the payment address gets less the account's inputs; below 0 when it pays. */
  balanceChangeSats: number;
  /** The spend the limits count (`spendSats`). */
  spent: number;
} {
  let payment: string;
  let ordinals: string | null;
  try {
    payment = scriptOf(account.paymentAddress, account);
    // An account without a taproot address (a Ledger account without its
    // taproot keys) owns no ordinals input.
    ordinals = account.ordinalsAddress ? scriptOf(account.ordinalsAddress, account) : null;
  } catch {
    throw new SignerError('invalid-account');
  }
  const own: number[] = [];
  const ownCats: number[] = [];
  let ownSats = 0;
  for (let i = 0; i < tx.inputsLength; i++) {
    const prev = previousOutput(tx, i);
    const script = hex.encode(prev.script);
    if (script === ordinals) {
      checkOwnTaproot(tx, i, account.ordinalsPublicKey);
      ownCats.push(i);
    }
    if (script === payment || script === ordinals) {
      own.push(i);
      ownSats += prev.sats;
    }
  }

  const indexes = explicitIndexes(inputIndexes, tx.inputsLength);
  if (indexes.some(i => !own.includes(i))) throw new SignerError('foreign-input-named');
  if (own.some(i => !indexes.includes(i))) throw new SignerError('own-input-not-named');
  for (const i of own) {
    if (!ownCats.includes(i)) checkCoinAtPaymentAddress(tx, i, coinAddresses, account);
  }

  const outputs = Array.from({ length: tx.outputsLength }, (_, i) => {
    const { script, amount } = tx.getOutput(i);
    return { to: script ? hex.encode(script) : '', sats: Number(amount ?? 0n) };
  });
  return {
    indexes,
    ownCats,
    payment,
    ordinals,
    balanceChangeSats: sentBackSats(outputs, payment) - ownSats,
    spent: spendSats(ownSats, outputs, payment),
  };
}

interface SigningPlan {
  expected: ExpectedAccount;
  account: AccountPublic;
  indexes: number[];
  spendSats: number;
  policy: AgentPolicy;
}

export function createBackgroundSigner(deps: BackgroundSignerDeps) {
  /** What this signer booked for its autonomous signatures. */
  const bookings: LimitBookings = { sats: 0, unclear: 0 };

  async function plan(
    psbt: Uint8Array,
    inputIndexes: 'all' | number[],
    purpose: SignPurpose
  ): Promise<SigningPlan> {
    const expected = deps.expected();
    const policy = await activePolicy(expected.accountId);
    const account = await deps.keyAccess.readAccountPublic(expected);

    const tx = readPsbt(psbt);
    await checkNoSpentCoin(tx);
    const { indexes, ownCats, payment, ordinals, balanceChangeSats, spent } = ownSpend(
      tx,
      inputIndexes,
      account,
      deps.coinAddresses()
    );
    checkCatPurpose(tx, {
      purpose,
      ownCats,
      payment,
      ordinals,
      balanceChangeSats,
      policy,
      account,
    });
    return { expected, account, indexes, spendSats: spent, policy };
  }

  async function sign(
    given: Uint8Array,
    inputIndexes: 'all' | number[],
    purpose: SignPurpose
  ): Promise<btc.Transaction> {
    // A copy: the bytes checked are the bytes signed, whatever the caller does with its buffer.
    const psbt = given.slice();
    const p = await plan(psbt, inputIndexes, purpose);
    // Read again right before the booking and the keys: agent mode switched off
    // while the call built its transaction stops it here, and so does any other
    // change (limits, floor, allowlist), since the pipeline checked the old values.
    const policy = await activePolicy(p.expected.accountId);
    // And the spent coins: the popup may have broadcast one meanwhile.
    await checkNoSpentCoin(readPsbt(psbt));
    if (p.spendSats > 0) {
      try {
        await deps.ledger.bookIfAllowed(
          p.expected.accountId,
          p.spendSats,
          (spentToday, sats) =>
            sats <= policy.maxSpendPerActionSats && spentToday + sats <= policy.dailyCapSats
        );
      } catch (err) {
        if (err instanceof SpendLedgerError && err.reason === 'booking-unclear') {
          bookings.unclear += 1;
        }
        throw err;
      }
      bookings.sats += p.spendSats;
    }
    return deps.keyAccess.withAccountKeys(p.expected, async keys => {
      if (
        keys.paymentAddress !== p.account.paymentAddress ||
        keys.ordinalsAddress !== p.account.ordinalsAddress
      ) {
        throw new SignerError('account-changed');
      }
      // A last read after the booking, which may have waited in the ledger's
      // queue: a policy changed meanwhile signs nothing (the booking stays).
      await activePolicy(p.expected.accountId);
      // The same for a coin the popup broadcast meanwhile.
      await checkNoSpentCoin(readPsbt(psbt));
      return keys.signInputs(psbt, p.indexes);
    });
  }

  /**
   * The account's policy with agent mode on, else `no-policy`, and equal to
   * the policy the pipeline checked, else `policy-changed`.
   */
  async function activePolicy(accountId: string): Promise<AgentPolicy> {
    const policy = await deps.policy(accountId);
    if (!policy || !policy.enabled || !deps.checkedPolicy) throw new SignerError('no-policy');
    if (!samePolicy(policy, deps.checkedPolicy)) throw new SignerError('policy-changed');
    return policy;
  }

  /** `spentAmong`, with its failure as the signer's own reason. */
  async function spentCoinsAmong(outpoints: string[]): Promise<ReadonlyMap<string, SpendOutcome>> {
    try {
      return await deps.spentAmong(outpoints);
    } catch {
      throw new SignerError('spent-coins-unreadable');
    }
  }

  /** Refuses a transaction with an input a broadcast of this wallet already spent. */
  async function checkNoSpentCoin(tx: btc.Transaction): Promise<void> {
    const outpoints = Array.from({ length: tx.inputsLength }, (_, i) => outpointOfInput(tx, i));
    const outcomes = [...(await spentCoinsAmong(outpoints)).values()];
    if (outcomes.length === 0) return;
    throw new SignerError(refusalOf(outcomes.includes('sent') ? 'sent' : 'unclear'));
  }

  /** The checked account's public values, after its active policy is found. */
  async function checkedAccount(): Promise<{ expected: ExpectedAccount; account: AccountPublic }> {
    const expected = deps.expected();
    await activePolicy(expected.accountId);
    return { expected, account: await deps.keyAccess.readAccountPublic(expected) };
  }

  return {
    /** The bookings so far for the autonomous signatures asked of this signer. */
    bookings: (): LimitBookings => ({ ...bookings }),

    /**
     * The policy check of a signature, alone: agent mode still on and the
     * policy unchanged since the call started, else `no-policy` or
     * `policy-changed`. For a step after the signature that still sends
     * something out, the bid post. Decrypts nothing.
     */
    confirmPolicy(): Promise<void> {
      return refusing(async () => {
        await activePolicy(deps.expected().accountId);
      });
    },

    /**
     * The spent-coin check of a signature, alone, for the bid post: refused with
     * the coin's reason when a broadcast of this wallet spent an input of `psbt`
     * since the call started. Decrypts nothing.
     */
    confirmUnspent(psbt: Uint8Array): Promise<void> {
      return refusing(() => checkNoSpentCoin(readPsbt(psbt)));
    },

    /**
     * The public values of the account and network the pipeline checked, for
     * building its transaction (addresses, public keys, the payment
     * descriptor). Refused without a policy, before anything is decrypted.
     */
    readAccount(): Promise<AccountPublic> {
      return refusing(async () => (await checkedAccount()).account);
    },

    /**
     * Signs the orderbook's session message (BIP-322, ordinals key) that a bid post
     * needs, and nothing else: the SDK's session message for this account's
     * ordinals address, valid from now for at most the session window. Any
     * other text is refused before a key is opened.
     */
    signOrderbookSessionMessage(message: string): Promise<string> {
      return refusing(async () => {
        const { expected, account } = await checkedAccount();
        if (sessionValidUntil(message, account.ordinalsAddress, deps.now()) === null) {
          throw new SignerError('session-message-refused');
        }
        // The agent signs nothing while the spent coins cannot be read.
        await spentCoinsAmong([]);
        return deps.keyAccess.withAccountKeys(expected, keys => {
          if (keys.ordinalsAddress !== account.ordinalsAddress) {
            throw new SignerError('account-changed');
          }
          return keys.signOrdinalsMessage(message);
        });
      });
    },

    /**
     * Books what a manual signature in the popup is about to spend, before the
     * popup signs, into the same ledger as the agent's: the account's inputs
     * minus what goes back to its payment address, with the same input checks
     * as `signSilently`. `own` is the popup's account (its addresses and
     * ordinals public key, which the popup derives for its own signature), so
     * nothing is decrypted here and a Ledger account books too. The caps of a
     * stored policy bind it, agent mode on or off (HARD RULE #12); without a
     * policy it is booked without caps; a stored policy that cannot be read
     * refuses (the `policy` reader throws). Answers the booked sats.
     */
    bookManualSpend(
      given: Uint8Array,
      inputIndexes: 'all' | number[],
      own: Omit<OwnAccount, 'network'>
    ): Promise<number> {
      return refusing(async () => {
        const psbt = given.slice();
        const expected = deps.expected();
        const account: OwnAccount = { ...own, network: expected.network };
        const { spent } = ownSpend(readPsbt(psbt), inputIndexes, account, deps.coinAddresses());
        if (spent <= 0) return 0;
        const policy = await deps.policy(expected.accountId);
        if (policy) {
          await deps.ledger.bookIfAllowed(
            expected.accountId,
            spent,
            (spentToday, sats) =>
              sats <= policy.maxSpendPerActionSats && spentToday + sats <= policy.dailyCapSats
          );
        } else {
          await deps.ledger.book(expected.accountId, spent);
        }
        return spent;
      });
    },

    /** Signs and finalises a transaction to broadcast: mint, transfer, accept. */
    signSilently(
      psbt: Uint8Array,
      inputIndexes: 'all' | number[],
      purpose: SignPurpose
    ): Promise<SignedTx> {
      return refusing(async () => {
        const tx = await sign(psbt, inputIndexes, purpose);
        finalizeRemainingInputs(tx);
        return { hex: tx.hex, weight: tx.weight };
      });
    },

    /** Signs a bid's buyer inputs and returns the PSBT, not finalised: input 0 is the seller's. */
    signBidInputs(psbt: Uint8Array, inputIndexes: number[]): Promise<Uint8Array> {
      return refusing(async () => (await sign(psbt, inputIndexes, { kind: 'no-cat' })).toPSBT());
    },
  };
}
