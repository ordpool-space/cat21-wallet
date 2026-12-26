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
 *      after it fails. A transaction that may be out already is booked once:
 *      signed again it is the same one and can go through only once;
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

import type { OpensAt } from '@shared/cat21/damaged-spend-record';
import { spendOf } from '@shared/cat21/spent-outpoints';

import { finalizeRemainingInputs } from '@app/pages/cat21-confirm/finalize-remaining-inputs';

import type { SignedTx } from './cat21-rpc.service';
import {
  type AccountPublic,
  type AccountSigning,
  type ExpectedAccount,
  KeyAccessError,
  type KeyAccessRefusal,
  isWalletUnlocked,
  lockSessionWithoutId,
  readAccountPublic,
  readUnlockId,
  withAccountKeys,
} from './key-access';
import {
  RecordDamagedError,
  type SpendLedger,
  SpendLedgerError,
  type SpendLedgerFailure,
} from './spend-ledger';
import type { SignPurpose } from './types';

type SignerRefusal =
  | 'spend-above-action-cap'
  | 'spend-above-daily-cap'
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
  | 'agent-locked'
  | 'session-message-refused'
  | 'sign-failed'
  | KeyAccessRefusal
  | SpendLedgerFailure;

export class SignerError extends Error {
  constructor(
    public readonly reason: SignerRefusal,
    /** For a damaged ledger (`record-damaged`, `agent-locked`): when a new one begins. */
    public readonly opensAt: OpensAt = null
  ) {
    super(reason);
    this.name = 'SignerError';
  }
}

/** What decides on a manual spend while the ledger is damaged. */
interface UnbookedSpend {
  /** Whether an agent asked for it; read in the step that would book. */
  isByAgent(): Promise<boolean>;
  /** The person ticked that the daily limit is not checked for this signature. */
  isTicked: boolean;
}

interface BackgroundSignerDeps {
  keyAccess: {
    readAccountPublic(expected: ExpectedAccount): Promise<AccountPublic>;
    withAccountKeys<T>(
      expected: ExpectedAccount,
      run: (account: AccountSigning) => Promise<T>
    ): Promise<T>;
  };
  ledger: Pick<SpendLedger, 'bookIfAllowed'>;
  /** Whether a try of this very transaction may have gone out (`SpentCoins.mayBeOut`). */
  mayBeOut(txid: string): Promise<boolean>;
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
    /** The id of the unlock the wallet is in; null while it is locked. */
    readUnlockId(): Promise<string | null> {
      return readUnlockId(areas.session);
    },
  };
}

