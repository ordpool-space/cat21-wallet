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
import { base64 } from '@scure/base';
import { type AgentPolicy, type CatId, isCatId, parseCatId } from 'ordpool-sdk/core';

import type { BitcoinNetworkModes, NetworkConfiguration } from '@leather.io/models';

import type { Cat21OrdCat } from '@shared/cat21/cat21-ord-cats';
import { type CoinAddresses, catCoinAddress } from '@shared/cat21/coin-addresses';
import type { HeldCoins } from '@shared/cat21/held-coins';
import { refusalOf, withSpentCoinText } from '@shared/cat21/spent-coin-refusals';

import { contentIndexEndpoints } from '@app/features/plain-send-coins/content-index-endpoints';
import { readOtherAddressFunds } from '@app/features/plain-send-coins/other-address-sats';
import {
  type CatFunding,
  stripCat21Prefix,
  toNetworkLabel,
} from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';
import {
  type DeclaredCat21Intent,
  declaredCat21Intent,
} from '@app/pages/cat21-confirm/declared-cat21-intent';
import { resolveCatFundingUtxo } from '@app/pages/cat21-confirm/resolve-cat-funding-utxo';

import type { AgentCallCoins } from './agent-coins';
import { evaluateCat21Caps } from './agent-policy-deps';
import { type AccountPublic, type ExpectedAccount, SignerError } from './background-signer';
import { validateBidPsbtWithSdk } from './builders/validate-bid-psbt';
import { askCoinCheck, type postBidWithSession, type publishAskWithSession } from './cat21-deps-io';
import { type Cat21RpcDeps, Cat21RpcService } from './cat21-rpc.service';
import { type LimitBookings, namingWhatStaysBooked } from './daily-limit-booking';
import { storedAgentAccount } from './decode-agent-policy';
import type { Cat21ActionKind } from './popup-bridge';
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
  confirmUnspent(psbt: Uint8Array): Promise<void>;
  /** What it booked against the daily limit so far. */
  bookings(): LimitBookings;
}

interface AgentFunding extends CatFunding {
  held: HeldCoins | null;
}

/** What the call itself brings to a post: it signs the session and confirms each POST. */
type PostSession<F extends (session: never) => unknown> = Pick<
  Parameters<F>[0],
  'signBip322' | 'confirmPost'
>;

export interface AgentCallWires {
  /** Whether `chrome.storage.session` holds the session key; its value is not read. */
  isUnlocked(): Promise<boolean>;
  /** The stored redux root (`persist:root`), as redux-persist stores it. */
  readRoot(): Promise<unknown>;
  /**
   * The background signer for this call's account; `readPolicy` reads the
   * account's stored policy fresh, and the signer refuses unless it equals
   * `checkedPolicy`, the policy the caps checked at the call's start.
   * `coinAddresses` is where this call's coin read found each coin, `coins`
   * which of them were spent since the call started.
   */
  signerFor(
    expected: ExpectedAccount,
    readPolicy: () => Promise<AgentPolicy | undefined>,
    checkedPolicy: AgentPolicy,
    coinAddresses: () => CoinAddresses,
    coins: AgentCallCoins
  ): AgentCallSigner;
  /** The spent coins as this call asks for them (`createAgentCoins`), from now on. */
  startCall(): AgentCallCoins;
  /** The account's booked spend today (`SpendLedger.spentToday`). */
  spentToday(accountId: string): Promise<number>;
  /** The cat `catId` as cat21-ord has it now (`fetchCatById`). */
  fetchCat(catId: CatId): Promise<Cat21OrdCat>;
  /**
   * The descriptor's coins as a cat action paid from `paymentAddress` uses them
   * (`catFunding`), and what is held back of them (`heldAt`).
   */
  readFunding(
    fingerprint: string,
    nativeSegwitDescriptor: string,
    paymentAddress: string
  ): Promise<AgentFunding>;
  contentPorts(
    network: BitcoinNetworkModes
  ): Pick<Cat21RpcDeps, 'classifyOutpoint' | 'catUtxoContent'>;
  /** The content scan of a coin at another address of the account, its answers kept (`keepScans`). */
  scanOtherCoin(
    network: BitcoinNetworkModes,
    outpoint: string
  ): ReturnType<Cat21RpcDeps['classifyOutpoint']>;
  /** The network's fee rates (`fetchBitcoinFeeRates`). */
  feeRates(): Promise<{ standard: { rate: number } }>;
  /** The broadcast to the network's bitcoin API, the call's coins held in `coins` first. */
  broadcaster(network: NetworkConfiguration, coins: AgentCallCoins): Cat21RpcDeps['broadcast'];
  /** The bid post, with the session signer and the check before every POST (`postBidWithSession`). */
  bidPoster(session: PostSession<typeof postBidWithSession>): Cat21RpcDeps['postBid'];
  /** The ask publish, with the same two (`publishAskWithSession`). */
  askPublisher(session: PostSession<typeof publishAskWithSession>): Cat21RpcDeps['publishAsk'];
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

