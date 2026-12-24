/**
 * One autonomous agent call, run in the service worker with no window (B-31,
 * plan "The background runs the agent, without a popup"). The relay hands
 * every NMH request that declares `mode: 'autonomous'` here; a manual request
 * keeps its confirm dialog in the popup.
 *
 * Per call, in this order:
 *   1. the payload has the declared action's shape (`declaredCat21Intent`),
 *      else `intent-shape-invalid`, as the popup answers;
 *   2. the wallet is unlocked (only the existence of the session key is
 *      checked), else `agent-disabled: wallet-locked`;
 *   3. the stored wallet state names the active account, its network and a
 *      policy with agent mode on (`decodeAgentPolicy`), else
 *      `agent-disabled`. Nothing is decrypted before this point;
 *   4. the account's public values, pinned to that account and network
 *      (`readAccount`, one decryption that hands out public values only), and
 *      the day's spend from the ledger;
 *   5. the cat the intent names, from cat21-ord (transfer, ask, accept,
 *      buy);
 *   6. `Cat21RpcService` on the `mcp-nmh` transport: the SDK gate, the mode
 *      resolver with the caps, the build, then the background signer, which
 *      books the spend in the ledger before it signs, and the broadcast.
 *
 * Everything the call reads lives in this call only: no account, key or
 * snapshot is kept between calls.
 */
import {
  type AgentPolicy,
  type CatId,
  type CoreFundingUtxo,
  isCatId,
  parseCatId,
} from 'ordpool-sdk/core';

import type { BitcoinNetworkModes } from '@leather.io/models';

import { staysKept } from '@shared/cat21/bid-refusals';
import { bidToNote } from '@shared/cat21/bid-to-note';
import type { Cat21OrdCat } from '@shared/cat21/cat21-ord-cats';
import {
  type KeptBid,
  bidRequestOf,
  canBeNotedLater,
  type createKeptBids,
} from '@shared/cat21/kept-bids';
import type { SendOrder } from '@shared/cat21/send-order';
import { SendRefusedError } from '@shared/cat21/send-refusals';
import { LEFT_TO_THE_PERSON, refusalOf, spentCoinText } from '@shared/cat21/spent-coin-refusals';
import { type HeldAs, worstOf } from '@shared/cat21/spent-outpoints';
import { LIMITS_UNREADABLE, withLimitsSentence } from '@shared/cat21/stored-agent-policy';

import { notEnoughText } from '@app/features/plain-send-coins/not-enough-text';
import { stripCat21Prefix, toNetworkLabel } from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';
import {
  type DeclaredCat21Intent,
  declaredCat21Intent,
} from '@app/pages/cat21-confirm/declared-cat21-intent';
import { resolveCatFundingUtxo } from '@app/pages/cat21-confirm/resolve-cat-funding-utxo';

import { evaluateCat21Caps } from './agent-policy-deps';
import { type AccountPublic, type ExpectedAccount, SignerError } from './background-signer';
import { validateBidPsbtWithSdk } from './builders/validate-bid-psbt';
import { type Cat21PostBidArgs, type Cat21RpcDeps, Cat21RpcService } from './cat21-rpc.service';
import { storedAgentAccount } from './decode-agent-policy';
import type { Cat21ActionKind } from './popup-bridge';
import type { TouchedCoins } from './spent-coins';
import type { Cat21Intent, Cat21RpcDenyReason, Cat21RpcResult, SignPurpose } from './types';

/** The signer one call uses, pinned to the account and policy it checked. */
interface AgentCallSigner {
  readAccount(): Promise<AccountPublic>;
  signSilently(
    psbt: Uint8Array,
    inputIndexes: 'all' | number[],
    purpose: SignPurpose
  ): ReturnType<Cat21RpcDeps['signSilently']>;
  signBidInputs(psbt: Uint8Array, inputIndexes: number[]): Promise<Uint8Array>;
  signOrderbookSessionMessage(message: string): Promise<string>;
  confirmPolicy(): Promise<void>;
}