/** `lockSessionWithoutId` for the service worker at its start. */
export function lockOldSession(session: Parameters<typeof lockSessionWithoutId>[0]): Promise<void> {
  return lockSessionWithoutId(session);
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
    if (err instanceof RecordDamagedError) throw new SignerError(err.reason, err.opensAt);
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
 * inputs; the spend is the account's inputs minus what goes back to its
 * payment address.
 */
function ownSpend(
  tx: btc.Transaction,
  inputIndexes: 'all' | number[],
  account: OwnAccount
): {
  indexes: number[];
  ownCats: number[];
  payment: string;
  ordinals: string | null;
  ownSats: number;
  backSats: number;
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

  let backSats = 0;
  for (let i = 0; i < tx.outputsLength; i++) {
    const output = tx.getOutput(i);
    if (output.script && hex.encode(output.script) === payment) {
      backSats += Number(output.amount ?? 0n);
    }
  }
  return { indexes, ownCats, payment, ordinals, ownSats, backSats };
}

interface SigningPlan {
  expected: ExpectedAccount;
  account: AccountPublic;
  indexes: number[];
  spendSats: number;
  policy: AgentPolicy;
}

/** The cap a spend goes over, by the code the SDK's gate has for it, or null within both. */
function exceededCap(
  policy: AgentPolicy,
  spentToday: number,
  sats: number
): 'spend-above-action-cap' | 'spend-above-daily-cap' | null {
  if (sats > policy.maxSpendPerActionSats) return 'spend-above-action-cap';
  return spentToday + sats > policy.dailyCapSats ? 'spend-above-daily-cap' : null;
}

function isWithinCaps(policy: AgentPolicy, spentToday: number, sats: number): boolean {
  return exceededCap(policy, spentToday, sats) === null;
}

export function createBackgroundSigner(deps: BackgroundSignerDeps) {
  async function plan(
    psbt: Uint8Array,
    inputIndexes: 'all' | number[],
    purpose: SignPurpose
  ): Promise<SigningPlan> {
    const expected = deps.expected();
    const policy = await activePolicy(expected.accountId);
    const account = await deps.keyAccess.readAccountPublic(expected);

    const tx = readPsbt(psbt);
    const { indexes, ownCats, payment, ordinals, ownSats, backSats } = ownSpend(
      tx,
      inputIndexes,
      account
    );
    checkCatPurpose(tx, {
      purpose,
      ownCats,
      payment,
      ordinals,
      balanceChangeSats: backSats - ownSats,
      policy,
      account,
    });
    return { expected, account, indexes, spendSats: ownSats - backSats, policy };
  }

  /**
   * Whether the wallet booked this very transaction already, because a try of it may be out.
   * Asked only for one with no input of another party, which this wallet sends itself. When
   * nobody can tell it is booked: that stops spending early, never late.
   */
  async function isBooked(tx: btc.Transaction, indexes: number[]): Promise<boolean> {
    if (indexes.length !== tx.inputsLength) return false;
    try {
      return await deps.mayBeOut(spendOf(hex.encode(tx.unsignedTx)).txid);
    } catch {
      return false;
    }
  }

  async function sign(
    given: Uint8Array,
    inputIndexes: 'all' | number[],
    purpose: SignPurpose,
    bookingId?: string
  ): Promise<btc.Transaction> {
    // A copy: the bytes checked are the bytes signed, whatever the caller does with its buffer.
    const psbt = given.slice();
    const p = await plan(psbt, inputIndexes, purpose);
    // Read again right before the booking and the keys: agent mode switched off
    // while the call built its transaction stops it here, and so does any other
    // change (limits, floor, allowlist), since the pipeline checked the old values.
    // A spend reads it in the step that books, so it holds until it is booked.
    if (p.spendSats > 0 && !(await isBooked(readPsbt(psbt), p.indexes))) {
      const { accountId } = p.expected;
      async function allow(spentToday: number, sats: number) {
        return isWithinCaps(await activePolicy(accountId), spentToday, sats);
      }
      if (bookingId === undefined) await deps.ledger.bookIfAllowed(accountId, p.spendSats, allow);
      else await deps.ledger.bookIfAllowed(accountId, p.spendSats, allow, bookingId);
    } else {
      await activePolicy(p.expected.accountId);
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

  /** The checked account's public values, after its active policy is found. */
  async function checkedAccount(): Promise<{ expected: ExpectedAccount; account: AccountPublic }> {
    const expected = deps.expected();
    await activePolicy(expected.accountId);
    return { expected, account: await deps.keyAccess.readAccountPublic(expected) };
  }

  return {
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
     *
     * A damaged ledger does not know the day's spend, so it books nothing and an
     * agent's spend is refused. A person's goes on, checked against the limit per
     * action, once they ticked that the daily limit is not checked; without a policy
     * there is no such limit and nothing to tick. Without `unbooked` it is refused.
     */
    bookManualSpend(
      given: Uint8Array,
      inputIndexes: 'all' | number[],
      own: Omit<OwnAccount, 'network'>,
      unbooked?: UnbookedSpend
    ): Promise<number> {
      return refusing(async () => {
        const psbt = given.slice();
        const expected = deps.expected();
        const account: OwnAccount = { ...own, network: expected.network };
        const tx = readPsbt(psbt);
        const { indexes, ownSats, backSats } = ownSpend(tx, inputIndexes, account);
        const spendSats = ownSats - backSats;
        if (spendSats <= 0 || (await isBooked(tx, indexes))) return 0;
        // The policy is read in the step that books, so it holds until it is booked.
        async function assertWithinCaps(spentToday: number): Promise<{ hasLimits: boolean }> {
          const policy = await deps.policy(expected.accountId);
          const exceeded = policy ? exceededCap(policy, spentToday, spendSats) : null;
          // The person reads which of the two it is.
          if (exceeded) throw new SignerError(exceeded);
          return { hasLimits: policy !== undefined };
        }
        async function goOnUnbooked(damage: RecordDamagedError): Promise<void> {
          if (!unbooked) throw damage;
          if (await unbooked.isByAgent()) throw new SignerError('agent-locked', damage.opensAt);
          const { hasLimits } = await assertWithinCaps(0);
          if (hasLimits && !unbooked.isTicked) throw damage;
        }
        await deps.ledger.bookIfAllowed(
          expected.accountId,
          spendSats,
          async spentToday => {
            await assertWithinCaps(spentToday);
            return true;
          },
          undefined,
          goOnUnbooked
        );
        return spendSats;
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

    /**
     * Signs a bid's buyer inputs and returns the PSBT, not finalised: input 0 is the
     * seller's. The ledger finds its booking again by `bookingId`.
     */
    signBidInputs(
      psbt: Uint8Array,
      inputIndexes: number[],
      bookingId?: string
    ): Promise<Uint8Array> {
      return refusing(async () =>
        (await sign(psbt, inputIndexes, { kind: 'no-cat' }, bookingId)).toPSBT()
      );
    },
  };
}
