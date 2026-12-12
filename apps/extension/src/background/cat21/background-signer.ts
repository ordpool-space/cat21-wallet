/**
 * The autonomous signer of the background (B-31, plan "The background runs the
 * agent, without a popup"): signs a PSBT for the agent with no window, after
 * the pipeline checked mode and policy for one account.
 *
 * Per call, in this order, and nothing is signed if a step refuses:
 *   1. the account has a policy (its limits are what the booking checks);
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
 *      (`own-input-not-named`), the case of a buyer's offer that slips in
 *      another coin of the seller's;
 *   5. the cat: an own input on the ordinals address leaves only for the
 *      typed purpose the caller declares (`SignPurpose`: sale at or above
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
import type { AgentPolicy } from 'ordpool-sdk/core';

import { getBtcSignerLibNetworkConfigByMode } from '@leather.io/bitcoin';

import { finalizeRemainingInputs } from '@app/pages/cat21-confirm/finalize-remaining-inputs';

import type { SignedTx } from './cat21-rpc.service';
import {
  type AccountPublic,
  type AccountSigning,
  type ExpectedAccount,
  KeyAccessError,
  type KeyAccessRefusal,
} from './key-access';
import { type SpendLedger, SpendLedgerError, type SpendLedgerFailure } from './spend-ledger';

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
  | 'sign-failed'
  | KeyAccessRefusal
  | SpendLedgerFailure;

export class SignerError extends Error {
  constructor(public readonly reason: SignerRefusal) {
    super(reason);
    this.name = 'SignerError';
  }
}

/**
 * What a signature may do with a cat. Every own input on the ordinals address
 * is a cat leaving the wallet, whatever its sat value, so it is signed only
 * for the purpose the caller declares:
 *   - `no-cat` (mint, buy): no own ordinals input at all;
 *   - `cat-sale` (accept_bid): the cat on input 0 at `catOutpoint`, a price at
 *     or above the policy's floor, and the seller's balance grows by at least
 *     that price: what the PSBT pays the payment address minus every own
 *     input, the cat coin included, as ord's `wallet offer accept` checks
 *     (`balance_change == amount`), so output 1 pays price plus the cat coin;
 *   - `cat-transfer`: the cat on input 0 at `catOutpoint`, its whole coin as
 *     output 0 to `recipientAddress`, which a non-empty counterparty
 *     allowlist must name (the account's ordinals address always passes).
 * Either way output 0 carries at least one sat, so the cat's first sat lands
 * there, and never goes to the payment address, where the cat would be spent
 * as a fee later. What this module cannot see: further cats or inscriptions on
 * the same coin (the pipeline's cat UTXO content check refuses those) and a
 * cat on the payment address (the protected bucket of the BTC send flow).
 */
type SignPurpose =
  | { kind: 'no-cat' }
  | { kind: 'cat-sale'; catOutpoint: { txid: string; vout: number }; priceSats: number }
  | {
      kind: 'cat-transfer';
      catOutpoint: { txid: string; vout: number };
      recipientAddress: string;
    };

interface BackgroundSignerDeps {
  keyAccess: {
    readAccountPublic(expected: ExpectedAccount): Promise<AccountPublic>;
    withAccountKeys(
      expected: ExpectedAccount,
      run: (account: AccountSigning) => Promise<btc.Transaction>
    ): Promise<btc.Transaction>;
  };
  ledger: Pick<SpendLedger, 'bookIfAllowed'>;
  /** The account and network the pipeline checked mode and policy for. */
  expected(): ExpectedAccount;
  policy(accountId: string): AgentPolicy | undefined;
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

function scriptOf(address: string, account: AccountPublic): string {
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
    ordinals: string;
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

interface SigningPlan {
  expected: ExpectedAccount;
  account: AccountPublic;
  indexes: number[];
  spendSats: number;
  policy: AgentPolicy;
}

export function createBackgroundSigner(deps: BackgroundSignerDeps) {
  async function plan(
    psbt: Uint8Array,
    inputIndexes: 'all' | number[],
    purpose: SignPurpose
  ): Promise<SigningPlan> {
    const expected = deps.expected();
    const policy = deps.policy(expected.accountId);
    if (!policy) throw new SignerError('no-policy');
    const account = await deps.keyAccess.readAccountPublic(expected);

    const tx = readPsbt(psbt);
    const payment = scriptOf(account.paymentAddress, account);
    const ordinals = scriptOf(account.ordinalsAddress, account);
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

  async function sign(
    given: Uint8Array,
    inputIndexes: 'all' | number[],
    purpose: SignPurpose
  ): Promise<btc.Transaction> {
    // A copy: the bytes checked are the bytes signed, whatever the caller does with its buffer.
    const psbt = given.slice();
    const p = await plan(psbt, inputIndexes, purpose);
    if (p.spendSats > 0) {
      await deps.ledger.bookIfAllowed(
        p.expected.accountId,
        p.spendSats,
        (spentToday, sats) =>
          sats <= p.policy.maxSpendPerActionSats && spentToday + sats <= p.policy.dailyCapSats
      );
    }
    return deps.keyAccess.withAccountKeys(p.expected, keys => {
      if (
        keys.paymentAddress !== p.account.paymentAddress ||
        keys.ordinalsAddress !== p.account.ordinalsAddress
      ) {
        throw new SignerError('account-changed');
      }
      return Promise.resolve(keys.signInputs(psbt, p.indexes));
    });
  }

  return {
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
    signBuyOfferInputs(psbt: Uint8Array, inputIndexes: number[]): Promise<Uint8Array> {
      return refusing(async () => (await sign(psbt, inputIndexes, { kind: 'no-cat' })).toPSBT());
    },
  };
}