export interface AgentCallWires {
  /** Whether `chrome.storage.session` holds the session key; its value is not read. */
  isUnlocked(): Promise<boolean>;
  /** The id of the unlock the wallet is in; null while it is locked. */
  readUnlockId(): Promise<string | null>;
  /** The stored redux root (`persist:root`), as redux-persist stores it. */
  readRoot(): Promise<unknown>;
  /**
   * The background signer for this call's account; `readPolicy` reads the
   * account's stored policy fresh, and the signer refuses unless it equals
   * `checkedPolicy`, the policy the caps checked at the call's start.
   */
  signerFor(
    expected: ExpectedAccount,
    readPolicy: () => Promise<AgentPolicy | undefined>,
    checkedPolicy: AgentPolicy
  ): AgentCallSigner;
  /** The account's booked spend today (`SpendLedger.spentToday`). */
  spentToday(accountId: string): Promise<number>;
  /** The cat `catId` as cat21-ord has it now (`fetchCatById`). */
  fetchCat(catId: CatId): Promise<Cat21OrdCat>;
  /** The `available` bucket (no cat, no asset) of the native-segwit descriptor. */
  availableUtxos(fingerprint: string, nativeSegwitDescriptor: string): Promise<CoreFundingUtxo[]>;
  /** Which of these coins a transaction of this wallet holds, or held once; rejects when unknown. */
  touchedAmong(outpoints: readonly string[]): Promise<TouchedCoins>;
  contentPorts(
    network: BitcoinNetworkModes
  ): Pick<Cat21RpcDeps, 'classifyOutpoint' | 'catUtxoContent'>;
  /** The one way out for a signed transaction (`createSendTransaction`); answers its txid. */
  sendTransaction(order: SendOrder): Promise<string>;
  /**
   * Notes the coins this wallet signed for in a transaction somebody else may finish and
   * send (`createNoteTransaction`).
   */
  noteTransaction(order: SendOrder, outpoints: readonly string[]): Promise<void>;
  /**
   * The bid post, its session signed by `signBip322`; `beforePosting` runs right before
   * the bid leaves, and the bid stays here when it rejects (`postBidWithSession`).
   */
  bidPoster(session: {
    signBip322(message: string): Promise<string>;
    beforePosting(bid: Cat21PostBidArgs): Promise<void>;
    earlierMayBePosted: boolean;
  }): Cat21RpcDeps['postBid'];
  /** The signed bids of this service worker's calls that are not posted, or not surely. */
  keptBids: ReturnType<typeof createKeptBids<KeptBid<Cat21PostBidArgs>>>;
  /** The ask publish, its orderbook session signed with the given BIP-322 signer. */
  askPublisher(signBip322: (message: string) => Promise<string>): Cat21RpcDeps['publishAsk'];
}

/** The mutating NMH request types and the action each declares. */
const ACTION_OF_TYPE: Record<string, Cat21ActionKind> = {
  cat21_mint: 'mint',
  cat21_transfer: 'transfer',
  cat21_create_ask: 'create_ask',
  cat21_accept_bid: 'accept_bid',
  cat21_place_bid: 'place_bid',
};

function denied(reason: Cat21RpcDenyReason, detail: string): Cat21RpcResult {
  return { ok: false, value: { reason, detail } };
}

/** The cat id an intent acts on, or null for a mint. */
function catIdOf(intent: Cat21Intent): string | null {
  if ('expectedCatId' in intent) return intent.expectedCatId;
  if ('catId' in intent) return intent.catId;
  return null;
}

type StoredAccount = NonNullable<ReturnType<typeof storedAgentAccount>>;

function outpointOf({ txid, vout }: { txid: string; vout: number }): string {
  return `${txid}:${vout}`;
}

/** Why a coin another transaction of this wallet holds is not signed for. */
function heldCoinText(held: HeldAs): string {
  return spentCoinText(refusalOf(held));
}

/** Why no coin can pay while a transaction holds some that could, with when to try again. */
function notEnoughBecauseOf(held: HeldAs): string {
  return `${refusalOf(held)}: ${notEnoughText(held, '')}`;
}

/** Which of `coins` are touched; a wallet that cannot tell signs nothing. */
async function touchedOrRefuse(
  wires: AgentCallWires,
  coins: readonly { txid: string; vout: number }[]
): Promise<TouchedCoins> {
  try {
    return await wires.touchedAmong(coins.map(outpointOf));
  } catch {
    throw new Error(spentCoinText('spent-coins-unreadable'));
  }
}

/**
 * Gives `take` the order for what the call signed, while the wallet is on the account and
 * the network the call began on. An agent reads a refusal as `<reason>: <sentence>`.
 */
async function handOver<T>(
  rawTx: string,
  unlockId: string | null,
  { expected, networkConfiguration }: StoredAccount,
  wires: AgentCallWires,
  take: (order: SendOrder) => Promise<T>
): Promise<T> {
  const { accountId } = expected;
  try {
    const now = storedAgentAccount(await wires.readRoot(), () => wires.readRoot());
    if (now?.expected.accountId !== accountId) throw new SendRefusedError('account-changed');
    return await take({
      rawTx,
      accountId,
      unlockId,
      networkId: networkConfiguration.id,
      isNetworkNamedBySite: false,
      replacedTxid: null,
    });
  } catch (err) {
    if (!(err instanceof SendRefusedError)) throw err;
    throw new Error(`${err.reason}: ${err.message}`, { cause: err });
  }
}