  const root = await wires.readRoot();
  const stored = storedAgentAccount(root, () => wires.readRoot());
  if (!stored) return denied('agent-disabled', 'no-active-account');
  const { expected, policy } = stored;
  if (!policy || !policy.enabled) return denied('agent-disabled', 'agent mode is off');
  // This call's last read of the coins, and the cat it acts on.
  let funding: AgentFunding | null = null;
  let catCoin: CoinAddresses = {};
  // Before the first read of a coin or cat: what is spent from here on is noticed.
  const coins = wires.startCall();
  const signer = wires.signerFor(
    expected,
    stored.readPolicy,
    policy,
    () => ({ ...catCoin, ...funding?.coinAddresses }),
    coins
  );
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
      : await wires.fetchCat(catId).then(
          found => ({ found }),
          (error: unknown) => ({ error })
        );
  if (cat && 'found' in cat) catCoin = catCoinAddress(cat.found);
  const [fingerprint] = expected.accountId.split(':');

  const confirmAskCoin = askCoinCheck(async outpoint => {
    const outcome = (await coins.spentAmong([outpoint])).get(outpoint);
    return outcome ? refusalOf(outcome) : null;
  });
  function signBip322(message: string) {
    return signer.signOrderbookSessionMessage(message);
  }
  const contentPorts = wires.contentPorts(account.network);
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
          spentToday: () => spentTodaySats,
          ownAddresses: [account.paymentAddress, account.ordinalsAddress],
          paymentAddress: account.paymentAddress,
        },
        intent,
        resolved
      ),
    spendableUtxos: async () => {
      try {
        funding = await wires.readFunding(
          fingerprint,
          account.nativeSegwitDescriptor,
          account.paymentAddress
        );
        return funding.coins;
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        throw new Error(`funding-read-failed: ${withSpentCoinText(why, 'signed')}`);
      }
    },
    heldCoins: () => funding?.held ?? null,
    otherAddressFunds: () =>
      readOtherAddressFunds({
        coins: funding?.otherAddressCoins ?? [],
        paymentAddress: account.paymentAddress,
        contentCheck: contentIndexEndpoints(account.network) ? 'checked' : 'not-checkable',
        classify: outpoint => wires.scanOtherCoin(account.network, outpoint),
        feeRates: wires.feeRates,
      }),
    ...contentPorts,
    resolveCatUtxo: requested => {
      if (cat === null || requested !== catId) {
        throw new Error(
          `catId mismatch: call names ${catId ?? '<none>'}, service asked for ${requested}`
        );
      }
      if ('error' in cat) throw cat.error;
      return resolveCatFundingUtxo(cat.found, networkLabel);
    },
    // An autonomous ask needs no consent; the service asks for it only
    // in manual mode, which runs in the popup.
    confirmAskPublication: () => Promise.reject(new Error('manual confirmation runs in the popup')),
    confirmAskCoin,
    validateBidPsbt: args => validateBidPsbtWithSdk(args),
    signWithConfirmation: () => Promise.reject(new Error('manual signing runs in the popup')),
    signSilently: (psbt, inputIndexes, purpose) => signer.signSilently(psbt, inputIndexes, purpose),
    signBidInputs: (psbt, inputIndexes) => signer.signBidInputs(psbt, inputIndexes),
    // The signed bid leaves only while the policy still holds: agent mode
    // switched off or the policy changed after the signature posts nothing
    // (the booking stays), and neither does a bid whose coin was spent since:
    // the sale it offers would replace that transaction.
    postBid: wires.bidPoster({
      signBip322,
      confirmPost: async bid => {
        await signer.confirmPolicy();
        await signer.confirmUnspent(base64.decode(bid.psbtBase64));
      },
    }),
    // An ask leaves only while the policy still holds and nothing spent the
    // cat's coin since, like a bid.
    publishAsk: wires.askPublisher({
      signBip322,
      confirmPost: async ask => {
        await signer.confirmPolicy();
        await confirmAskCoin(ask.sellerUtxo);
      },
    }),
    broadcast: wires.broadcaster(stored.networkConfiguration, coins),
    bookings: signer.bookings,
  };

  const service = new Cat21RpcService(deps);
  return namingWhatStaysBooked(deps.bookings, () => runDeclared(service, declared));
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