/** Whether no coin could pay: the SDK's own refusal, raised before anything is signed. */
function isFundingRefused(result: Cat21RpcResult): boolean {
  return !result.ok && result.value.detail?.startsWith('funding-pick-failed: ') === true;
}

export async function runAutonomousCat21Call(
  request: { type: string; payload: Cat21Intent },
  wires: AgentCallWires
): Promise<Cat21RpcResult> {
  const kind = Object.hasOwn(ACTION_OF_TYPE, request.type) ? ACTION_OF_TYPE[request.type] : null;
  const declared = kind ? declaredCat21Intent(kind, request.payload) : null;
  if (!kind || !declared) {
    return denied(
      'intent-shape-invalid',
      `declared-action-mismatch: the payload is not a ${kind ?? 'known'} intent`
    );
  }
  if (declared.intent.mode !== 'autonomous') {
    return denied('intent-shape-invalid', 'not-autonomous: the background runs autonomous calls');
  }
  if (!(await wires.isUnlocked())) return denied('agent-disabled', 'wallet-locked');
  // Read before any key, so a lock from here on is seen before anything is sent.
  const unlockId = await wires.readUnlockId();
  const keptBids = wires.keptBids.forCall();

  const root = await wires.readRoot();
  const stored = storedAgentAccount(root, () => wires.readRoot());
  if (!stored) return denied('agent-disabled', 'no-active-account');
  const { expected, policy } = stored;
  if (stored.policyDamaged) return denied('agent-disabled', withLimitsSentence(LIMITS_UNREADABLE));
  // Agent mode is on only with at least one allowed action (`readStoredAgentPolicy`);
  // the SDK gate would read an empty list as every action.
  if (!policy?.enabled || !policy.allowedOperations?.length)
    return denied('agent-disabled', 'agent mode is off');
  const signer = wires.signerFor(expected, stored.readPolicy, policy);
  let account: AccountPublic;
  let spentTodaySats: number;
  try {
    account = await signer.readAccount();
    spentTodaySats = await wires.spentToday(expected.accountId);
  } catch (err) {
    if (err instanceof SignerError && err.reason === 'locked') {
      return denied('agent-disabled', 'wallet-locked');
    }
    return denied(
      'intent-invariant-violated',
      `account-read-failed: ${err instanceof SignerError ? err.reason : 'spend-ledger'}`
    );
  }

  const networkLabel = toNetworkLabel(account.network);
  // The cat id as the gate normalises it (lower-case hex); a value that is
  // no cat id reads no cat, and the gate refuses it with its own reason
  // before the service asks for the cat.
  const rawCatId = catIdOf(declared.intent);
  const catId = isCatId(rawCatId) ? parseCatId(rawCatId) : null;
  const cat =
    catId === null
      ? null
      : await wires
          .fetchCat(catId)
          .then(async found => {
            const coin = resolveCatFundingUtxo(found, networkLabel);
            const { held, freed } = await touchedOrRefuse(wires, [coin]);
            const outcome = held.get(outpointOf(coin));
            if (outcome) throw new Error(heldCoinText(outcome));
            if (freed.has(outpointOf(coin))) throw new Error(LEFT_TO_THE_PERSON);
            return { coin };
          })
          .catch((error: unknown) => ({ error }));
  const [fingerprint] = expected.accountId.split(':');
  const heldOutcomes = new Set<HeldAs>();
  let hasFreedCoins = false;

  const bidRequest =
    cat && 'coin' in cat
      ? bidRequestOf(
          {
            unlockId,
            accountId: expected.accountId,
            networkId: stored.networkConfiguration.id,
            catCoin: outpointOf(cat.coin),
          },
          declared.intent
        )
      : '';
  const keptBid = keptBids.get(bidRequest) ?? null;
  const bidSession = {
    signBip322: (message: string) => signer.signOrderbookSessionMessage(message),
    // The signed bid leaves only while the policy still holds: agent mode
    // switched off or the policy changed after the signature posts nothing
    // (the booking stays).
    // The seller finishes and sends a bid, so its coins are noted before it leaves.
    beforePosting: async (bid: Cat21PostBidArgs) => {
      await signer.confirmPolicy();
      const { rawTx, outpoints } = bidToNote(bid.psbtBase64);
      try {
        await handOver(rawTx, unlockId, stored, wires, order =>
          wires.noteTransaction(order, outpoints)
        );
      } catch (err) {
        // Else it is of no use any more, and the next try signs a new one.
        if (!canBeNotedLater(err)) keptBids.delete(bidRequest);
        throw err;
      }
    },
  };
  const publishAsk = wires.askPublisher(message => signer.signOrderbookSessionMessage(message));
  const deps: Cat21RpcDeps = {
    getAccountContext: () => ({
      paymentAddress: account.paymentAddress,
      paymentPublicKey: account.paymentPublicKey,
      ordinalsAddress: account.ordinalsAddress,
      ordinalsPublicKey: account.ordinalsPublicKey,
      network: networkLabel,
      allowedOperations: stripCat21Prefix(policy.allowedOperations),
    }),
    agentMode: { enabled: policy.enabled },
    evaluateAgentPolicy: (intent, resolved) =>
      evaluateCat21Caps(
        {
          policy,
          // A kept bid is booked already, and posting it again spends nothing more.
          spentToday: () => (keptBid ? 0 : spentTodaySats),
          ownAddresses: [account.paymentAddress, account.ordinalsAddress],
        },
        intent,
        resolved
      ),
    spendableUtxos: async () => {
      try {
        const coins = await wires.availableUtxos(fingerprint, account.nativeSegwitDescriptor);
        const { held, freed } = await touchedOrRefuse(wires, coins);
        for (const outcome of held.values()) heldOutcomes.add(outcome);
        // A coin the network has freed again stays with the person: an earlier
        // transaction can still spend it.
        if (freed.size > 0) hasFreedCoins = true;
        return coins.filter(coin => !held.has(outpointOf(coin)) && !freed.has(outpointOf(coin)));
      } catch (err) {
        throw new Error(`funding-read-failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    ...wires.contentPorts(account.network),
    resolveCatUtxo: requested => {
      if (cat === null || requested !== catId) {
        throw new Error(
          `catId mismatch: call names ${catId ?? '<none>'}, service asked for ${requested}`
        );
      }
      if ('error' in cat) throw cat.error;
      return cat.coin;
    },
    // An autonomous ask needs no consent; the service asks for it only
    // in manual mode, which runs in the popup.
    confirmAskPublication: () => Promise.reject(new Error('manual confirmation runs in the popup')),
    validateBidPsbt: args => validateBidPsbtWithSdk(args),
    signWithConfirmation: () => Promise.reject(new Error('manual signing runs in the popup')),
    signSilently: (psbt, inputIndexes, purpose) => signer.signSilently(psbt, inputIndexes, purpose),
    signBidInputs: (psbt, inputIndexes) => signer.signBidInputs(psbt, inputIndexes),
    keptBid: () => keptBid?.bid ?? null,
    postBid: async bid => {
      // It is signed and booked, so whatever fails from here on, the next try posts it.
      const kept = keptBid?.bid === bid ? keptBid : { bid, mayBePosted: false };
      keptBids.set(bidRequest, kept);
      try {
        await wires.bidPoster({ ...bidSession, earlierMayBePosted: kept.mayBePosted })(bid);
      } catch (err) {
        if (!staysKept(err, kept)) keptBids.delete(bidRequest);
        throw err;
      }
      keptBids.delete(bidRequest);
    },
    // An ask leaves only while the policy still holds, like a bid.
    publishAsk: async ask => {
      await signer.confirmPolicy();
      await publishAsk(ask);
    },
    broadcast: rawTx =>
      handOver(rawTx, unlockId, stored, wires, async order => ({
        txid: await wires.sendTransaction(order),
        channel: 'mempool',
      })),
  };

  const service = new Cat21RpcService(deps);
  const result = await runDeclared(service, declared);
  const worst = worstOf([...heldOutcomes]);
  if (result.ok || !isFundingRefused(result)) return result;
  if (worst === null && !hasFreedCoins) return result;
  // Whether the coins that are left out are why none can pay: the same call over all
  // coins, which ends where it would sign.
  let wouldPay = false;
  function endHere() {
    wouldPay = true;
    return Promise.reject(new Error('this call signs nothing'));
  }
  await runDeclared(
    new Cat21RpcService({
      ...deps,
      spendableUtxos: () => wires.availableUtxos(fingerprint, account.nativeSegwitDescriptor),
      signSilently: endHere,
      signBidInputs: endHere,
    }),
    declared
  );
  if (!wouldPay) return result;
  const why = worst === null ? LEFT_TO_THE_PERSON : notEnoughBecauseOf(worst);
  return { ok: false, value: { ...result.value, detail: `funding-pick-failed: ${why}` } };
}

function runDeclared(
  service: Cat21RpcService,
  declared: DeclaredCat21Intent
): Promise<Cat21RpcResult> {
  switch (declared.kind) {
    case 'mint':
      return service.mint(declared.intent, 'mcp-nmh');
    case 'transfer':
      return service.transfer(declared.intent, 'mcp-nmh');
    case 'create_ask':
      return service.createAsk(declared.intent, 'mcp-nmh');
    case 'accept_bid':
      return service.acceptBid(declared.intent, 'mcp-nmh');
    case 'place_bid':
      return service.placeBid(declared.intent, 'mcp-nmh');
    default: {
      const exhaustive: never = declared;
      return exhaustive;
    }
  }
}
