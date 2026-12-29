import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { decryptMnemonic } from '@stacks/encryption';
import { browserStorage } from '@tests/unit/browser-storage';
import {
  BIP84_FIRST_ADDRESS,
  BIP84_SECOND_ADDRESS,
  BIP86_FIRST_ADDRESS,
  FINGERPRINT,
  UNLOCK_ID,
  areas,
  storedRoot,
  unreadableRoots,
} from '@tests/unit/key-access-fixtures';
import { limitsInStorage } from '@tests/unit/limits-in-storage';
import { limitsOf } from '@tests/unit/limits-port';
import { onBuiltIn } from '@tests/unit/sent-on';
import { spendersNotAsked } from '@tests/unit/spenders-not-asked';
import {
  type AgentActionKind,
  type AgentPolicy,
  BroadcastOutcomeUnknownError,
  type CatUtxoContent,
  type CatUtxoUnknownCause,
  FundingNotReadyError,
  Network,
  OrdHttpStatusError,
  cat21OrdKeyOfCat,
  createBid,
  executeMint,
  executeTransfer,
  inspectCatUtxoViaOrd,
  keepNumbersOnOneLine,
  parseCatId,
} from 'ordpool-sdk/core';
import { builtCoinAnswers, routesForCoinAnswers } from 'ordpool-sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BITCOIN_API_BASE_URL_MAINNET,
  BITCOIN_API_BASE_URL_TESTNET3,
  WalletDefaultNetworkConfigurationIds,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import { createBidAttempt } from '@shared/cat21/bid-refusals';
import type { Cat21OrdCat } from '@shared/cat21/cat21-ord-cats';
import { agentLockedDetail } from '@shared/cat21/damaged-spend-record';
import { BID_IS_KEPT, bidRequestOf, createKeptBids } from '@shared/cat21/kept-bids';
import { ASK_IS_OPEN } from '@shared/cat21/outcome-unknown';
import type { SendOrder } from '@shared/cat21/send-order';
import { SendRefusedError } from '@shared/cat21/send-refusals';
import { AGENT_OPERATION_KINDS } from '@shared/cat21/stored-agent-policy';
import {
  AGENT_LIMITS_KEY,
  AGENT_LIMITS_MOVED_KEY,
  agentModeOffKey,
} from '@shared/storage/agent-limits-keys';
import { OWN_SENDS_KEY } from '@shared/storage/own-sends-keys';
import { SPEND_LEDGER_KEY } from '@shared/storage/spend-ledger-key';

import { postBidToCat21Orderbook } from '@app/common/cat21-orderbook/cat21-orderbook-client';

import { createAgentLimits } from './agent-limits';
import { type AgentCallWires, runAutonomousCat21Call } from './background-agent-call';
import {
  type ExpectedAccount,
  SignerError,
  createBackgroundSigner,
  keyAccessOn,
} from './background-signer';
import { ordContentPorts, postBidWithSession } from './cat21-deps-io';
import type { Cat21RpcDeps } from './cat21-rpc.service';
import { createOneAtATime } from './one-at-a-time';
import { assertOrderInUse } from './order-in-use';
import type { CoinSpend, Whereabouts } from './outspend-read';
import { createOwnSends } from './own-sends';
import type { NetworkTransaction } from './same-payment';
import { createNoteTransaction, createSendTransaction } from './send-transaction';
import { NewLedgerNotStoredError, RecordDamagedError, createSpendLedger } from './spend-ledger';
import { RELEASE_MS, SECOND_LOOK_MS, createSpentCoins } from './spent-coins';
import type { Cat21Intent } from './types';
import { createWalletChangeMark } from './wallet-change-mark';

// The SDK as it is; one action can be made to end with an error of the SDK.
vi.mock('ordpool-sdk/core', async importOriginal => {
  const actual = await importOriginal<typeof import('ordpool-sdk/core')>();
  return {
    ...actual,
    executeMint: vi.fn(actual.executeMint),
    executeTransfer: vi.fn(actual.executeTransfer),
    createBid: vi.fn(actual.createBid),
  };
});

// The decryption key access runs, observed: the same function, a spy around it.
vi.mock('@stacks/encryption', async importOriginal => {
  const actual = await importOriginal<typeof import('@stacks/encryption')>();
  return { ...actual, decryptMnemonic: vi.fn(actual.decryptMnemonic) };
});

vi.mock('@app/common/cat21-orderbook/cat21-orderbook-client', async importOriginal => ({
  ...(await importOriginal<typeof import('@app/common/cat21-orderbook/cat21-orderbook-client')>()),
  postBidToCat21Orderbook: vi.fn(),
}));

// Every call decrypts the seed anew for each step, which is slow on purpose.
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  vi.mocked(decryptMnemonic).mockClear();
});

/** What an agent reads when the last look at the limits stops what it signed. */
const LIMITS_CHANGED =
  'limits-changed: The limits for agents were changed or turned off after this was signed, or could not be read, so nothing was sent.';
const LOCKED =
  'locked: The wallet was locked or reloaded after this was signed, so nothing was sent. Start again.';
const ACCOUNT_ID = `${FINGERPRINT}:0`;
const PAYMENT = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP84_FIRST_ADDRESS));
const CAT_TXID = 'bb'.repeat(32);
/** The cat's id: its mint txid. */
const CAT_ID = parseCatId(CAT_TXID);
const FUNDING = { txid: 'aa'.repeat(32), vout: 1, value: 100_000 };
const POLICY: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 1_000,
  allowedCounterparties: [],
  allowedOperations: [...AGENT_OPERATION_KINDS],
};

/** cat21-ord's record of a cat on the account's ordinals address, a 546-sat coin. */
const CAT: Cat21OrdCat = {
  catId: CAT_ID,
  number: 7,
  satpoint: `${CAT_TXID}:0:0`,
  address: BIP86_FIRST_ADDRESS,
  content_type: null,
  height: 1,
  fee: 1,
  weight: 1,
  value: 546,
  block_hash: null,
  timestamp: 0,
};

function onlyTheCat(outpoint: string): CatUtxoContent {
  return {
    indexed: true,
    spent: false,
    assets: [{ kind: 'cat', catId: CAT_ID, number: 7, satpoint: `${outpoint}:0`, sat: 5_000 }],
    runeNames: [],
    runeBalances: null,
    rareSats: [],
    moreRareSats: false,
  };
}

/** What the browser stores for the service worker, and the areas that take no write. */
function browserAreas() {
  return {
    local: new Map<string, unknown>(),
    session: new Map<string, unknown>(),
    full: new Set<'local' | 'session'>(),
  };
}

async function harness(
  opts: {
    /** The areas of a worker before this one. */
    on?: ReturnType<typeof browserAreas>;
    policy?: unknown;
    unlocked?: boolean;
    root?: Record<string, unknown>;
    broadcastOutcomeUnknown?: boolean;
    cat?: Cat21OrdCat;
    storedLedger?: unknown;
  } = {}
) {
  const root = opts.root ?? (await storedRoot());
  const policies: Record<string, unknown> = {
    [ACCOUNT_ID]: 'policy' in opts ? opts.policy : POLICY,
  };
  const keyAccess = keyAccessOn(areas(root, { unlocked: opts.unlocked }));
  const { local: store, session, full } = opts.on ?? browserAreas();
  if (opts.storedLedger !== undefined) store.set(SPEND_LEDGER_KEY, opts.storedLedger);
  const ledger = createSpendLedger({
    local: {
      get: (key: string) => Promise.resolve(store.has(key) ? { [key]: store.get(key) } : {}),
      set: (items: Record<string, unknown>) => {
        if (full.has('local')) return Promise.reject(new Error('QUOTA_BYTES'));
        for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
        return Promise.resolve();
      },
    },
    now: () => today.now,
    oneAtATime: createOneAtATime(),
  });
  /** What the server answers: the txid, or with a `status` its words. */
  const broadcast = vi.fn(
    (rawHex: string): Promise<{ txid: string; status?: number }> =>
      opts.broadcastOutcomeUnknown
        ? Promise.reject(new BroadcastOutcomeUnknownError('broadcast HTTP 502: bad gateway'))
        : Promise.resolve({
            txid: btc.Transaction.fromRaw(hex.decode(rawHex)).id,
          })
  );
  const postBid = vi.fn((_bid: Parameters<Cat21RpcDeps['postBid']>[0]) => Promise.resolve());
  const publishAsk = vi.fn((_ask: Parameters<Cat21RpcDeps['publishAsk']>[0]) => Promise.resolve());
  const sessionSigners: ((message: string) => Promise<string>)[] = [];
  const unlock = { id: await keyAccess.readUnlockId() };
  const storedWallet = { id: 'this wallet' };
  const clock = { ms: Date.parse('2026-12-12T12:00:00Z') };
  const storage = { fails: false };
  const today = { now: new Date('2026-12-12T12:00:00Z') };
  const area = {
    get: (key: string) =>
      storage.fails
        ? Promise.reject(new Error('storage is gone'))
        : Promise.resolve(session.has(key) ? { [key]: structuredClone(session.get(key)) } : {}),
    set: (items: Record<string, unknown>) => {
      if (full.has('session')) return Promise.reject(new Error('QUOTA_BYTES'));
      for (const [k, v] of Object.entries(items)) session.set(k, structuredClone(v));
      return Promise.resolve();
    },
  };
  const inTurn = createOneAtATime();
  const spentCoins = createSpentCoins({
    area,
    inTurn,
    now: () => clock.ms,
    readSpend: () => Promise.resolve<CoinSpend>('unspent'),
    ...spendersNotAsked,
  });
  const readWhereabouts = vi.fn(() =>
    Promise.reject<Whereabouts>(new Error('the network is not asked here'))
  );
  const readTransaction = vi.fn(() =>
    Promise.reject<NetworkTransaction>(new Error('the network is not asked here'))
  );
  const ownSends = createOwnSends({
    area,
    inTurn,
    now: () => clock.ms,
    coins: spentCoins,
    readWhereabouts,
    readTransaction,
    readUnlockId: () => Promise.resolve(unlock.id),
  });
  const sendDeps = {
    coins: spentCoins,
    networkOf: (id: string) =>
      Promise.resolve(Object.values(defaultNetworksKeyedById).find(network => network.id === id)),
    conditions: [
      (order: SendOrder) =>
        assertOrderInUse(order, {
          readUnlockId: () => Promise.resolve(unlock.id),
          readWalletId: () => Promise.resolve(storedWallet.id),
          readRoot: () => Promise.resolve(root),
        }),
    ],
  };
  const sendTransaction = createSendTransaction({
    ...sendDeps,
    ownSends,
    post: async (_bitcoinUrl, rawTx) => {
      const { txid, status } = await broadcast(rawTx);
      return new Response(txid, { status });
    },
    keepSent: () => Promise.resolve(),
  });
  const wires: AgentCallWires = {
    arrivedAt: Date.now(),
    isUnlocked: () => keyAccess.isUnlocked(),
    readUnlockId: () => Promise.resolve(unlock.id),
    readWalletId: () => Promise.resolve(storedWallet.id),
    readRoot: vi.fn(() => Promise.resolve(root)),
    readLimits: limitsInStorage(() => policies),
    // The harness changes the stored wallet and its limits in place.
    changeMark: () => JSON.stringify([root, policies, unlock.id, storedWallet.id]),
    signerFor: (expected: ExpectedAccount, readPolicy, checkedPolicy) =>
      createBackgroundSigner({
        keyAccess,
        ledger,
        mayBeOut: txid => spentCoins.mayBeOut(txid),
        expected: () => expected,
        policy: id => (id === expected.accountId ? readPolicy() : Promise.resolve(undefined)),
        checkedPolicy,
        now: () => Date.parse('2026-12-12T12:00:00Z'),
      }),
    spentToday: id => ledger.spentToday(id),
    spentBeside: (id, bookingId) => ledger.spentBeside(id, bookingId),
    fetchCat: vi.fn(() => Promise.resolve(opts.cat ?? CAT)),
    availableUtxos: vi.fn(() => Promise.resolve([FUNDING])),
    touchedAmong: outpoints => spentCoins.touchedAmong(outpoints),
    contentPorts: () => ({
      classifyOutpoint: () => Promise.resolve('clean' as const),
      catUtxoContent: {
        inspectCatUtxo: (outpoint: string) => Promise.resolve(onlyTheCat(outpoint)),
      },
    }),
    earlierTries: ownSends,
    sendTransaction,
    noteTransaction: createNoteTransaction(sendDeps),
    bidPoster:
      ({ beforePosting }) =>
      async bid => {
        await beforePosting(bid);
        await postBid(bid);
      },
    keptBids: createKeptBids(),
    askPublisher: ({ signBip322, assertMayPost }) => {
      sessionSigners.push(signBip322);
      return async ask => {
        await assertMayPost();
        await publishAsk(ask);
      };
    },
  };
  /** Switches agent mode off in the stored policy, as the settings screen would. */
  function switchAgentModeOff() {
    policies[ACCOUNT_ID] = { ...POLICY, enabled: false };
  }
  /** Stores another policy, as the settings screen would. */
  function storePolicy(policy: AgentPolicy) {
    policies[ACCOUNT_ID] = policy;
  }
  return {
    wires,
    ledger,
    broadcast,
    postBid,
    publishAsk,
    sessionSigners,
    switchAgentModeOff,
    storePolicy,
    spentCoins,
    ownSends,
    readTransaction,
    readWhereabouts,
    clock,
    storage,
    root,
    policies,
    session,
    unlock,
    sendTransaction,
    today,
    storedWallet,
  };
}

/** The account's spend in a signed transaction: its inputs minus what returns to its payment address. */
function spendOf(rawHex: string, ownInputSats: number): number {
  const tx = btc.Transaction.fromRaw(hex.decode(rawHex));
  let back = 0;
  for (let i = 0; i < tx.outputsLength; i++) {
    const out = tx.getOutput(i);
    if (out.script && hex.encode(out.script) === hex.encode(PAYMENT)) back += Number(out.amount);
  }
  return ownInputSats - back;
}

/** A signed bid of 50,000 sats for the cat, the call that accepts it, and the coin it pays with. */
function bidToAccept(coinSats = 546, runestone = '') {
  const buyerKey = new Uint8Array(32).fill(7);
  const buyer = btc.p2wpkh(pubECDSA(buyerKey));
  const paid = { txid: 'ad'.repeat(32), vout: 3 };
  const offer = new btc.Transaction({
    lockTime: 21,
    allowUnknownInputs: true,
    allowUnknownOutputs: true,
  });
  offer.addInput({
    txid: CAT_TXID,
    index: 0,
    sequence: 0xfffffffd,
    witnessUtxo: {
      script: btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP86_FIRST_ADDRESS)),
      amount: BigInt(coinSats),
    },
  });
  offer.addInput({
    txid: paid.txid,
    index: paid.vout,
    sequence: 0xfffffffd,
    witnessUtxo: { script: buyer.script, amount: 60_000n },
  });
  offer.addOutput({ script: buyer.script, amount: BigInt(coinSats) });
  offer.addOutput({ script: PAYMENT, amount: BigInt(50_000 + coinSats) });
  offer.addOutput({ script: buyer.script, amount: BigInt(9_546 - coinSats) });
  if (runestone) offer.addOutput({ script: hex.decode(runestone), amount: 0n });
  offer.signIdx(buyerKey, 1);
  offer.finalizeIdx(1);
  const accept = {
    type: 'cat21_accept_bid',
    payload: {
      bidPsbt: hex.encode(offer.toPSBT()),
      expectedPriceSats: 50_000,
      expectedCatId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      expectedSellerUtxo: { txid: CAT_TXID, vout: 0 },
      mode: 'autonomous' as const,
    },
  };
  return { accept, paid };
}

describe('an autonomous call runs in the background: the real service, signer, key access and ledger', () => {
  it('a transfer: signed with the account keys, the cat whole to the recipient, booked before the broadcast', async () => {
    const { wires, ledger, broadcast } = await harness();
    const result = await runAutonomousCat21Call(
      {
        type: 'cat21_transfer',
        payload: { catId: CAT_ID, recipient: BIP84_SECOND_ADDRESS, feeRate: 2, mode: 'autonomous' },
      },
      wires
    );
    expect(result).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
    const rawHex = broadcast.mock.calls[0][0];
    const tx = btc.Transaction.fromRaw(hex.decode(rawHex));
    expect(hex.encode(tx.getInput(0).txid ?? new Uint8Array())).toBe(CAT_TXID);
    expect(tx.getOutput(0).script).toEqual(
      btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP84_SECOND_ADDRESS))
    );
    expect(tx.getOutput(0).amount).toBe(546n);
    for (let i = 0; i < tx.inputsLength; i++) {
      expect(tx.getInput(i).finalScriptWitness?.length ?? 0).toBeGreaterThan(0);
    }
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(spendOf(rawHex, 546 + FUNDING.value));
  });

  it('a mint nobody knows the outcome of: a new payment to its recipient is told of it', async () => {
    const { wires, broadcast, ownSends } = await harness({ broadcastOutcomeUnknown: true });
    const result = await runAutonomousCat21Call(
      {
        type: 'cat21_mint',
        payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' },
      },
      wires
    );
    expect(result.ok).toBe(false);
    const { id } = btc.Transaction.fromRaw(hex.decode(broadcast.mock.calls[0][0]));
    const script = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP86_FIRST_ADDRESS));
    const owner = {
      accountId: ACCOUNT_ID,
      network: WalletDefaultNetworkConfigurationIds.mainnet,
    };
    expect(await ownSends.triesTo(owner, hex.encode(script))).toEqual({ open: [id], ended: [] });
  });

  it('a transfer carrying assetConsents: refused, nothing signed or sent', async () => {
    // Confirming what leaves with a coin is for a person in the wallet; an
    // agent's call never carries it through.
    const { wires, broadcast, ledger } = await harness();
    const payload = {
      catId: CAT_ID,
      recipient: BIP84_SECOND_ADDRESS,
      feeRate: 2,
      mode: 'autonomous' as const,
      assetConsents: [{ token: 'ab'.repeat(32) }],
    };
    const result = await runAutonomousCat21Call({ type: 'cat21_transfer', payload }, wires);
    expect(result.ok).toBe(false);
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('a mint to its own ordinals address: postage and fee booked once', async () => {
    const { wires, ledger, broadcast } = await harness();
    const result = await runAutonomousCat21Call(
      {
        type: 'cat21_mint',
        payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' },
      },
      wires
    );
    expect(result).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
    const rawHex = broadcast.mock.calls[0][0];
    expect(btc.Transaction.fromRaw(hex.decode(rawHex)).lockTime).toBe(21);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(spendOf(rawHex, FUNDING.value));
  });

  it('a spend above the per-action limit is refused by the caps, nothing signed or booked', async () => {
    const { wires, ledger, broadcast } = await harness({
      policy: { ...POLICY, maxSpendPerActionSats: 500 },
    });
    const result = await runAutonomousCat21Call(
      {
        type: 'cat21_mint',
        payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' },
      },
      wires
    );
    expect(result).toMatchObject({ ok: false, value: { reason: 'policy-denied' } });
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });
});

describe('every output of what an agent signs, in order and no further one', () => {
  const OTHER_ADDRESS = 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq';
  // Not the 546 sats of a fresh cat, so that an output of a fixed size shows.
  const cat = { ...CAT, value: 3_000 };
  // An output without an address is read too, and shown with its script.
  const readAll = { allowUnknownOutputs: true };

  function outputsOf(tx: btc.Transaction) {
    return Array.from({ length: tx.outputsLength }, (_, index) => {
      const { script = new Uint8Array(), amount } = tx.getOutput(index);
      const decoded = btc.OutScript.decode(script);
      const address =
        decoded.type === 'unknown' ? hex.encode(script) : btc.Address(btc.NETWORK).encode(decoded);
      return { address, sats: Number(amount) };
    });
  }

  it.each([
    {
      name: 'a mint',
      type: 'cat21_mint',
      payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2 },
      outputs: [
        { address: BIP86_FIRST_ADDRESS, sats: 546 },
        // 100,000 of the coin - 546 - 2 sat/vB * 153 vB
        { address: BIP84_FIRST_ADDRESS, sats: 99_148 },
      ],
    },
    {
      name: 'a mint with a tip',
      type: 'cat21_mint',
      payload: {
        recipient: BIP86_FIRST_ADDRESS,
        feeRate: 2,
        tip: { address: OTHER_ADDRESS, value: 1_000 },
      },
      outputs: [
        { address: BIP86_FIRST_ADDRESS, sats: 546 },
        { address: OTHER_ADDRESS, sats: 1_000 },
        // 100,000 of the coin - 546 - 1,000 - 2 sat/vB * 184 vB
        { address: BIP84_FIRST_ADDRESS, sats: 98_086 },
      ],
    },
    {
      name: 'a transfer',
      type: 'cat21_transfer',
      payload: { catId: CAT_ID, recipient: BIP84_SECOND_ADDRESS, feeRate: 2 },
      outputs: [
        { address: BIP84_SECOND_ADDRESS, sats: 3_000 },
        // 100,000 of the coin + 3,000 of the cat's - 3,000 - 2 sat/vB * 198 vB
        { address: BIP84_FIRST_ADDRESS, sats: 99_604 },
      ],
    },
  ])('$name', async ({ type, payload, outputs }) => {
    const { wires, broadcast } = await harness({ cat });
    const call = { type, payload: { ...payload, mode: 'autonomous' as const } };
    const result = await runAutonomousCat21Call(call, wires);
    expect(broadcast).toHaveBeenCalledTimes(1);
    const [[rawHex]] = broadcast.mock.calls;
    expect(outputsOf(btc.Transaction.fromRaw(hex.decode(rawHex), readAll))).toEqual(outputs);
    expect(result).toMatchObject({ ok: true });
  });

  it('a bid', async () => {
    const { wires, postBid } = await harness({ cat: { ...cat, address: BIP84_SECOND_ADDRESS } });
    const payload = {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      catNumber: 7,
      bidSats: 30_000,
      sellerPaymentAddress: OTHER_ADDRESS,
      feeRate: 2,
      mode: 'autonomous' as const,
    };
    const result = await runAutonomousCat21Call({ type: 'cat21_place_bid', payload }, wires);
    expect(postBid).toHaveBeenCalledTimes(1);
    const [[{ psbtBase64 }]] = postBid.mock.calls;
    expect(outputsOf(btc.Transaction.fromPSBT(base64.decode(psbtBase64), readAll))).toEqual([
      { address: BIP86_FIRST_ADDRESS, sats: 3_000 },
      // the bid of 30,000 + 3,000 of the seller's coin
      { address: OTHER_ADDRESS, sats: 33_000 },
      // 100,000 of the coin - 30,000 - 3,000 - 2 sat/vB * 252 vB, the seller's input included
      { address: BIP84_FIRST_ADDRESS, sats: 66_496 },
    ]);
    expect(result).toMatchObject({ ok: true });
  });
});

describe('a call while the spend ledger is damaged', () => {
  // The day the agent can spend again: two changes of the UTC day after it was found.
  const OPENS = Date.parse('2026-12-14T00:00:00Z');
  const LOCKED = agentLockedDetail(OPENS);
  const calls = [
    ['cat21_mint', { recipient: BIP86_FIRST_ADDRESS, feeRate: 2 }],
    ['cat21_transfer', { catId: CAT_ID, recipient: BIP84_SECOND_ADDRESS, feeRate: 2 }],
  ] as const;

  it.each(calls)('%s is refused as the daily limit used up', async (type, intent) => {
    const { wires, broadcast } = await harness({ storedLedger: 'corrupt' });
    const payload = { ...intent, mode: 'autonomous' as const };
    expect(await runAutonomousCat21Call({ type, payload }, wires)).toEqual({
      ok: false,
      value: { reason: 'policy-denied', detail: LOCKED },
    });
    expect(broadcast).not.toHaveBeenCalled();
  });

  it.each(calls)('%s is refused too when only the booking finds it', async (type, intent) => {
    const { wires, broadcast } = await harness({ storedLedger: 'corrupt' });
    const payload = { ...intent, mode: 'autonomous' as const };
    const early = { ...wires, spentToday: () => Promise.resolve(0) };
    const result = await runAutonomousCat21Call({ type, payload }, early);
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain(LOCKED);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the earliest end',
      new RecordDamagedError({ atLeast: OPENS }),
      agentLockedDetail({ atLeast: OPENS }),
    ],
    ['no end that is known', new RecordDamagedError(null), agentLockedDetail(null)],
    ['a new ledger that is not stored', new NewLedgerNotStoredError(), agentLockedDetail(null)],
  ])('%s: refused as the daily limit used up', async (_, refusal, detail) => {
    const { wires, broadcast } = await harness({ storedLedger: 'corrupt' });
    const [[type, intent]] = calls;
    const payload = { ...intent, mode: 'autonomous' as const };
    const early = {
      ...wires,
      spentToday: () => Promise.reject(refusal),
    };
    expect(await runAutonomousCat21Call({ type, payload }, early)).toEqual({
      ok: false,
      value: { reason: 'policy-denied', detail },
    });
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe('two calls at once', () => {
  const SECOND = { txid: 'ac'.repeat(32), vout: 0, value: 200_000 };
  const mint = {
    type: 'cat21_mint',
    payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
  };
  const overLimit = {
    ok: false,
    value: { reason: 'broadcast-failed', detail: 'sign-failed: over-limit' },
  };

  /** An account whose daily limit holds one such spend and not two. */
  async function accountForOne() {
    const alone = await harness();
    await runAutonomousCat21Call(mint, alone.wires);
    const [[rawHex]] = alone.broadcast.mock.calls;
    const spend = spendOf(rawHex, FUNDING.value);
    expect(spend).toBeGreaterThan(0);
    const account = await harness({ policy: { ...POLICY, dailyCapSats: spend * 2 - 1 } });
    return { ...account, spend };
  }

  /** The wires of a call that has its transaction ready and signs it once `turn` is there. */
  function signingAfter(wires: AgentCallWires, turn: Promise<unknown>) {
    const isReady = Promise.withResolvers<void>();
    const held: AgentCallWires = {
      ...wires,
      signerFor(...args) {
        const signer = wires.signerFor(...args);
        return {
          ...signer,
          async signSilently(...signing) {
            isReady.resolve();
            await turn;
            return signer.signSilently(...signing);
          },
        };
      },
    };
    return { held, isReady: isReady.promise };
  }

  /** The wires of a call that hands its signed transaction over once `turn` is there. */
  function sendingAfter(wires: AgentCallWires, turn: Promise<unknown>) {
    const isSigned = Promise.withResolvers<void>();
    const held: AgentCallWires = {
      ...wires,
      async sendTransaction(...sending) {
        isSigned.resolve();
        await turn;
        return wires.sendTransaction(...sending);
      },
    };
    return { held, isSigned: isSigned.promise };
  }

  /** The second call signs once the first one is booked, which is noted after the second's end. */
  async function secondWhileFirstIsBooked(wires: AgentCallWires, wiresOfSecond: AgentCallWires) {
    const isFirstBooked = Promise.withResolvers<void>();
    const isSecondOver = Promise.withResolvers<void>();
    const second = signingAfter(wiresOfSecond, isFirstBooked.promise);
    const secondCall = runAutonomousCat21Call(mint, second.held);
    await second.isReady;
    const first = sendingAfter(wires, isSecondOver.promise);
    const firstCall = runAutonomousCat21Call(mint, first.held);
    await first.isSigned;
    isFirstBooked.resolve();
    const resultOfSecond = await secondCall;
    isSecondOver.resolve();
    return [await firstCall, resultOfSecond];
  }

  function txidsOf(broadcast: Awaited<ReturnType<typeof harness>>['broadcast']) {
    return broadcast.mock.calls.map(([rawHex]) => btc.Transaction.fromRaw(hex.decode(rawHex)).id);
  }

  it('that fit the daily limit only singly: exactly one is signed and booked', async () => {
    const { wires, ledger, broadcast, spend } = await accountForOne();
    // Both ask for their booking before either has it. The check of a booking takes a moment,
    // the second one's longer: read side by side, the total would let both through. Nothing
    // is noted until both have their answer.
    const areBothAsking = Promise.withResolvers<void>();
    const areBothAnswered = Promise.withResolvers<void>();
    const book = ledger.bookIfAllowed;
    let asking = 0;
    let answered = 0;
    vi.spyOn(ledger, 'bookIfAllowed').mockImplementation(async (account, sats, allow, ...rest) => {
      asking += 1;
      const moment = asking * 20;
      if (asking === 2) areBothAsking.resolve();
      await areBothAsking.promise;
      try {
        return await book(
          account,
          sats,
          async (...read) => {
            await new Promise(resolve => setTimeout(resolve, moment));
            return allow(...read);
          },
          ...rest
        );
      } finally {
        answered += 1;
        if (answered === 2) areBothAnswered.resolve();
      }
    });
    const { held } = sendingAfter(wires, areBothAnswered.promise);
    const results = await Promise.all([
      runAutonomousCat21Call(mint, held),
      runAutonomousCat21Call(mint, held),
    ]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(spend);
  });

  it('that make the same transaction, the first one done: both name it, booked is one spend', async () => {
    const { wires, ledger, broadcast, spend } = await accountForOne();
    const isFirstDone = Promise.withResolvers<void>();
    const second = signingAfter(wires, isFirstDone.promise);
    const secondCall = runAutonomousCat21Call(mint, second.held);
    await second.isReady;
    const resultOfFirst = await runAutonomousCat21Call(mint, wires);
    isFirstDone.resolve();
    const results = [resultOfFirst, await secondCall];
    const [txid] = txidsOf(broadcast);
    expect(results).toEqual([
      { ok: true, value: expect.objectContaining({ txid }) },
      { ok: true, value: expect.objectContaining({ txid }) },
    ]);
    expect(txidsOf(broadcast)).toEqual([txid, txid]);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(spend);
  });

  it('that make the same transaction, the first one booked and not noted: only the first is signed', async () => {
    const { wires, ledger, broadcast, spend } = await accountForOne();
    const results = await secondWhileFirstIsBooked(wires, wires);
    expect(results).toEqual([expect.objectContaining({ ok: true }), overLimit]);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(spend);
  });

  it('that pay with two coins, the first one booked: the second is over the limit', async () => {
    const { wires, ledger, broadcast, spend } = await accountForOne();
    const results = await secondWhileFirstIsBooked(wires, {
      ...wires,
      availableUtxos: () => Promise.resolve([SECOND]),
    });
    expect(results).toEqual([expect.objectContaining({ ok: true }), overLimit]);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(spend);
  });
});

describe('the booking of an autonomous call stays when the node may have taken it', () => {
  const TIP_ADDRESS = 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq';
  it.each([
    { name: 'a mint', payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2 }, cat: CAT },
    {
      name: 'a mint with a tip',
      payload: {
        recipient: BIP86_FIRST_ADDRESS,
        feeRate: 2,
        tip: { address: TIP_ADDRESS, value: 1_000 },
      },
      cat: CAT,
    },
    {
      name: 'a transfer',
      payload: { catId: CAT_ID, recipient: BIP84_SECOND_ADDRESS, feeRate: 2 },
      cat: CAT,
    },
    {
      name: 'a transfer of a 3000-sat cat',
      payload: { catId: CAT_ID, recipient: BIP84_SECOND_ADDRESS, feeRate: 2 },
      cat: { ...CAT, value: 3_000 },
    },
  ])('$name: result-unknown books what a sent one books', async ({ payload, cat }) => {
    const type = 'catId' in payload ? 'cat21_transfer' : 'cat21_mint';
    const sent = await harness({ cat });
    await runAutonomousCat21Call({ type, payload: { ...payload, mode: 'autonomous' } }, sent.wires);
    const sentSats = await sent.ledger.spentToday(ACCOUNT_ID);
    expect(sentSats).toBeGreaterThan(0);

    const unknown = await harness({ cat, broadcastOutcomeUnknown: true });
    const result = await runAutonomousCat21Call(
      { type, payload: { ...payload, mode: 'autonomous' } },
      unknown.wires
    );
    expect(result).toMatchObject({ ok: false, value: { reason: 'result-unknown' } });
    expect(await unknown.ledger.spentToday(ACCOUNT_ID)).toBe(sentSats);
  });
});

describe('an autonomous call after one whose outcome is open', () => {
  const mint = {
    type: 'cat21_mint',
    payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
  };
  function turnedDown() {
    return Promise.resolve({
      txid: 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met"}',
      status: 400,
    });
  }

  it('signs nothing with its coins, and books nothing more', async () => {
    const { wires, ledger, broadcast } = await harness({ broadcastOutcomeUnknown: true });
    await runAutonomousCat21Call(mint, wires);
    const booked = await ledger.spentToday(ACCOUNT_ID);
    expect(booked).toBeGreaterThan(0);
    expect(await runAutonomousCat21Call(mint, wires)).toMatchObject({ ok: false });
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(booked);
  });

  it('that makes the same transaction hears that it is open, and is booked once', async () => {
    const transfer = {
      type: 'cat21_transfer',
      payload: {
        catId: CAT_ID,
        recipient: BIP84_SECOND_ADDRESS,
        feeRate: 2,
        mode: 'autonomous' as const,
      },
    };
    const { wires, ledger, broadcast, spentCoins } = await harness({
      broadcastOutcomeUnknown: true,
    });
    // The two calls chose their coins at the same time.
    const together = {
      ...wires,
      touchedAmong: () => Promise.resolve({ held: new Map(), freed: new Set<string>() }),
    };
    await runAutonomousCat21Call(transfer, together);
    const booked = await ledger.spentToday(ACCOUNT_ID);
    broadcast.mockImplementationOnce(turnedDown);
    expect(await runAutonomousCat21Call(transfer, together)).toMatchObject({
      ok: false,
      value: {
        reason: 'result-unknown',
        detail: expect.stringContaining('may already be on its way'),
      },
    });
    const [[first], [second]] = broadcast.mock.calls;
    expect(btc.Transaction.fromRaw(hex.decode(second)).id).toBe(
      btc.Transaction.fromRaw(hex.decode(first)).id
    );
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(booked);
    const coin = `${FUNDING.txid}:${FUNDING.vout}`;
    expect([...(await spentCoins.touchedAmong([coin])).held]).toEqual([[coin, 'unclear']]);
  });
});

describe('a mint of an agent and earlier sends to its recipient', () => {
  const SECOND = { txid: 'ac'.repeat(32), vout: 0, value: 200_000 };
  const COINS = [FUNDING, SECOND].map(({ txid, vout }) => `${txid}:${vout}`);
  const OWNER = { accountId: ACCOUNT_ID, network: WalletDefaultNetworkConfigurationIds.mainnet };
  const RECIPIENT = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP86_FIRST_ADDRESS));
  const mint = {
    type: 'cat21_mint',
    payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
  };
  const REFUSED =
    "An earlier transaction to this address may have been sent, so nothing was signed. Do not ask for this mint again. Ask the person to check the wallet's activity; they can mint again in the wallet.";
  const REFUSED_LATE =
    "An earlier transaction to this address may have been sent, so nothing was sent. Do not ask for this mint again. Ask the person to check the wallet's activity; they can mint again in the wallet.";

  function txidOf(rawHex: string) {
    return btc.Transaction.fromRaw(hex.decode(rawHex)).id;
  }
  /** An account with two clean coins, each enough for a mint. */
  async function account() {
    const all = await harness();
    vi.mocked(all.wires.availableUtxos).mockResolvedValue([FUNDING, SECOND]);
    function unclear() {
      return Promise.reject(new BroadcastOutcomeUnknownError('broadcast HTTP 502: bad gateway'));
    }
    return { ...all, unclear };
  }
  /** An account whose first mint may have been sent. */
  async function accountAfterOne() {
    const all = await account();
    all.broadcast.mockImplementationOnce(all.unclear);
    expect(await runAutonomousCat21Call(mint, all.wires)).toMatchObject({ ok: false });
    const txid = txidOf(all.broadcast.mock.calls[0][0]);
    return { ...all, txid, booked: await all.ledger.spentToday(ACCOUNT_ID) };
  }

  it('is refused while the outcome of one is open: nothing signed, nothing booked', async () => {
    const { wires, ledger, broadcast, txid, booked } = await accountAfterOne();
    vi.mocked(wires.availableUtxos).mockClear();
    expect(await runAutonomousCat21Call(mint, wires)).toEqual({
      ok: false,
      value: {
        reason: 'intent-invariant-violated',
        detail: REFUSED,
        earlierTxids: [txid],
      },
    });
    expect(wires.availableUtxos).not.toHaveBeenCalled();
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(booked);
  });

  it.each<[string, Whereabouts]>([
    ['the network knows it', { is: 'known' }],
    ['a block holds another one with its coin', { is: 'overtaken', by: 'ee'.repeat(32) }],
  ])('goes out once %s, which it looks up itself', async (_label, found) => {
    const { wires, broadcast, readTransaction, readWhereabouts } = await accountAfterOne();
    readWhereabouts.mockResolvedValue(found);
    readTransaction.mockResolvedValue({
      lockTime: 0,
      outpoints: [COINS[0]],
      inputScripts: [hex.encode(PAYMENT)],
      payouts: [{ script: hex.encode(PAYMENT), sats: 90_000 }],
    });
    expect(await runAutonomousCat21Call(mint, wires)).toMatchObject({ ok: true });
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it('goes out after one the node surely refused', async () => {
    const { wires, broadcast } = await account();
    broadcast.mockResolvedValueOnce({
      txid: 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met"}',
      status: 400,
    });
    expect(await runAutonomousCat21Call(mint, wires)).toMatchObject({ ok: false });
    expect(await runAutonomousCat21Call(mint, wires)).toMatchObject({ ok: true });
  });

  it.each([
    ['with the password it had', 'this wallet'],
    ['after the same words got a new password', 'the name with the new password'],
  ])('is refused also after a mint to somebody else, %s', async (_label, walletId) => {
    const { wires, broadcast, storedWallet, txid } = await accountAfterOne();
    const third = { txid: 'ad'.repeat(32), vout: 0, value: 200_000 };
    vi.mocked(wires.availableUtxos).mockResolvedValue([FUNDING, SECOND, third]);
    storedWallet.id = walletId;
    const elsewhere = { ...mint, payload: { ...mint.payload, recipient: BIP84_SECOND_ADDRESS } };
    expect(await runAutonomousCat21Call(elsewhere, wires)).toMatchObject({ ok: true });
    expect(await runAutonomousCat21Call(mint, wires)).toEqual({
      ok: false,
      value: {
        reason: 'intent-invariant-violated',
        detail: REFUSED,
        earlierTxids: [txid],
      },
    });
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it('goes to another recipient meanwhile', async () => {
    const { wires } = await accountAfterOne();
    const elsewhere = { ...mint, payload: { ...mint.payload, recipient: BIP84_SECOND_ADDRESS } };
    expect(await runAutonomousCat21Call(elsewhere, wires)).toMatchObject({ ok: true });
  });

  it('is refused while the wallet cannot read which there are', async () => {
    const { wires, ledger, broadcast, session } = await account();
    session.set(OWN_SENDS_KEY, 'unreadable');
    expect(await runAutonomousCat21Call(mint, wires)).toEqual({
      ok: false,
      value: {
        reason: 'intent-invariant-violated',
        detail:
          'spent-coins-unreadable: The wallet could not check which coins are already spent, so nothing was signed. Try again in a moment.',
      },
    });
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  /** A mint of a person to the same recipient, with a coin of its own. */
  function mintOfAPerson(unlockId: string | null): SendOrder {
    const key = new Uint8Array(32).fill(1);
    const { script } = btc.p2wpkh(pubECDSA(key));
    const tx = new btc.Transaction({ lockTime: 21 });
    tx.addInput({
      txid: 'ad'.repeat(32),
      index: 0,
      witnessUtxo: { script, amount: 2_000n },
      sequence: 0xfffffffe,
    });
    tx.addOutput({ script: RECIPIENT, amount: 546n });
    tx.sign(key);
    tx.finalize();
    return {
      rawTx: hex.encode(tx.extract()),
      accountId: ACCOUNT_ID,
      isAccountNamedByRequest: false,
      unlockId,
      walletId: 'this wallet',
      networkId: WalletDefaultNetworkConfigurationIds.mainnet,
      isNetworkNamedBySite: false,
      replacedTxid: null,
    };
  }

  it.each([
    ['has its turn and is noted only then', true],
    ['is noted and on its way', false],
  ])('stays here when, after it was signed, one of a person %s', async (_label, isInItsTurn) => {
    const { wires, ledger, broadcast, spentCoins, ownSends, sendTransaction, session, unlock } =
      await account();
    const person = mintOfAPerson(unlock.id);
    const mayGoOn = Promise.withResolvers<void>();
    const isThere = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<{ txid: string }>();
    broadcast.mockImplementationOnce(() => {
      if (!isInItsTurn) isThere.resolve();
      return answer.promise;
    });
    let ofThePerson: Promise<string> | undefined;
    let signed = '';
    const { signerFor } = wires;
    wires.signerFor = (...args) => {
      const signer = signerFor(...args);
      return {
        ...signer,
        async signSilently(...asked) {
          const result = await signer.signSilently(...asked);
          signed = result.hex;
          ofThePerson = sendTransaction(person, {
            async assertMaySend() {
              if (!isInItsTurn) return;
              isThere.resolve();
              await mayGoOn.promise;
            },
          });
          await isThere.promise;
          return result;
        },
      };
    };
    const { touchedAmong } = spentCoins;
    // The mint waits for its turn from its own question about the coins on.
    vi.spyOn(spentCoins, 'touchedAmong').mockImplementation(outpoints => {
      const touched = touchedAmong(outpoints);
      if (signed && isInItsTurn) mayGoOn.resolve();
      return touched;
    });

    expect(await runAutonomousCat21Call(mint, wires)).toEqual({
      ok: false,
      value: {
        reason: 'intent-invariant-violated',
        detail: REFUSED_LATE,
        earlierTxids: [txidOf(person.rawTx)],
      },
    });
    expect(broadcast.mock.calls).toEqual([[person.rawTx]]);
    // Its coins are free, and it is kept nowhere to be sent again.
    expect((await spentCoins.touchedAmong(COINS)).held).toEqual(new Map());
    expect((await ownSends.triesTo(OWNER, hex.encode(RECIPIENT))).open).toEqual([
      txidOf(person.rawTx),
    ]);
    expect(signed).not.toBe('');
    const stored = JSON.stringify([...session.values()]);
    expect(stored).toContain(txidOf(person.rawTx));
    expect(stored).not.toContain(signed);
    expect(stored).not.toContain(txidOf(signed));
    // What was signed stays booked.
    expect(await ledger.spentToday(ACCOUNT_ID)).toBeGreaterThan(0);
    answer.resolve({ txid: txidOf(person.rawTx) });
    await ofThePerson;
  });
});

it('an agent hears that the outcome is unknown when the notes cannot be read, and it is booked', async () => {
  const { wires, ledger, broadcast, storage } = await harness();
  const result = await runAutonomousCat21Call(
    {
      type: 'cat21_mint',
      payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' },
    },
    {
      ...wires,
      sendTransaction(order, step) {
        storage.fails = true;
        return wires.sendTransaction(order, step);
      },
    }
  );
  expect(result).toMatchObject({ ok: false, value: { reason: 'result-unknown' } });
  expect(broadcast).not.toHaveBeenCalled();
  expect(await ledger.spentToday(ACCOUNT_ID)).toBeGreaterThan(0);
});

describe('a call while the coins are still being checked', () => {
  const sentence = 'Still checking what the funding coins hold. Try again in a moment.';
  it.each([
    {
      name: 'a mint',
      type: 'cat21_mint',
      action: executeMint,
      cat: CAT,
      payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2 },
    },
    {
      name: 'a transfer',
      type: 'cat21_transfer',
      action: executeTransfer,
      cat: CAT,
      payload: { catId: CAT_ID, recipient: BIP84_SECOND_ADDRESS, feeRate: 2 },
    },
    {
      name: 'a bid',
      type: 'cat21_place_bid',
      action: createBid,
      cat: { ...CAT, address: BIP84_SECOND_ADDRESS },
      payload: {
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        catNumber: 7,
        bidSats: 30_000,
        sellerPaymentAddress: BIP84_SECOND_ADDRESS,
        feeRate: 2,
      },
    },
  ])(
    '$name books, signs and holds nothing, and the same call goes through after it',
    async ({ type, action, cat, payload }) => {
      const { wires, ledger, broadcast, postBid, session } = await harness({ cat });
      const signed = vi.fn();
      const { signerFor } = wires;
      wires.signerFor = (...args) => {
        const signer = signerFor(...args);
        return {
          ...signer,
          signSilently: (...asked) => {
            signed();
            return signer.signSilently(...asked);
          },
          signBidInputs: (...asked) => {
            signed();
            return signer.signBidInputs(...asked);
          },
        };
      };
      const call = { type, payload: { ...payload, mode: 'autonomous' as const } };
      vi.mocked(action).mockRejectedValueOnce(
        new FundingNotReadyError('funding-scanning', sentence)
      );
      expect(await runAutonomousCat21Call(call, wires)).toEqual({
        ok: false,
        value: { reason: 'intent-invariant-violated', detail: `funding-scanning: ${sentence}` },
      });
      expect(signed).not.toHaveBeenCalled();
      expect(broadcast).not.toHaveBeenCalled();
      expect(postBid).not.toHaveBeenCalled();
      expect(session).toEqual(new Map());
      expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);

      expect(await runAutonomousCat21Call(call, wires)).toMatchObject({ ok: true });
      expect(signed).toHaveBeenCalledTimes(1);
      expect(session.size).toBeGreaterThan(0);
      expect(await ledger.spentToday(ACCOUNT_ID)).toBeGreaterThan(0);
    }
  );
});

describe('a bid books before the buyer signs', () => {
  it("books the bid, the seller's cat coin and the fee: own inputs minus change", async () => {
    const sellerCat: Cat21OrdCat = { ...CAT, address: BIP84_SECOND_ADDRESS };
    const { wires, ledger, postBid } = await harness({ cat: sellerCat });
    const result = await runAutonomousCat21Call(
      {
        type: 'cat21_place_bid',
        payload: {
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          catNumber: 7,
          bidSats: 30_000,
          sellerPaymentAddress: BIP84_SECOND_ADDRESS,
          feeRate: 2,
          mode: 'autonomous',
        },
      },
      wires
    );
    expect(result).toMatchObject({ ok: true, value: { kind: 'bid' } });
    const [posted] = postBid.mock.calls[0];
    const bid = btc.Transaction.fromPSBT(Buffer.from(posted.psbtBase64, 'base64'));
    let change = 0;
    for (let i = 0; i < bid.outputsLength; i++) {
      const out = bid.getOutput(i);
      if (out.script && hex.encode(out.script) === hex.encode(PAYMENT))
        change += Number(out.amount);
    }
    const booked = await ledger.spentToday(ACCOUNT_ID);
    expect(booked).toBe(FUNDING.value - change);
    // bid + the seller's 546-sat cat coin + a positive fee
    expect(booked).toBeGreaterThan(30_000 + 546);
  });
});

describe('a bid, which the seller finishes and sends', () => {
  const SECOND = { txid: 'ac'.repeat(32), vout: 0, value: 200_000 };
  const COIN = `${FUNDING.txid}:${FUNDING.vout}`;
  const bidCall = {
    type: 'cat21_place_bid',
    payload: {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      catNumber: 7,
      bidSats: 30_000,
      sellerPaymentAddress: BIP84_SECOND_ADDRESS,
      feeRate: 2,
      mode: 'autonomous' as const,
    },
  };
  const mint = {
    type: 'cat21_mint',
    payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
  };
  function account() {
    return harness({ cat: { ...CAT, address: BIP84_SECOND_ADDRESS } });
  }

  it('holds the coins the wallet signed for before it leaves, and not the coin of the seller', async () => {
    const { wires, postBid, spentCoins } = await account();
    const heldThen: unknown[] = [];
    postBid.mockImplementation(async () => {
      heldThen.push([...(await spentCoins.touchedAmong([COIN, `${CAT_TXID}:0`])).held]);
    });
    expect(await runAutonomousCat21Call(bidCall, wires)).toMatchObject({ ok: true });
    expect(heldThen).toEqual([[[COIN, 'unclear']]]);
  });

  it('leaves other coins to pay with, and is remembered once the network has freed its own', async () => {
    const { wires, broadcast, spentCoins, clock } = await account();
    expect(await runAutonomousCat21Call(bidCall, wires)).toMatchObject({ ok: true });
    vi.mocked(wires.availableUtxos).mockResolvedValue([FUNDING, SECOND]);
    expect(await runAutonomousCat21Call(mint, wires)).toMatchObject({ ok: true });
    const paid = btc.Transaction.fromRaw(hex.decode(broadcast.mock.calls[0][0]));
    expect(hex.encode(paid.getInput(0).txid ?? new Uint8Array())).toBe(SECOND.txid);
    for (const wait of [RELEASE_MS, SECOND_LOOK_MS]) {
      clock.ms += wait;
      await spentCoins.touchedAmong([COIN]);
    }
    expect([...(await spentCoins.touchedAmong([COIN])).freed]).toEqual([COIN]);
    const question = { outpoints: [COIN], txid: 'ef'.repeat(32), networkId: 'mainnet' };
    expect(await spentCoins.standingOf(question)).toEqual({ standing: 'freed', unchecked: [] });
  });

  it('is not posted when another transaction takes its coin after the choice', async () => {
    const { wires, postBid, spentCoins } = await account();
    const { signerFor } = wires;
    wires.signerFor = (...args) => {
      const signer = signerFor(...args);
      return {
        ...signer,
        signBidInputs: async (...asked) => {
          await spentCoins.hold({
            id: 'window',
            txid: 'cd'.repeat(32),
            accountId: ACCOUNT_ID,
            outpoints: [COIN],
            ...onBuiltIn(WalletDefaultNetworkConfigurationIds.mainnet),
          });
          return signer.signBidInputs(...asked);
        },
      };
    };
    expect(await runAutonomousCat21Call(bidCall, wires)).toMatchObject({
      ok: false,
      value: { reason: 'broadcast-failed', detail: expect.stringContaining('coin-maybe-spent: ') },
    });
    expect(postBid).not.toHaveBeenCalled();
  });

  it('is not posted when its coins cannot be noted', async () => {
    const { wires, postBid, unlock } = await account();
    const { signerFor } = wires;
    wires.signerFor = (...args) => {
      const signer = signerFor(...args);
      return {
        ...signer,
        signBidInputs: async (...asked) => {
          const signed = await signer.signBidInputs(...asked);
          unlock.id = 'the next unlock';
          return signed;
        },
      };
    };
    const result = await runAutonomousCat21Call(bidCall, wires);
    expect(result).toMatchObject({
      ok: false,
      value: { reason: 'broadcast-failed', detail: expect.stringContaining('locked: ') },
    });
    expect(postBid).not.toHaveBeenCalled();
  });
});

describe('a bid whose post failed', () => {
  const SECOND = { txid: 'ac'.repeat(32), vout: 0, value: 200_000 };
  function bidOf(
    bidSats: number,
    over: { feeRate?: number; sellerPaymentAddress?: string; expectedCatIds?: string[] } = {}
  ) {
    return {
      type: 'cat21_place_bid',
      payload: {
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        catNumber: 7,
        bidSats,
        sellerPaymentAddress: BIP84_SECOND_ADDRESS,
        feeRate: 2,
        mode: 'autonomous' as const,
        ...over,
      },
    };
  }
  /** The buyer's account over `coins`. */
  async function buyer(policy: AgentPolicy = POLICY, coins = [FUNDING, SECOND]) {
    const all = await harness({ cat: { ...CAT, address: BIP84_SECOND_ADDRESS }, policy });
    vi.mocked(all.wires.availableUtxos).mockResolvedValue(coins);
    return all;
  }
  /** The account after a bid of 30,000 sats that was noted and not taken. */
  async function failedOnce(policy?: AgentPolicy, coins?: (typeof FUNDING)[]) {
    const all = await buyer(policy, coins);
    all.postBid.mockRejectedValueOnce(new Error('network-error'));
    expect(await runAutonomousCat21Call(bidOf(30_000), all.wires)).toMatchObject({
      ok: false,
      value: { detail: expect.stringContaining('bid-post-failed: network-error') },
    });
    return { ...all, booked: await all.ledger.spentToday(ACCOUNT_ID) };
  }
  /** Every signed bid that was posted. */
  function posted({ mock }: Awaited<ReturnType<typeof harness>>['postBid']) {
    return mock.calls.map(([bid]) => bid.psbtBase64);
  }
  function inputOf(psbtBase64: string, at: number): string {
    const { txid, index } = btc.Transaction.fromPSBT(Buffer.from(psbtBase64, 'base64')).getInput(
      at
    );
    return `${hex.encode(txid ?? new Uint8Array())}:${index}`;
  }

  function outpointOf({ txid, vout }: typeof FUNDING): string {
    return `${txid}:${vout}`;
  }

  function fundingOf(psbtBase64: string): string {
    return inputOf(psbtBase64, 1);
  }

  it('is posted again as it was signed, however often: no other coin, booked once', async () => {
    const { wires, postBid, ledger, booked } = await failedOnce();
    postBid.mockRejectedValueOnce(new Error('network-error'));
    expect(await runAutonomousCat21Call(bidOf(30_000), wires)).toMatchObject({ ok: false });
    expect(await runAutonomousCat21Call(bidOf(30_000), wires)).toMatchObject({
      ok: true,
      value: { kind: 'bid', bidSats: 30_000 },
    });
    const all = posted(postBid);
    expect(all).toEqual([all[0], all[0], all[0]]);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(booked);
  });

  it.each<[string, (all: Awaited<ReturnType<typeof buyer>>) => void]>([
    [
      'the sign-in or the clock of the orderbook',
      ({ wires }) => {
        const { bidPoster } = wires;
        vi.spyOn(wires, 'bidPoster')
          .mockReturnValueOnce(() => Promise.reject(new Error('locked')))
          .mockImplementation(bidPoster);
      },
    ],
    [
      'the notes, which cannot be read,',
      ({ wires }) =>
        void vi
          .spyOn(wires, 'noteTransaction')
          .mockRejectedValueOnce(new SendRefusedError('spent-coins-unreadable')),
    ],
  ])('is signed and booked once when %s ended the first try', async (_label, prepare) => {
    const all = await buyer();
    prepare(all);
    const signed = vi.spyOn(all.wires, 'signerFor');
    expect(await runAutonomousCat21Call(bidOf(30_000), all.wires)).toMatchObject({ ok: false });
    expect(all.postBid).not.toHaveBeenCalled();
    const booked = await all.ledger.spentToday(ACCOUNT_ID);
    expect(booked).toBeGreaterThan(30_000);
    const [kept] = all.wires.keptBids.forCall().values();
    expect(await runAutonomousCat21Call(bidOf(30_000), all.wires)).toMatchObject({ ok: true });
    expect(posted(all.postBid)).toEqual([kept.bid.psbtBase64]);
    expect(await all.ledger.spentToday(ACCOUNT_ID)).toBe(booked);
    expect(signed).toHaveBeenCalledTimes(2);
  });

  it('is kept for its account, network, unlock and the coin of its cat', async () => {
    const { wires, unlock } = await failedOnce();
    expect([...wires.keptBids.forCall().keys()]).toEqual([
      bidRequestOf(
        {
          unlockId: unlock.id,
          accountId: ACCOUNT_ID,
          networkId: 'mainnet',
          catCoin: `${CAT_TXID}:0`,
        },
        bidOf(30_000).payload
      ),
    ]);
  });

  it('is signed and booked again once it is forgotten, and only one of the two can go through', async () => {
    const { wires, postBid, ledger, booked } = await failedOnce();
    wires.keptBids.forgetAll();
    expect(await runAutonomousCat21Call(bidOf(30_000), wires)).toMatchObject({ ok: true });
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(2 * booked);
    const [first, second] = posted(postBid);
    expect([fundingOf(first), fundingOf(second)]).toEqual([
      `${FUNDING.txid}:${FUNDING.vout}`,
      `${SECOND.txid}:${SECOND.vout}`,
    ]);
    // Both spend the coin of the cat.
    expect([inputOf(first, 0), inputOf(second, 0)]).toEqual([`${CAT_TXID}:0`, `${CAT_TXID}:0`]);
  });

  it('is signed anew when a cat on the coin has another number, and only one of the two can go through', async () => {
    const all = await buyer();
    const { wires, postBid } = all;
    const secondCat = parseCatId('cc'.repeat(32));
    let number = 8;
    const ports = wires.contentPorts;
    wires.contentPorts = (...args) => ({
      ...ports(...args),
      catUtxoContent: {
        inspectCatUtxo(outpoint: string) {
          const content = onlyTheCat(outpoint);
          const cat = { kind: 'cat' as const, catId: secondCat, number, sat: 5_000 };
          const assets = [...content.assets, { ...cat, satpoint: `${outpoint}:0` }];
          return Promise.resolve({ ...content, assets });
        },
      },
    });
    const bid = bidOf(30_000, { expectedCatIds: [CAT_ID, secondCat] });
    postBid.mockRejectedValueOnce(new Error('network-error'));
    expect(await runAutonomousCat21Call(bid, wires)).toMatchObject({ ok: false });
    number = 9;
    expect(await runAutonomousCat21Call(bid, wires)).toMatchObject({ ok: true });
    expect(postBid.mock.calls.map(([{ cats }]) => cats)).toEqual([
      [7, 8],
      [7, 9],
    ]);
    const both = posted(postBid);
    expect(new Set(both).size).toBe(2);
    for (const psbt of both) {
      expect(inputOf(psbt, 0)).toBe(`${CAT_TXID}:0`);
      // The buyer signs the whole transaction, the coin of the cat with it.
      const [signature] =
        btc.Transaction.fromPSBT(Buffer.from(psbt, 'base64')).getInput(1).finalScriptWitness ?? [];
      expect(signature.at(-1)).toBe(btc.SigHash.ALL);
    }
  });

  it('holds the only coin: a higher bid says why and when to try again', async () => {
    const { wires, postBid, ledger, booked } = await failedOnce(POLICY, [FUNDING]);
    expect(await runAutonomousCat21Call(bidOf(31_000), wires)).toMatchObject({
      ok: false,
      value: {
        detail:
          'funding-pick-failed: coin-maybe-spent: Some of your coins may already be used by an earlier transaction. Try again in about 10 minutes.',
      },
    });
    expect(postBid).toHaveBeenCalledTimes(1);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(booked);
  });

  it('is posted again although no more than the bid was left of the day', async () => {
    const { wires, postBid, booked } = await failedOnce({ ...POLICY, dailyCapSats: 40_000 });
    expect(booked + 30_000).toBeGreaterThan(40_000);
    expect(await runAutonomousCat21Call(bidOf(30_000), wires)).toMatchObject({ ok: true });
    expect(postBid).toHaveBeenCalledTimes(2);
  });

  it('stays here under a limit per action that is lower meanwhile', async () => {
    const { wires, postBid, storePolicy } = await failedOnce();
    storePolicy({ ...POLICY, maxSpendPerActionSats: 20_000 });
    expect(await runAutonomousCat21Call(bidOf(30_000), wires)).toMatchObject({
      ok: false,
      value: { reason: 'policy-denied' },
    });
    expect(postBid).toHaveBeenCalledTimes(1);
  });

  it.each<
    [string, (all: Awaited<ReturnType<typeof failedOnce>>) => void, ReturnType<typeof bidOf>]
  >([
    ['another price', () => undefined, bidOf(31_000)],
    ['another fee rate', () => undefined, bidOf(30_000, { feeRate: 3 })],
    [
      'another seller',
      () => undefined,
      bidOf(30_000, { sellerPaymentAddress: BIP84_FIRST_ADDRESS }),
    ],
    ['another unlock', ({ unlock }) => void (unlock.id = 'the next unlock'), bidOf(30_000)],
    [
      'a cat that moved',
      ({ wires }) =>
        void vi.mocked(wires.fetchCat).mockResolvedValue({
          ...CAT,
          address: BIP84_SECOND_ADDRESS,
          satpoint: `${'ee'.repeat(32)}:0:0`,
        }),
      bidOf(30_000),
    ],
  ])('is another one with %s, and pays with another coin', async (_label, change, bid) => {
    const all = await failedOnce();
    change(all);
    expect(await runAutonomousCat21Call(bid, all.wires)).toMatchObject({ ok: true });
    expect(posted(all.postBid).map(fundingOf)).toEqual([
      `${FUNDING.txid}:${FUNDING.vout}`,
      `${SECOND.txid}:${SECOND.vout}`,
    ]);
  });

  it('is not kept once it was posted', async () => {
    const { wires, postBid } = await failedOnce();
    for (const bid of [bidOf(30_000), bidOf(30_000)])
      expect(await runAutonomousCat21Call(bid, wires)).toMatchObject({ ok: true });
    const [first, second, third] = posted(postBid);
    expect(second).toBe(first);
    expect(fundingOf(third)).toBe(`${SECOND.txid}:${SECOND.vout}`);
  });

  it('is not posted, and not kept, once its coin is spent', async () => {
    const { wires, postBid } = await failedOnce();
    vi.spyOn(wires, 'noteTransaction').mockRejectedValueOnce(
      new SendRefusedError('coin-already-spent')
    );
    expect(await runAutonomousCat21Call(bidOf(30_000), wires)).toMatchObject({
      ok: false,
      value: { detail: expect.stringContaining('coin-already-spent: ') },
    });
    expect(postBid).toHaveBeenCalledTimes(1);
    expect(await runAutonomousCat21Call(bidOf(30_000), wires)).toMatchObject({ ok: true });
    expect(posted(postBid).map(fundingOf)[1]).toBe(`${SECOND.txid}:${SECOND.vout}`);
  });

  /** The account whose orderbook answers every bid with these codes, one after the other. */
  async function refusedWith(...codes: string[]) {
    const all = await buyer();
    all.wires.bidPoster =
      ({ beforePosting, tries }) =>
      async bid => {
        const attempt = createBidAttempt(tries);
        await attempt.prepare(() => beforePosting(bid));
        await attempt.send(async () => {
          await all.postBid(bid);
          const code = codes.shift();
          return code === undefined ? { ok: true } : { ok: false, error: { code } };
        });
      };
    async function bid() {
      const { ok, value } = await runAutonomousCat21Call(bidOf(30_000), all.wires);
      if (ok) return 'posted';
      return 'detail' in value ? value.detail : null;
    }
    return { ...all, bid };
  }

  it('repeated ten times after a clear refusal books once and holds no further coin', async () => {
    const times = 10;
    const { bid, postBid, ledger, wires } = await refusedWith(
      ...Array.from({ length: times }, () => 'bid-below-orderbook-floor')
    );
    expect(await bid()).toContain('The orderbook did not take the bid, so it is not posted.');
    const booked = await ledger.spentToday(ACCOUNT_ID);
    for (let time = 1; time < times; time += 1) await bid();
    const all = posted(postBid);
    expect(all).toEqual(Array.from({ length: times }, () => all[0]));
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(booked);
    const { held } = await wires.touchedAmong([FUNDING, SECOND].map(outpointOf));
    expect([...held.keys()]).toEqual([outpointOf(FUNDING)]);
  });

  it('refused for its network fee: the same request is refused again, a higher rate is a new bid', async () => {
    const code = 'psbt-fee-below-minimum';
    const { bid, postBid, ledger, wires } = await refusedWith(code, code);
    const refusal =
      'bid-post-failed: psbt-fee-below-minimum. The orderbook did not take the bid, so it is not posted. Its network fee is lower than nodes accept. The same request is refused again; one with a higher fee rate makes a new bid.';
    expect(await bid()).toBe(refusal);
    const booked = await ledger.spentToday(ACCOUNT_ID);
    expect(await bid()).toBe(refusal);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(booked);
    expect(await runAutonomousCat21Call(bidOf(30_000, { feeRate: 3 }), wires)).toMatchObject({
      ok: true,
      value: { kind: 'bid', bidSats: 30_000 },
    });
    const [first, second, third] = posted(postBid);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBeGreaterThan(2 * booked);
  });

  it('remembers a try that ended open when a later one is refused', async () => {
    const { bid } = await refusedWith('network-error', 'cats-bundle-drift', 'cats-bundle-drift');
    expect(await bid()).toContain('may or may not be posted');
    expect(await bid()).toContain('this time; an earlier try may be posted.');
    expect(await bid()).toContain('this time; an earlier try may be posted.');
    expect(await bid()).toBe('posted');
  });

  it('remembers a try that ended open when the stored state cannot be read later', async () => {
    const { bid, wires, root, postBid } = await refusedWith('network-error');
    expect(await bid()).toContain('may or may not be posted');
    const { noteTransaction } = wires;
    const before = structuredClone(root);
    wires.noteTransaction = (...asked) => {
      Object.assign(root, { active: 'corrupt' });
      return noteTransaction(...asked);
    };
    const told = await bid();
    expect(told).toContain('An earlier try of this bid may be posted.');
    expect(told).not.toMatch(/nothing was (?:sent|signed)|ask the person/u);
    expect(postBid).toHaveBeenCalledTimes(1);
    Object.assign(root, before);
    wires.noteTransaction = noteTransaction;
    expect(await bid()).toBe('posted');
  });

  it('is counted as a try while its answer is out', async () => {
    const { bid, postBid } = await refusedWith('cats-bundle-drift');
    const asked = Promise.withResolvers<() => void>();
    postBid.mockImplementationOnce(() => new Promise(resolve => asked.resolve(resolve)));
    const first = bid();
    const answer = await asked.promise;
    expect(postBid).toHaveBeenCalledTimes(1);
    expect(await bid()).toContain('this time; an earlier try may be posted.');
    answer();
    expect(await first).toBe('posted');
    const [one, two] = posted(postBid);
    expect(two).toBe(one);
  });

  it('is gone with its tries after a restart of the worker, and its coin stays held', async () => {
    const { bid, postBid, wires } = await refusedWith('cats-bundle-drift');
    const asked = Promise.withResolvers<void>();
    postBid.mockImplementationOnce(() => {
      asked.resolve();
      return new Promise(() => undefined);
    });
    void bid();
    await asked.promise;
    expect(postBid).toHaveBeenCalledTimes(1);
    wires.keptBids = createKeptBids();
    // Another bid, on another coin, so the sentence is about that one.
    expect(await bid()).toContain('so it is not posted.');
    expect(posted(postBid).map(fundingOf)).toEqual([outpointOf(FUNDING), outpointOf(SECOND)]);
  });

  it('is signed anew when a coin that pays for it is not known, and that coin stays held', async () => {
    const { bid, postBid, ledger, wires, clock } = await refusedWith(
      'psbt-buyer-input-unspendable'
    );
    expect(await bid()).toContain('The same request bids with another coin.');
    const booked = await ledger.spentToday(ACCOUNT_ID);
    expect(await bid()).toBe('posted');
    expect(posted(postBid).map(fundingOf)).toEqual([outpointOf(FUNDING), outpointOf(SECOND)]);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(2 * booked);
    clock.ms += 9 * 60_000;
    expect(await runAutonomousCat21Call(bidOf(31_000), wires)).toMatchObject({
      ok: false,
      value: { detail: expect.stringContaining('Some of your coins may already be used') },
    });
    expect(postBid).toHaveBeenCalledTimes(2);
  });

  it('is kept while only its notes cannot be read', async () => {
    const { wires, postBid, storage } = await failedOnce();
    const { noteTransaction } = wires;
    wires.noteTransaction = async (...asked) => {
      storage.fails = true;
      await noteTransaction(...asked).finally(() => (storage.fails = false));
    };
    expect(await runAutonomousCat21Call(bidOf(30_000), wires)).toMatchObject({ ok: false });
    wires.noteTransaction = noteTransaction;
    expect(await runAutonomousCat21Call(bidOf(30_000), wires)).toMatchObject({ ok: true });
    const [first, second] = posted(postBid);
    expect(second).toBe(first);
  });
});

describe('a bid whose booking with the cat coin and fee is over the per-action cap', () => {
  it('is refused over-limit before anything is signed or posted, nothing booked', async () => {
    // The caps check sees the bid alone (30 000 <= cap); the signer books the
    // bid, the seller's 546-sat cat coin and a positive fee, which is over a
    // cap of exactly bid + cat coin.
    const sellerCat: Cat21OrdCat = { ...CAT, address: BIP84_SECOND_ADDRESS };
    const { wires, ledger, postBid } = await harness({
      cat: sellerCat,
      policy: { ...POLICY, maxSpendPerActionSats: 30_000 + 546 },
    });
    const result = await runAutonomousCat21Call(
      {
        type: 'cat21_place_bid',
        payload: {
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          catNumber: 7,
          bidSats: 30_000,
          sellerPaymentAddress: BIP84_SECOND_ADDRESS,
          feeRate: 2,
          mode: 'autonomous',
        },
      },
      wires
    );
    expect(result).toEqual({
      ok: false,
      value: { reason: 'broadcast-failed', detail: 'sign-failed: over-limit' },
    });
    expect(postBid).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });
});

describe('the policy between the signed bid and its post', () => {
  it.each([
    ['agent mode switched off', { ...POLICY, enabled: false }],
    ['a lower daily cap', { ...POLICY, dailyCapSats: 100_000 }],
  ])('%s: posts nothing, the booking stays', async (_label, stored) => {
    const sellerCat: Cat21OrdCat = { ...CAT, address: BIP84_SECOND_ADDRESS };
    const { wires, ledger, postBid, storePolicy } = await harness({ cat: sellerCat });
    const makeSigner = wires.signerFor;
    wires.signerFor = (expected, readPolicy, checkedPolicy) => {
      const signer = makeSigner(expected, readPolicy, checkedPolicy);
      return {
        ...signer,
        signBidInputs: async (...asked) => {
          const signed = await signer.signBidInputs(...asked);
          storePolicy(stored);
          return signed;
        },
      };
    };
    const result = await runAutonomousCat21Call(
      {
        type: 'cat21_place_bid',
        payload: {
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          catNumber: 7,
          bidSats: 30_000,
          sellerPaymentAddress: BIP84_SECOND_ADDRESS,
          feeRate: 2,
          mode: 'autonomous',
        },
      },
      wires
    );
    expect(result).toEqual({
      ok: false,
      value: { reason: 'broadcast-failed', detail: `bid-post-failed: ${LIMITS_CHANGED}` },
    });
    expect(postBid).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBeGreaterThan(30_000);
  });
});

describe('agent mode switched off while a call runs', () => {
  it('stops the call at the signer: nothing booked, nothing broadcast', async () => {
    const { wires, ledger, broadcast, switchAgentModeOff } = await harness();
    // The coin read happens after the account read and before the signer.
    vi.mocked(wires.availableUtxos).mockImplementationOnce(() => {
      switchAgentModeOff();
      return Promise.resolve([FUNDING]);
    });
    const result = await runAutonomousCat21Call(
      {
        type: 'cat21_mint',
        payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' },
      },
      wires
    );
    expect(result).toEqual({
      ok: false,
      value: { reason: 'broadcast-failed', detail: 'sign-failed: no-policy' },
    });
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });
});

describe('the account and the network an agent call started with', () => {
  const NOT_SIGNED =
    'sign-failed: account-changed. The account or the network of the wallet changed, so nothing was signed.';
  const mint = {
    type: 'cat21_mint',
    payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
  };
  /** A mint whose stored root is `change` of the first one by the time the coins are read. */
  async function mintWhile(change: (root: Record<string, unknown>) => unknown) {
    const root = await storedRoot();
    const call = await harness({ root });
    vi.mocked(call.wires.availableUtxos).mockImplementationOnce(() => {
      vi.mocked(call.wires.readRoot).mockImplementation(() => Promise.resolve(change(root)));
      return Promise.resolve([FUNDING]);
    });
    return { ...call, result: await runAutonomousCat21Call(mint, call.wires) };
  }

  it.each([
    [
      'another account',
      (root: Record<string, unknown>) => ({
        ...root,
        active: { account: { fingerprint: FINGERPRINT, accountIndex: 1 } },
      }),
    ],
    [
      'another network',
      (root: Record<string, unknown>) => ({
        ...root,
        networks: { currentNetworkId: 'testnet4', ids: [], entities: {} },
      }),
    ],
  ])('%s chosen meanwhile: nothing signed, booked or sent', async (_, change) => {
    const { result, broadcast, ledger } = await mintWhile(change);
    expect(result).toEqual({
      ok: false,
      value: { reason: 'broadcast-failed', detail: NOT_SIGNED },
    });
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('a stored state that became unreadable meanwhile is not told as another account', async () => {
    const { result, broadcast, ledger } = await mintWhile(root => ({ ...root, active: 'corrupt' }));
    expect(result).toEqual({
      ok: false,
      value: {
        reason: 'broadcast-failed',
        detail:
          'sign-failed: storage-failed: The wallet could not read its own state, so nothing was signed. Try again.',
      },
    });
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it.each([
    ['account', { accountIndex: 1 }],
    ['network', { networkId: 'testnet4' }],
  ])(
    'another %s chosen between the booking and the signature: not signed, and it stays booked',
    async (_, change) => {
      const { wires, ledger, broadcast } = await harness();
      const book = ledger.bookIfAllowed;
      vi.spyOn(ledger, 'bookIfAllowed').mockImplementation(async (...args) => {
        const total = await book(...args);
        vi.mocked(wires.readRoot).mockResolvedValue(await storedRoot(change));
        return total;
      });
      expect(await runAutonomousCat21Call(mint, wires)).toEqual({
        ok: false,
        value: { reason: 'broadcast-failed', detail: NOT_SIGNED },
      });
      expect(broadcast).not.toHaveBeenCalled();
      expect(await ledger.spentToday(ACCOUNT_ID)).toBeGreaterThan(0);
    }
  );

  it('neither changed, other parts of the stored state did: signed, booked and sent', async () => {
    const { result, broadcast, ledger } = await mintWhile(root => ({
      ...structuredClone(root),
      settings: { userSelectedTheme: 'dark' },
    }));
    expect(result).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(
      spendOf(broadcast.mock.calls[0][0], FUNDING.value)
    );
  });
});

describe('limits that were stored and could not be read back', () => {
  const mint = {
    type: 'cat21_mint',
    payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
  };
  const LOW = { ...POLICY, maxSpendPerActionSats: 500 };
  const OFF = { ...POLICY, enabled: false };
  const UNREADABLE = { ok: false, value: { reason: 'agent-disabled' } };

  /** Storage that gives no answer to a read from the first write of `key` on. */
  function silentAfter(key: string, before: AgentPolicy) {
    const store = new Map<string, unknown>([
      [AGENT_LIMITS_KEY, { accounts: { [ACCOUNT_ID]: before }, toCheck: [], of: 'first' }],
      [AGENT_LIMITS_MOVED_KEY, 'first'],
    ]);
    const held = new Map<string, unknown>();
    let isSilent = false;
    function read(keys: string | string[]) {
      if (isSilent) return Promise.reject(new Error('no answer'));
      const found = [keys].flat().filter(name => store.has(name));
      return Promise.resolve(
        Object.fromEntries(found.map(name => [name, structuredClone(store.get(name))]))
      );
    }
    function worker() {
      return createAgentLimits({
        local: {
          get: read,
          set(items) {
            for (const [name, value] of Object.entries(items)) store.set(name, value);
            if (key in items) isSilent = true;
            return Promise.resolve();
          },
        },
        session: {
          get: () => Promise.resolve(Object.fromEntries(held)),
          set(items) {
            for (const [name, value] of Object.entries(items)) held.set(name, value);
            return Promise.resolve();
          },
        },
        oneAtATime: createOneAtATime(),
        accountsWithSpend: () => Promise.resolve([]),
      });
    }
    return {
      worker,
      answerAgain() {
        isSilent = false;
        key = '';
      },
    };
  }

  const beside = agentModeOffKey(ACCOUNT_ID);
  it.each([
    { name: 'raised', key: AGENT_LIMITS_KEY, before: LOW, after: POLICY, then: { ok: true } },
    {
      name: 'lowered',
      key: AGENT_LIMITS_KEY,
      before: POLICY,
      after: LOW,
      then: { ok: false, value: { reason: 'policy-denied' } },
    },
    { name: 'turned on', key: AGENT_LIMITS_KEY, before: OFF, after: POLICY, then: { ok: true } },
    {
      name: 'turned off',
      key: beside,
      before: POLICY,
      after: OFF,
      then: { ok: false, value: { reason: 'agent-disabled', detail: 'agent mode is off' } },
    },
  ])(
    '$name: an agent gets no signature until they are read, in a new service worker too',
    async ({ key, before, after, then }) => {
      const storage = silentAfter(key, before);
      const here = storage.worker();
      const next = storage.worker();
      const answer = await here.save(ACCOUNT_ID, after, before);
      expect(answer.outcome).toBe(after.enabled ? 'limits-not-checked' : 'agent-mode-off-for-now');

      for (const limits of [here, next]) {
        const { wires, broadcast, ledger } = await harness();
        wires.readLimits = id => limits.readFor(id);
        const refused = await runAutonomousCat21Call(mint, wires);
        expect(refused).toMatchObject(UNREADABLE);
        expect(JSON.stringify(refused)).toContain('policy-unreadable');
        expect(broadcast).not.toHaveBeenCalled();
        expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
      }

      storage.answerAgain();
      for (const limits of [here, next]) {
        const { wires, broadcast } = await harness();
        wires.readLimits = id => limits.readFor(id);
        expect(await runAutonomousCat21Call(mint, wires)).toMatchObject(then);
        expect(broadcast).toHaveBeenCalledTimes(then.ok ? 1 : 0);
      }
    }
  );

  it('turned off and not stored: held for every call, in a new service worker too', async () => {
    const session = new Map<string, unknown>();
    let isAnswering = true;
    function worker() {
      return createAgentLimits({
        local: {
          get: () =>
            Promise.resolve({
              [AGENT_LIMITS_KEY]: { accounts: { [ACCOUNT_ID]: POLICY }, toCheck: [], of: 'first' },
              [AGENT_LIMITS_MOVED_KEY]: 'first',
            }),
          set: () => Promise.reject(new Error('full')),
        },
        session: {
          get: () =>
            isAnswering
              ? Promise.resolve(Object.fromEntries(session))
              : Promise.reject(new Error('no answer')),
          set(items) {
            for (const [name, value] of Object.entries(items)) session.set(name, value);
            return Promise.resolve();
          },
        },
        oneAtATime: createOneAtATime(),
        accountsWithSpend: () => Promise.resolve([]),
      });
    }
    const here = worker();
    expect(await here.turnOff(ACCOUNT_ID)).toEqual({ outcome: 'agent-mode-off-for-now' });
    for (const limits of [here, worker()]) {
      const { wires, broadcast } = await harness();
      wires.readLimits = id => limits.readFor(id);
      expect(await runAutonomousCat21Call(mint, wires)).toEqual({
        ok: false,
        value: { reason: 'agent-disabled', detail: 'agent mode is off' },
      });
      // What is held cannot be read: no signature either.
      isAnswering = false;
      expect(await runAutonomousCat21Call(mint, wires)).toMatchObject(UNREADABLE);
      isAnswering = true;
      expect(broadcast).not.toHaveBeenCalled();
    }
  });

  it('read for the call and not for its booking: nothing signed, booked or sent', async () => {
    const { wires, broadcast, ledger } = await harness();
    const read = vi.fn(() => Promise.resolve(POLICY));
    read.mockResolvedValueOnce(POLICY);
    read.mockRejectedValue(new Error('no answer'));
    wires.readLimits = read;
    expect(await runAutonomousCat21Call(mint, wires)).toMatchObject({ ok: false });
    expect(read.mock.calls.length).toBeGreaterThan(1);
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });
});

describe("the caps see the day's booked spend from the ledger", () => {
  it('a mint that would cross the daily cap is refused by the policy, before the signer', async () => {
    const { wires, ledger, broadcast } = await harness();
    await ledger.book(ACCOUNT_ID, POLICY.dailyCapSats - 100);
    const result = await runAutonomousCat21Call(
      {
        type: 'cat21_mint',
        payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' },
      },
      wires
    );
    expect(result).toMatchObject({ ok: false, value: { reason: 'policy-denied' } });
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe('an autonomous call refused before anything is decrypted', () => {
  const MINT: Cat21Intent = { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' };

  it.each([
    ['the wallet is locked', { unlocked: false }, MINT, 'agent-disabled', 'wallet-locked'],
    [
      'the account has no policy',
      { policy: undefined },
      MINT,
      'agent-disabled',
      'agent mode is off',
    ],
    [
      'agent mode is off in the policy',
      { policy: { ...POLICY, enabled: false } },
      MINT,
      'agent-disabled',
      'agent mode is off',
    ],
    [
      'the stored policy is damaged',
      { policy: { ...POLICY, dailyCapSats: '500000' } },
      MINT,
      'agent-disabled',
      'policy-unreadable. Your spending limits could not be read, so nothing was signed. Open the limit settings and save them again.',
    ],
    ...[
      ['the policy has no list of actions', undefined],
      ['the list of actions is empty', []],
      ['the list names no known action', ['cat21_steal']],
    ].map(([label, allowedOperations]): [string, object, Cat21Intent, string, string] => [
      String(label),
      { policy: { ...POLICY, allowedOperations } },
      MINT,
      'agent-disabled',
      'agent mode is off',
    ]),
    [
      'the call is manual',
      {},
      { ...MINT, mode: 'manual' as const },
      'intent-shape-invalid',
      'not-autonomous: the background runs autonomous calls',
    ],
  ])('%s', async (_label, opts, payload, reason, detail) => {
    const { wires, broadcast } = await harness(opts);
    const result = await runAutonomousCat21Call({ type: 'cat21_mint', payload }, wires);
    expect(result).toEqual({ ok: false, value: { reason, detail } });
    expect(decryptMnemonic).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('a stored state that is not read is not "no account"', async () => {
    const reads: [string, () => Promise<any>][] = [
      ['a read that fails', () => Promise.reject(new Error('IO error'))],
      ...(await unreadableRoots()).map(([name, root]): [string, () => Promise<any>] => [
        name,
        () => Promise.resolve(root),
      ]),
    ];
    for (const [name, readRoot] of reads) {
      const { wires, broadcast, ledger } = await harness();
      const call = { type: 'cat21_mint', payload: MINT };
      expect(await runAutonomousCat21Call(call, { ...wires, readRoot }), name).toEqual({
        ok: false,
        value: {
          reason: 'agent-disabled',
          detail:
            'storage-failed: The wallet could not read its own state, so nothing was signed. Try again.',
        },
      });
      expect(broadcast).not.toHaveBeenCalled();
      expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
    }
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });

  it('a locked wallet reads no stored state at all', async () => {
    const { wires } = await harness({ unlocked: false });
    await runAutonomousCat21Call({ type: 'cat21_mint', payload: MINT }, wires);
    expect(wires.readRoot).not.toHaveBeenCalled();
  });

  it('a payload of another action than its type declares', async () => {
    const { wires } = await harness();
    const result = await runAutonomousCat21Call(
      {
        type: 'cat21_mint',
        payload: { catId: CAT_ID, recipient: BIP84_SECOND_ADDRESS, feeRate: 2, mode: 'autonomous' },
      },
      wires
    );
    expect(result).toEqual({
      ok: false,
      value: {
        reason: 'intent-shape-invalid',
        detail: 'declared-action-mismatch: the payload is not a mint intent',
      },
    });
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });

  it('a type that is no action', async () => {
    const { wires } = await harness();
    const result = await runAutonomousCat21Call({ type: 'constructor', payload: MINT }, wires);
    expect(result).toMatchObject({ ok: false, value: { reason: 'intent-shape-invalid' } });
    expect(decryptMnemonic).not.toHaveBeenCalled();
  });
});

describe('an action that is not ticked is refused in the background', () => {
  const calls: { type: AgentActionKind; payload: Cat21Intent }[] = [
    {
      type: 'cat21_mint',
      payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' },
    },
    {
      type: 'cat21_transfer',
      payload: { catId: CAT_ID, recipient: BIP84_SECOND_ADDRESS, feeRate: 2, mode: 'autonomous' },
    },
    {
      type: 'cat21_create_ask',
      payload: {
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        priceSats: 50_000,
        paymentAddress: BIP84_FIRST_ADDRESS,
        mode: 'autonomous',
      },
    },
    {
      type: 'cat21_accept_bid',
      payload: {
        bidPsbt: '70736274ff',
        expectedPriceSats: 50_000,
        expectedCatId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        expectedSellerUtxo: { txid: CAT_TXID, vout: 0 },
        mode: 'autonomous',
      },
    },
    {
      type: 'cat21_place_bid',
      payload: {
        catId: CAT_ID,
        catNumber: 7,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        bidSats: 20_000,
        sellerPaymentAddress: BIP84_SECOND_ADDRESS,
        feeRate: 2,
        mode: 'autonomous',
      },
    },
  ];

  it('covers every action there is', () => {
    expect(calls.map(call => call.type)).toEqual([...AGENT_OPERATION_KINDS]);
  });

  it.each(calls)(
    '$type, with every other action ticked and an unknown name beside them',
    async call => {
      const allowedOperations = [
        ...AGENT_OPERATION_KINDS.filter(kind => kind !== call.type),
        'cat21_steal',
      ];
      const { wires, broadcast, postBid, publishAsk, ledger } = await harness({
        policy: { ...POLICY, allowedOperations },
      });
      const result = await runAutonomousCat21Call(call, wires);
      expect(result).toEqual({
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: expect.stringMatching(
            /^operation-kind-not-allowed.*\. This action is not allowed in your spending limits for this account\. You can allow it there\.$/u
          ),
        },
      });
      for (const sent of [broadcast, postBid, publishAsk]) expect(sent).not.toHaveBeenCalled();
      expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
    }
  );
});

describe('an ask over MCP is published by the wallet', () => {
  const askCall = {
    type: 'cat21_create_ask' as const,
    payload: {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      priceSats: 50_000,
      paymentAddress: BIP84_FIRST_ADDRESS,
      mode: 'autonomous' as const,
    },
  };

  it('publishes the ask under the account ordinals address, books nothing', async () => {
    const { wires, ledger, publishAsk } = await harness();
    const result = await runAutonomousCat21Call(askCall, wires);
    expect(result).toMatchObject({ ok: true, value: { kind: 'ask' } });
    expect(publishAsk).toHaveBeenCalledWith({
      network: 'mainnet',
      catId: CAT_ID,
      sellerUtxo: { txid: CAT_TXID, vout: 0 },
      priceSats: 50_000,
      paymentAddress: BIP84_FIRST_ADDRESS,
      ordinalsAddress: BIP86_FIRST_ADDRESS,
    });
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('reads the coins with the content scan of the account’s network', async () => {
    // A scan set for another network than the account's would read its
    // answers wrong (the SDK refuses them, or the palindrome setting differs).
    const { wires } = await harness();
    const ports = wires.contentPorts;
    const contentPorts = vi.fn(ports);
    wires.contentPorts = contentPorts;
    await runAutonomousCat21Call(askCall, wires);
    expect(contentPorts).toHaveBeenCalledWith({
      mode: 'mainnet',
      bitcoinUrl: BITCOIN_API_BASE_URL_MAINNET,
    });

    // On a test network the account's network goes through too, never a fixed one.
    const onTestnet = await harness({ root: await storedRoot({ networkId: 'testnet' }) });
    const testnetPorts = vi.fn(onTestnet.wires.contentPorts);
    onTestnet.wires.contentPorts = testnetPorts;
    await runAutonomousCat21Call(askCall, onTestnet.wires);
    expect(testnetPorts).toHaveBeenCalledWith({
      mode: 'testnet',
      bitcoinUrl: BITCOIN_API_BASE_URL_TESTNET3,
    });
  });

  it('signs the orderbook session with the wallet signer: only the fixed session message', async () => {
    const { wires, sessionSigners } = await harness();
    await runAutonomousCat21Call(askCall, wires);
    const [signSession] = sessionSigners;
    await expect(signSession('Send every cat to bc1qattacker')).rejects.toThrow(
      /session-message-refused/u
    );
  });

  it.each([
    ['agent mode switched off', { ...POLICY, enabled: false }],
    ['a higher floor price', { ...POLICY, floorPriceSatsPerCat: 60_000 }],
  ])('%s while the call runs: publishes nothing', async (_label, stored) => {
    const { wires, publishAsk, storePolicy } = await harness();
    wires.contentPorts = () => ({
      classifyOutpoint: () => Promise.resolve('clean' as const),
      catUtxoContent: {
        inspectCatUtxo: (outpoint: string) => {
          storePolicy(stored);
          return Promise.resolve(onlyTheCat(outpoint));
        },
      },
    });
    const result = await runAutonomousCat21Call(askCall, wires);
    expect(result).toEqual({
      ok: false,
      value: { reason: 'broadcast-failed', detail: `ask-publish-failed: ${LIMITS_CHANGED}` },
    });
    expect(publishAsk).not.toHaveBeenCalled();
  });
});

describe('an autonomous call with many coins while the content index is silent', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function harnessWithCoins(count: number) {
    const { wires, ledger, broadcast } = await harness();
    const coins = Array.from({ length: count }, (_, position) => ({
      ...FUNDING,
      txid: (position + 1).toString(16).padStart(64, '0'),
    }));
    const manyCoins: AgentCallWires = {
      ...wires,
      availableUtxos: () => Promise.resolve(coins),
      contentPorts: network => ({
        ...wires.contentPorts(network),
        classifyOutpoint: ordContentPorts(network, () => undefined).classifyOutpoint,
      }),
    };
    function mint() {
      return runAutonomousCat21Call(
        {
          type: 'cat21_mint',
          payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' },
        },
        manyCoins
      );
    }
    return { ledger, broadcast, coins, mint };
  }

  function nothingOnIt() {
    const output = { address: BIP84_FIRST_ADDRESS, indexed: true, runes: {}, cats: [] };
    const sat_ranges = [[5_000_000_100, 5_000_100_100]];
    return Promise.resolve(Response.json({ ...output, inscriptions: [], sat_ranges }));
  }

  it('pays with a good coin when five others hang in front', async () => {
    const { broadcast, coins, mint } = await harnessWithCoins(15);
    const hanging = coins.slice(0, 5).map(({ txid, vout }) => `${txid}:${vout}`);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const asked = new Set<string>();
    vi.stubGlobal('fetch', (url: string) => {
      const outpoint = url.slice(url.lastIndexOf('/') + 1);
      asked.add(outpoint);
      return hanging.includes(outpoint) ? new Promise(() => undefined) : nothingOnIt();
    });
    const call = mint();
    await vi.waitFor(() => expect(asked.size).toBe(5));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await call).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(asked.size).toBe(15);
    // The line is that of the whole file: its last timer ends on this clock.
    await vi.advanceTimersByTimeAsync(10_000);
  });

  it('ends after 70 seconds with nothing signed or booked, and the next call checks afresh', async () => {
    const { ledger, broadcast, mint } = await harnessWithCoins(35);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const asked = new Set<string>();
    vi.stubGlobal('fetch', (url: string) => {
      asked.add(url.slice(url.lastIndexOf('/') + 1));
      return new Promise(() => undefined);
    });
    const ended = vi.fn();
    const call = mint();
    void call.then(ended);
    await vi.waitFor(() => expect(asked.size).toBe(5));
    await vi.advanceTimersByTimeAsync(69_000);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await call).toMatchObject({ ok: false });
    expect(asked.size).toBe(10);
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);

    vi.useRealTimers();
    vi.stubGlobal('fetch', nothingOnIt);
    expect(await mint()).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
  });
});

describe('a coin another transaction of this wallet holds', () => {
  const SECOND = { txid: 'ac'.repeat(32), vout: 0, value: 200_000 };
  const mint = {
    type: 'cat21_mint',
    payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
  };
  const transfer = {
    type: 'cat21_transfer',
    payload: {
      catId: CAT_ID,
      recipient: BIP84_SECOND_ADDRESS,
      feeRate: 2,
      mode: 'autonomous' as const,
    },
  };

  function outpointOf({ txid, vout }: { txid: string; vout: number }) {
    return `${txid}:${vout}`;
  }
  function inputsOf(rawHex: string) {
    const tx = btc.Transaction.fromRaw(hex.decode(rawHex));
    return Array.from({ length: tx.inputsLength }, (_, i) => {
      const { txid, index } = tx.getInput(i);
      return `${hex.encode(txid ?? new Uint8Array())}:${index}`;
    });
  }

  /** The account with `coins`, those of `held` in another transaction. */
  async function account(coins: (typeof FUNDING)[], held: string[]) {
    const all = await harness();
    vi.mocked(all.wires.availableUtxos).mockResolvedValue(coins);
    const other = {
      id: 'other',
      txid: 'cc'.repeat(32),
      accountId: ACCOUNT_ID,
      outpoints: held,
      ...onBuiltIn(WalletDefaultNetworkConfigurationIds.mainnet),
    };
    if (held.length > 0) {
      await all.spentCoins.hold(other);
      await all.spentCoins.settle(other, 'sent');
    }
    return all;
  }

  it('is left out: two calls one after the other pay with two coins', async () => {
    const { wires, broadcast } = await account([FUNDING, SECOND], []);
    // The server still lists both coins for the second call.
    expect(await runAutonomousCat21Call(mint, wires)).toMatchObject({ ok: true });
    expect(await runAutonomousCat21Call(mint, wires)).toMatchObject({ ok: true });
    expect(broadcast.mock.calls.map(([rawHex]) => inputsOf(rawHex))).toEqual([
      [outpointOf(FUNDING)],
      [outpointOf(SECOND)],
    ]);
  });

  it('is named when no other coin can pay, and nothing is signed', async () => {
    const { wires, broadcast, ledger } = await account([FUNDING], [outpointOf(FUNDING)]);
    const result = await runAutonomousCat21Call(mint, wires);
    expect(result).toMatchObject({
      ok: false,
      value: {
        reason: 'intent-invariant-violated',
        detail: expect.stringMatching(
          /^funding-pick-failed: coin-already-spent: Some of your coins are used by /u
        ),
      },
    });
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('is not named when it would not pay either', async () => {
    const few = { ...FUNDING, value: 300 };
    const { wires, broadcast, ledger } = await account([few], [outpointOf(few)]);
    const result = await runAutonomousCat21Call(mint, wires);
    const detail = result.ok ? '' : result.value.detail;
    expect(detail).toMatch(/^funding-pick-failed: /u);
    expect(detail).not.toContain('coin-already-spent');
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('does not move with its cat, and nothing is signed', async () => {
    const { wires, broadcast, ledger } = await account([FUNDING], [`${CAT_TXID}:0`]);
    const result = await runAutonomousCat21Call(transfer, wires);
    expect(result).toMatchObject({
      ok: false,
      value: { detail: expect.stringContaining('cat-utxo-resolve-failed: coin-already-spent: ') },
    });
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it.each([
    ['a transfer', transfer],
    ['a bid to accept', bidToAccept().accept],
  ])(
    'is the cat of %s that was sent: asked for again, nothing more leaves',
    async (_name, call) => {
      const { wires, broadcast, ledger } = await account([FUNDING, SECOND], []);
      // The answer to the first call is lost, and the index still shows the cat where it was.
      expect(await runAutonomousCat21Call(call, wires)).toMatchObject({ ok: true });
      const booked = await ledger.spentToday(ACCOUNT_ID);
      expect(await runAutonomousCat21Call(call, wires)).toMatchObject({
        ok: false,
        value: { detail: expect.stringContaining('coin-already-spent: ') },
      });
      expect(broadcast).toHaveBeenCalledTimes(1);
      expect(await ledger.spentToday(ACCOUNT_ID)).toBe(booked);
    }
  );

  it('is found once more before the request leaves: nothing is sent', async () => {
    const { wires, broadcast, spentCoins } = await account([FUNDING], []);
    const { contentPorts } = wires;
    wires.contentPorts = network => ({
      ...contentPorts(network),
      // Another transaction takes the coin after this call chose it.
      classifyOutpoint: async outpoint => {
        await spentCoins.hold({
          id: 'window',
          txid: 'cd'.repeat(32),
          accountId: ACCOUNT_ID,
          outpoints: [outpoint],
          ...onBuiltIn(WalletDefaultNetworkConfigurationIds.mainnet),
        });
        return 'clean';
      },
    });
    const result = await runAutonomousCat21Call(mint, wires);
    expect(result).toMatchObject({
      ok: false,
      value: { reason: 'broadcast-failed', detail: expect.stringContaining('coin-maybe-spent: ') },
    });
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('may be the buyer’s: a bid over it is accepted once the network freed it', async () => {
    const { accept, paid } = bidToAccept();
    const { wires, broadcast, spentCoins, clock } = await account([], []);
    await spentCoins.hold({
      id: 'an earlier sale',
      txid: 'cc'.repeat(32),
      accountId: ACCOUNT_ID,
      outpoints: [outpointOf(paid)],
      ...onBuiltIn(WalletDefaultNetworkConfigurationIds.mainnet),
    });
    clock.ms += RELEASE_MS;
    expect(await runAutonomousCat21Call(accept, wires)).toMatchObject({
      ok: false,
      value: {
        detail: expect.stringMatching(/coin-free-soon: .* Try again in about 2 minutes\.$/u),
      },
    });
    clock.ms += SECOND_LOOK_MS;
    expect(await runAutonomousCat21Call(accept, wires)).toMatchObject({ ok: true });
    expect(broadcast.mock.calls.map(([rawHex]) => inputsOf(rawHex))).toEqual([
      [`${CAT_TXID}:0`, outpointOf(paid)],
    ]);
  });

  it('is left to the person once the network freed it', async () => {
    const held = [outpointOf(FUNDING)];
    const { wires, broadcast, spentCoins, clock } = await account([FUNDING, SECOND], held);
    clock.ms += RELEASE_MS;
    await spentCoins.touchedAmong(held);
    clock.ms += SECOND_LOOK_MS;
    // FUNDING is the smaller coin, which the choice by value takes first.
    expect(await runAutonomousCat21Call(mint, wires)).toMatchObject({ ok: true });
    vi.mocked(wires.availableUtxos).mockResolvedValue([FUNDING]);
    expect(await runAutonomousCat21Call(mint, wires)).toMatchObject({
      ok: false,
      value: { detail: expect.stringContaining('coin-signed-before: ') },
    });
    expect(broadcast.mock.calls.map(([rawHex]) => inputsOf(rawHex))).toEqual([
      [outpointOf(SECOND)],
    ]);
  });

  it('is not the cat of a call either once the network freed it', async () => {
    const held = [`${CAT_TXID}:0`];
    const { wires, broadcast, ledger, spentCoins, clock } = await account([FUNDING], held);
    clock.ms += RELEASE_MS;
    await spentCoins.touchedAmong(held);
    clock.ms += SECOND_LOOK_MS;
    expect(await runAutonomousCat21Call(transfer, wires)).toMatchObject({
      ok: false,
      value: { detail: expect.stringContaining('coin-signed-before: ') },
    });
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('may be any coin when the notes cannot be read: nothing is signed', async () => {
    const { wires, broadcast, ledger, storage } = await account([FUNDING], []);
    storage.fails = true;
    for (const call of [mint, transfer]) {
      const result = await runAutonomousCat21Call(call, wires);
      expect(result).toMatchObject({
        ok: false,
        value: { detail: expect.stringContaining('spent-coins-unreadable: ') },
      });
    }
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });
});

describe('while the storage takes no write', () => {
  const mint = {
    type: 'cat21_mint',
    payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
  };
  function byHand(rawTx: string): SendOrder {
    return {
      rawTx,
      accountId: ACCOUNT_ID,
      isAccountNamedByRequest: false,
      unlockId: UNLOCK_ID,
      walletId: 'this wallet',
      networkId: WalletDefaultNetworkConfigurationIds.mainnet,
      isNetworkNamedBySite: false,
      replacedTxid: null,
    };
  }
  /** Pays with the coin of the agent, with another output, so it is another transaction. */
  function withTheSameCoin() {
    const key = new Uint8Array(32).fill(9);
    const { script } = btc.p2wpkh(pubECDSA(key));
    const tx = new btc.Transaction();
    tx.addInput({
      txid: FUNDING.txid,
      index: FUNDING.vout,
      witnessUtxo: { script, amount: BigInt(FUNDING.value) },
    });
    tx.addOutput({ script, amount: 90_000n });
    tx.sign(key);
    tx.finalize();
    return hex.encode(tx.extract());
  }
  const areasFull: { full: ('local' | 'session')[] }[] = [
    { full: ['local'] },
    { full: ['session'] },
    { full: ['local', 'session'] },
  ];

  it.each(areasFull)(
    'a payment of the agent is refused, also by the next worker: $full',
    async ({ full }) => {
      const on = browserAreas();
      const first = await harness({ on });
      await first.ledger.spentToday(ACCOUNT_ID);
      for (const area of full) on.full.add(area);
      const next = await harness({ on });
      for (const { wires, broadcast } of [first, first, next]) {
        const result = await runAutonomousCat21Call(mint, wires);
        expect(result.ok).toBe(false);
        expect(broadcast).not.toHaveBeenCalled();
      }
      expect(on.session.size).toBe(0);
    }
  );

  it.each(areasFull)(
    'a second payment with the same coin is refused, also by the next worker: $full',
    async ({ full }) => {
      const on = browserAreas();
      const first = await harness({ on });
      expect(await runAutonomousCat21Call(mint, first.wires)).toMatchObject({ ok: true });
      expect(first.broadcast).toHaveBeenCalledTimes(1);
      const booked = await first.ledger.spentToday(ACCOUNT_ID);
      for (const area of full) on.full.add(area);
      const next = await harness({ on });
      for (const { wires, sendTransaction } of [first, next]) {
        expect(await runAutonomousCat21Call(mint, wires)).toMatchObject({ ok: false });
        await expect(sendTransaction(byHand(withTheSameCoin()))).rejects.toMatchObject({
          reason: 'coin-already-spent',
        });
      }
      expect(first.broadcast).toHaveBeenCalledTimes(1);
      expect(next.broadcast).not.toHaveBeenCalled();
      expect(await next.ledger.spentToday(ACCOUNT_ID)).toBe(booked);
    }
  );

  it('a payment by hand is refused when its coins cannot be noted, and sent when they can', async () => {
    const on = browserAreas();
    const { sendTransaction, broadcast } = await harness({ on });
    on.full.add('local').add('session');
    await expect(sendTransaction(byHand(withTheSameCoin()))).rejects.toMatchObject({
      reason: 'spent-coins-unreadable',
    });
    expect(broadcast).not.toHaveBeenCalled();
    on.full.delete('session');
    await sendTransaction(byHand(withTheSameCoin()));
    expect(broadcast).toHaveBeenCalledTimes(1);
    const next = await harness({ on });
    expect(await runAutonomousCat21Call(mint, next.wires)).toMatchObject({ ok: false });
    expect(next.broadcast).not.toHaveBeenCalled();
  });
});

describe('what the agent signed is sent only from the wallet as the call found it', () => {
  const mint = {
    type: 'cat21_mint',
    payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
  };

  /** A mint, with `change` made to the wallet right after it was signed. */
  async function mintWith(change: (all: Awaited<ReturnType<typeof harness>>) => void) {
    const all = await harness();
    const { wires } = all;
    const { signerFor } = wires;
    wires.signerFor = (...args) => {
      const signer = signerFor(...args);
      return {
        ...signer,
        signSilently: async (...signed) => {
          const psbt = await signer.signSilently(...signed);
          change(all);
          return psbt;
        },
      };
    };
    const result = await runAutonomousCat21Call(mint, wires);
    return { ...all, result };
  }

  it('as long as nothing changed', async () => {
    const { result, broadcast } = await mintWith(() => undefined);
    expect(result).toMatchObject({ ok: true });
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'another account is active',
      { active: { account: { fingerprint: FINGERPRINT, accountIndex: 1 } } },
      'account-changed: ',
    ],
    ['another network is set', { networks: { currentNetworkId: 'testnet4' } }, 'network-changed: '],
    ['the wallet is gone', { wallets: { ids: [], entities: {} } }, 'account-changed: '],
    ['the stored state cannot be understood', { active: 'corrupt' }, 'storage-failed: '],
  ])('not once %s', async (_label, stored, reason) => {
    const { result, broadcast, session } = await mintWith(({ root }) => {
      Object.assign(root, stored);
    });
    expect(result).toMatchObject({ ok: false, value: { detail: expect.stringContaining(reason) } });
    expect(broadcast).not.toHaveBeenCalled();
    expect(session.size).toBe(0);
  });

  it('not once the stored state cannot be read', async () => {
    const { result, broadcast, session } = await mintWith(({ wires }) => {
      // From the read of the transaction's own account on; the policy was read before.
      vi.mocked(wires.readRoot).mockRejectedValue(new Error('IO error'));
    });
    expect(result).toMatchObject({ ok: false, value: { reason: expect.any(String) } });
    expect(JSON.stringify(result)).toContain(
      'storage-failed: The wallet could not read its own state, so nothing was sent.'
    );
    expect(broadcast).not.toHaveBeenCalled();
    expect(session.size).toBe(0);
  });

  it.each(['another wallet', null])('not once the stored wallet is %s', async id => {
    const { result, broadcast, session } = await mintWith(({ storedWallet }) => {
      Object.assign(storedWallet, { id });
    });
    expect(result).toMatchObject({
      ok: false,
      value: { detail: expect.stringContaining('wallet-changed: ') },
    });
    expect(broadcast).not.toHaveBeenCalled();
    expect(session.size).toBe(0);
  });

  it('not once it was locked, also when it is unlocked again', async () => {
    const { result, broadcast, session } = await mintWith(({ unlock }) => {
      unlock.id = 'a later unlock';
    });
    expect(result).toMatchObject({
      ok: false,
      value: { detail: expect.stringContaining('locked: ') },
    });
    expect(JSON.stringify(result)).not.toContain(UNLOCK_ID);
    expect(broadcast).not.toHaveBeenCalled();
    expect(session.size).toBe(0);
  });
});

describe('the limits are read once more right before what the agent signed leaves', () => {
  const COIN = `${FUNDING.txid}:${FUNDING.vout}`;
  const mint = {
    type: 'cat21_mint',
    payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
  };
  const bid = {
    type: 'cat21_place_bid',
    payload: {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      catNumber: 7,
      bidSats: 30_000,
      sellerPaymentAddress: BIP84_SECOND_ADDRESS,
      feeRate: 2,
      mode: 'autonomous' as const,
    },
  };
  type Harness = Awaited<ReturnType<typeof harness>>;

  /** An account whose signer tells once it has signed. */
  async function account(policy: AgentPolicy = POLICY) {
    const all = await harness({ policy, cat: { ...CAT, address: BIP84_SECOND_ADDRESS } });
    const signed = Promise.withResolvers<void>();
    const { signerFor } = all.wires;
    all.wires.signerFor = (...args) => {
      const signer = signerFor(...args);
      return {
        ...signer,
        signSilently: (...asked) => signer.signSilently(...asked).finally(signed.resolve),
        signBidInputs: (...asked) => signer.signBidInputs(...asked).finally(signed.resolve),
      };
    };
    /** Runs `change` while the network is asked about the coins of what was signed. */
    function duringTheCoinQuestion(change: () => void) {
      const { touchedAmong } = all.spentCoins;
      let isSigned = false;
      void signed.promise.then(() => (isSigned = true));
      vi.spyOn(all.spentCoins, 'touchedAmong').mockImplementation(async outpoints => {
        const touched = await touchedAmong(outpoints);
        if (isSigned) change();
        return touched;
      });
    }
    return { ...all, signed: signed.promise, duringTheCoinQuestion };
  }
  /** A transaction the person sends with another coin. */
  function orderOfAPerson({
    unlock,
    storedWallet,
  }: Pick<Harness, 'unlock' | 'storedWallet'>): SendOrder {
    const key = new Uint8Array(32).fill(1);
    const { script } = btc.p2wpkh(pubECDSA(key));
    const tx = new btc.Transaction();
    const witnessUtxo = { script, amount: 2_000n };
    tx.addInput({ txid: 'ad'.repeat(32), index: 0, witnessUtxo });
    tx.addOutput({ script: PAYMENT, amount: 1_000n });
    tx.sign(key);
    tx.finalize();
    return {
      rawTx: hex.encode(tx.extract()),
      accountId: ACCOUNT_ID,
      isAccountNamedByRequest: false,
      unlockId: unlock.id,
      walletId: storedWallet.id,
      networkId: WalletDefaultNetworkConfigurationIds.mainnet,
      isNetworkNamedBySite: false,
      replacedTxid: null,
    };
  }
  async function heldOf({ spentCoins }: Pick<Harness, 'spentCoins'>) {
    return Object.fromEntries((await spentCoins.touchedAmong([COIN])).held);
  }

  const changes: [string, unknown][] = [
    ['agent mode turned off', { ...POLICY, enabled: false }],
    ['a lower limit per action', { ...POLICY, maxSpendPerActionSats: 99_999 }],
    ['a lower limit per day', { ...POLICY, dailyCapSats: 499_999 }],
    ['limits that cannot be read', { ...POLICY, dailyCapSats: 'many' }],
    ['no limits any more', undefined],
  ];

  it.each(changes)('%s: a send stays here, and its coin is free', async (_label, stored) => {
    const all = await account();
    all.duringTheCoinQuestion(() => {
      Object.assign(all.policies, { [ACCOUNT_ID]: stored });
    });
    const result = await runAutonomousCat21Call(mint, all.wires);
    expect(result).toEqual({
      ok: false,
      value: { reason: 'broadcast-failed', detail: LIMITS_CHANGED },
    });
    expect(all.broadcast).not.toHaveBeenCalled();
    expect(await heldOf(all)).toEqual({});
    expect(await all.ledger.spentToday(ACCOUNT_ID)).toBeGreaterThan(0);
  });

  it.each(changes)('%s: a bid stays here, and its coin is free', async (_label, stored) => {
    const all = await account();
    all.duringTheCoinQuestion(() => {
      Object.assign(all.policies, { [ACCOUNT_ID]: stored });
    });
    expect(await runAutonomousCat21Call(bid, all.wires)).toEqual({
      ok: false,
      value: { reason: 'broadcast-failed', detail: `bid-post-failed: ${LIMITS_CHANGED}` },
    });
    expect(all.postBid).not.toHaveBeenCalled();
    expect(await heldOf(all)).toEqual({});
  });

  it.each(changes.slice(0, 3))(
    '%s while another send is first: only that one leaves',
    async (_label, stored) => {
      const all = await account();
      const other = Promise.withResolvers<void>();
      const isFirst = Promise.withResolvers<void>();
      const order = orderOfAPerson(all);
      const first = all.sendTransaction(order, {
        assertMaySend() {
          isFirst.resolve();
          return other.promise;
        },
      });
      await isFirst.promise;
      const call = runAutonomousCat21Call(mint, {
        ...all.wires,
        // The coin list needs its turn as well, so it is read before.
        touchedAmong: () => Promise.resolve({ held: new Map(), freed: new Set() }),
      });
      await all.signed;
      Object.assign(all.policies, { [ACCOUNT_ID]: stored });
      other.resolve();
      await first;
      expect(await call).toMatchObject({
        ok: false,
        value: { detail: LIMITS_CHANGED },
      });
      expect(all.broadcast.mock.calls).toEqual([[order.rawTx]]);
    }
  );

  it('no answer about the limits: nothing leaves, and the next send gets its turn', async () => {
    const all = await account();
    const { signerFor } = all.wires;
    const asked = Promise.withResolvers<void>();
    all.wires.signerFor = (...args) => ({
      ...signerFor(...args),
      confirmPolicy() {
        asked.resolve();
        return new Promise(() => undefined);
      },
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const call = runAutonomousCat21Call(mint, all.wires);
    await asked.promise;
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await call;
    vi.useRealTimers();
    expect(result).toMatchObject({
      ok: false,
      value: { detail: LIMITS_CHANGED },
    });
    expect(all.broadcast).not.toHaveBeenCalled();
    all.wires.signerFor = signerFor;
    expect(await runAutonomousCat21Call(mint, all.wires)).toMatchObject({ ok: true });
  });

  it('exactly at the limit of the day it goes out once, and with a sat less it stays', async () => {
    const measured = await account();
    await runAutonomousCat21Call(mint, measured.wires);
    const spent = await measured.ledger.spentToday(ACCOUNT_ID);

    const exact = { ...POLICY, dailyCapSats: spent };
    const all = await account(exact);
    expect(await runAutonomousCat21Call(mint, all.wires)).toMatchObject({ ok: true });
    expect(all.broadcast).toHaveBeenCalledTimes(1);
    expect(await all.ledger.spentToday(ACCOUNT_ID)).toBe(spent);

    const less = await account(exact);
    less.duringTheCoinQuestion(() => less.storePolicy({ ...exact, dailyCapSats: spent - 1 }));
    expect(await runAutonomousCat21Call(mint, less.wires)).toMatchObject({ ok: false });
    expect(less.broadcast).not.toHaveBeenCalled();
  });

  it('a request that is on its way ends as it does without a change', async () => {
    const all = await account();
    const { broadcast, switchAgentModeOff } = all;
    broadcast.mockImplementationOnce(rawHex => {
      const { id: txid } = btc.Transaction.fromRaw(hex.decode(rawHex));
      switchAgentModeOff();
      return Promise.resolve({ txid, channel: 'mempool' });
    });
    expect(await runAutonomousCat21Call(mint, all.wires)).toMatchObject({ ok: true });
    expect(await heldOf(all)).toEqual({ [COIN]: 'sent' });
  });

  it('a kept bid is looked at before every post, and goes out once the limits allow it', async () => {
    const all = await account();
    const { wires, postBid, storePolicy, ledger } = all;
    postBid.mockRejectedValueOnce(new Error('network-error'));
    await runAutonomousCat21Call(bid, wires);
    const booked = await ledger.spentToday(ACCOUNT_ID);
    all.duringTheCoinQuestion(() => storePolicy({ ...POLICY, enabled: false }));
    // A call that began while agent mode was on.
    expect(await runAutonomousCat21Call(bid, wires)).toMatchObject({ ok: false });
    expect(postBid).toHaveBeenCalledTimes(1);
    vi.mocked(all.spentCoins.touchedAmong).mockRestore();
    storePolicy(POLICY);
    expect(await runAutonomousCat21Call(bid, wires)).toMatchObject({ ok: true });
    const [[first], [second]] = postBid.mock.calls;
    expect(second.psbtBase64).toBe(first.psbtBase64);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(booked);
  });

  const states: [string, (all: Harness) => void, string][] = [
    ['locked', ({ unlock }) => void (unlock.id = null), LOCKED],
    ['locked and unlocked again', ({ unlock }) => void (unlock.id = 'another unlock'), LOCKED],
    [
      'another one than before',
      ({ storedWallet }) => void Object.assign(storedWallet, { id: 'another wallet' }),
      'wallet-changed: Your wallet was changed in another window, so nothing was sent.',
    ],
    [
      'on another account',
      ({ root }) =>
        void Object.assign(root, {
          active: { account: { fingerprint: FINGERPRINT, accountIndex: 1 } },
        }),
      'account-changed: The wallet is on another account now, so nothing was sent. Start again.',
    ],
    [
      'on another network',
      ({ root }) => void Object.assign(root, { networks: { currentNetworkId: 'testnet4' } }),
      'network-changed: The wallet is on another network now, so nothing was sent. Start again.',
    ],
  ];
  /** Makes the last look wait, and runs `change` before its limits are answered. */
  function whileTheLookWaits(all: Harness, change: (all: Harness) => void) {
    const { signerFor } = all.wires;
    all.wires.signerFor = (...args) => {
      const signer = signerFor(...args);
      return {
        ...signer,
        async confirmPolicy() {
          // The other answers of the look are in by then.
          await new Promise(resolve => setTimeout(resolve, 10));
          change(all);
          await signer.confirmPolicy();
        },
      };
    };
  }
  const ask = {
    type: 'cat21_create_ask',
    payload: {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      priceSats: 60_000,
      paymentAddress: BIP84_FIRST_ADDRESS,
      mode: 'autonomous' as const,
    },
  };

  it.each(states)(
    '%s while the look waits: a send stays here, its coin is free',
    async (_label, change, told) => {
      const all = await account();
      whileTheLookWaits(all, change);
      expect(await runAutonomousCat21Call(mint, all.wires)).toEqual({
        ok: false,
        value: { reason: 'broadcast-failed', detail: told },
      });
      expect(all.broadcast).not.toHaveBeenCalled();
      expect(await heldOf(all)).toEqual({});
    }
  );

  it.each(states)(
    '%s while the look waits: a bid stays here, its coin is free',
    async (_label, change, told) => {
      const all = await account();
      whileTheLookWaits(all, change);
      expect(await runAutonomousCat21Call(bid, all.wires)).toEqual({
        ok: false,
        value: { reason: 'broadcast-failed', detail: `bid-post-failed: ${told}` },
      });
      expect(all.postBid).not.toHaveBeenCalled();
      expect(await heldOf(all)).toEqual({});
    }
  );

  it.each(states)('%s while the look waits: an ask stays here', async (_label, change, told) => {
    const all = await harness();
    whileTheLookWaits(all, change);
    expect(await runAutonomousCat21Call(ask, all.wires)).toEqual({
      ok: false,
      value: { reason: 'broadcast-failed', detail: `ask-publish-failed: ${told}` },
    });
    expect(all.publishAsk).not.toHaveBeenCalled();
  });

  /**
   * An account whose limits stand in the storage. `duringTheLook` runs once, after the last
   * look has read the limits and before it knows the wallet.
   */
  async function withStoredLimits() {
    const all = await account();
    const browser = browserStorage({
      local: {
        [AGENT_LIMITS_KEY]: { accounts: { [ACCOUNT_ID]: POLICY }, toCheck: [], of: 'first' },
        [AGENT_LIMITS_MOVED_KEY]: 'first',
      },
    });
    const here = limitsOf(browser);
    const mark = createWalletChangeMark({
      onChanged: browser.chromeStorage.onChanged,
      limitsChanges: () => here.changeCount(),
    });
    let change: (() => Promise<unknown>) | null = null;
    let limitsAnswered: Promise<void> | null = null;
    const { signerFor, readUnlockId } = all.wires;
    all.wires.readLimits = id => here.readFor(id);
    all.wires.changeMark = mark;
    all.wires.signerFor = (...args) => {
      const signer = signerFor(...args);
      return {
        ...signer,
        confirmPolicy() {
          limitsAnswered = signer.confirmPolicy();
          return limitsAnswered;
        },
      };
    };
    all.wires.readUnlockId = async () => {
      if (limitsAnswered && change) {
        const now = change;
        change = null;
        await limitsAnswered;
        await now();
      }
      return readUnlockId();
    };
    return {
      ...all,
      browser,
      here,
      duringTheLook(next: () => Promise<unknown>) {
        limitsAnswered = null;
        change = next;
      },
    };
  }
  type StoredLimits = Awaited<ReturnType<typeof withStoredLimits>>;

  const offs: [string, (all: StoredLimits) => Promise<unknown>][] = [
    ['in this service worker', ({ here }) => here.turnOff(ACCOUNT_ID)],
    ['from another window', ({ browser }) => limitsOf(browser).turnOff(ACCOUNT_ID)],
    [
      'here, before the browser tells of it',
      ({ browser, here }) => {
        browser.stopTelling();
        return here.turnOff(ACCOUNT_ID);
      },
    ],
  ];

  it.each(offs)(
    'agent mode is turned off %s after the look read the limits: nothing leaves',
    async (_label, turnOff) => {
      const sending = await withStoredLimits();
      sending.duringTheLook(() => turnOff(sending));
      expect(await runAutonomousCat21Call(mint, sending.wires)).toMatchObject({
        ok: false,
        value: { detail: LIMITS_CHANGED },
      });
      expect(sending.broadcast).not.toHaveBeenCalled();

      const bidding = await withStoredLimits();
      bidding.duringTheLook(() => turnOff(bidding));
      expect(await runAutonomousCat21Call(bid, bidding.wires)).toMatchObject({
        ok: false,
        value: { detail: `bid-post-failed: ${LIMITS_CHANGED}` },
      });
      expect(bidding.postBid).not.toHaveBeenCalled();

      const retrying = await withStoredLimits();
      retrying.postBid.mockRejectedValueOnce(new Error('network-error'));
      await runAutonomousCat21Call(bid, retrying.wires);
      expect(retrying.postBid).toHaveBeenCalledTimes(1);
      retrying.duringTheLook(() => turnOff(retrying));
      expect(await runAutonomousCat21Call(bid, retrying.wires)).toMatchObject({
        ok: false,
        value: { detail: `bid-post-failed: ${LIMITS_CHANGED}` },
      });
      expect(retrying.postBid).toHaveBeenCalledTimes(1);

      const asking = await withStoredLimits();
      asking.duringTheLook(() => turnOff(asking));
      expect(await runAutonomousCat21Call(ask, asking.wires)).toMatchObject({
        ok: false,
        value: { detail: `ask-publish-failed: ${LIMITS_CHANGED}` },
      });
      expect(asking.publishAsk).not.toHaveBeenCalled();
    }
  );

  it('limits that stay as they are let a send, a bid and an ask out', async () => {
    const all = await withStoredLimits();
    all.duringTheLook(() => Promise.resolve());
    expect(await runAutonomousCat21Call(mint, all.wires)).toMatchObject({ ok: true });
    const bidding = await withStoredLimits();
    expect(await runAutonomousCat21Call(bid, bidding.wires)).toMatchObject({ ok: true });
    const asking = await withStoredLimits();
    expect(await runAutonomousCat21Call(ask, asking.wires)).toMatchObject({ ok: true });
  });

  it.each([
    ['fails', () => Promise.reject(new Error('storage is gone')), 0],
    ['does not answer', () => new Promise<never>(() => undefined), 5_000],
  ])('says so when the read of the wallet %s', async (_label, readUnlockId, ms) => {
    const all = await account();
    const isLooking = Promise.withResolvers<void>();
    const { changeMark } = all.wires;
    all.wires.changeMark = () => {
      isLooking.resolve();
      all.wires.readUnlockId = readUnlockId;
      return changeMark();
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const answer = runAutonomousCat21Call(mint, all.wires);
      await isLooking.promise;
      await vi.advanceTimersByTimeAsync(ms);
      expect(await answer).toEqual({
        ok: false,
        value: {
          reason: 'broadcast-failed',
          detail: 'storage-failed: The wallet could not read its own state, so nothing was sent.',
        },
      });
    } finally {
      vi.useRealTimers();
    }
    expect(all.broadcast).not.toHaveBeenCalled();
    expect(await heldOf(all)).toEqual({});
  });

  it('names the wallet when both the wallet and the limits refuse', async () => {
    const all = await account();
    whileTheLookWaits(all, ({ unlock, storePolicy }) => {
      unlock.id = null;
      storePolicy({ ...POLICY, enabled: false });
    });
    expect(await runAutonomousCat21Call(mint, all.wires)).toEqual({
      ok: false,
      value: { reason: 'broadcast-failed', detail: LOCKED },
    });
    expect(all.broadcast).not.toHaveBeenCalled();
  });

  it('reads all of it at the same time', async () => {
    const all = await account();
    const { signerFor, readUnlockId } = all.wires;
    const steps: string[] = [];
    let isLooking = false;
    all.wires.signerFor = (...args) => {
      const signer = signerFor(...args);
      return {
        ...signer,
        confirmPolicy() {
          steps.push('limits');
          return signer.confirmPolicy();
        },
      };
    };
    all.wires.changeMark = () => {
      isLooking = true;
      return 'the same';
    };
    all.wires.readUnlockId = async () => {
      if (isLooking) steps.push('unlock');
      await new Promise(resolve => setTimeout(resolve, 10));
      if (isLooking) steps.push('answered');
      return readUnlockId();
    };
    expect(await runAutonomousCat21Call(mint, all.wires)).toMatchObject({ ok: true });
    expect(steps).toEqual(['limits', 'unlock', 'answered']);
  });

  it('a bid whose sign-in is refused is not posted again under other limits, and its outcome is open', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-12T12:00:00Z'), toFake: ['Date'] });
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('[]')));
    const all = await account();
    const items = new Map<string, string>();
    all.wires.bidPoster = session =>
      postBidWithSession({
        ...session,
        storage: {
          getItem: key => items.get(key) ?? null,
          setItem: (key, value) => void items.set(key, value),
          removeItem: key => void items.delete(key),
        },
      });
    const post = vi.mocked(postBidToCat21Orderbook).mockReset();
    post.mockImplementation(() => {
      all.storePolicy({ ...POLICY, maxFeeRateSatPerVbyte: POLICY.maxFeeRateSatPerVbyte - 1 });
      return Promise.resolve({ ok: false, error: { code: 'session-expired' } });
    });
    // The sign-in is signed under the limits of the call; the look comes after it.
    const { signerFor } = all.wires;
    all.wires.signerFor = (...args) => {
      const signer = signerFor(...args);
      return { ...signer, signOrderbookSessionMessage: () => Promise.resolve('signed in') };
    };
    const result = await runAutonomousCat21Call(bid, all.wires);
    vi.unstubAllGlobals();
    vi.useRealTimers();
    expect(result).toEqual({
      ok: false,
      value: {
        reason: 'broadcast-failed',
        detail: `bid-post-failed: session-rejected. ${BID_IS_KEPT}`,
      },
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(await heldOf(all)).toEqual({ [COIN]: 'unclear' });
  });

  describe('a kept bid under limits that changed meanwhile', () => {
    /** An account that has booked `others` sats and keeps a bid that was not posted. */
    async function keeping(others = 0) {
      const all = await account();
      if (others > 0) await all.ledger.book(ACCOUNT_ID, others);
      all.postBid.mockRejectedValueOnce(new Error('network-error'));
      expect(await runAutonomousCat21Call(bid, all.wires)).toMatchObject({ ok: false });
      const total = await all.ledger.spentToday(ACCOUNT_ID);
      return { ...all, total, own: total - others };
    }

    it.each([
      ['which it exceeds alone', 0],
      ['which only all of the day exceed together', 100_000],
    ])(
      'stays here over a limit of the day %s, and goes out exactly at it',
      async (_label, others) => {
        const { wires, storePolicy, postBid, ledger, total } = await keeping(others);
        storePolicy({ ...POLICY, dailyCapSats: total - 1 });
        expect(await runAutonomousCat21Call(bid, wires)).toMatchObject({
          ok: false,
          value: { detail: expect.stringContaining('spend-above-daily-cap') },
        });
        expect(postBid).toHaveBeenCalledTimes(1);
        storePolicy({ ...POLICY, dailyCapSats: total });
        expect(await runAutonomousCat21Call(bid, wires)).toMatchObject({ ok: true });
        expect(postBid).toHaveBeenCalledTimes(2);
        expect(await ledger.spentToday(ACCOUNT_ID)).toBe(total);
      }
    );

    it('stays here over a limit per action one sat below what it booked, fee included', async () => {
      const { wires, storePolicy, postBid, own } = await keeping();
      expect(own).toBeGreaterThan(bid.payload.bidSats);
      storePolicy({ ...POLICY, maxSpendPerActionSats: own - 1 });
      expect(await runAutonomousCat21Call(bid, wires)).toMatchObject({
        ok: false,
        value: { detail: expect.stringContaining('spend-above-action-cap') },
      });
      expect(postBid).toHaveBeenCalledTimes(1);
      storePolicy({ ...POLICY, maxSpendPerActionSats: own });
      expect(await runAutonomousCat21Call(bid, wires)).toMatchObject({ ok: true });
    });

    it('is not told apart by its amount: with an unknown booking everything counts', async () => {
      const { wires, storePolicy, postBid, total } = await keeping();
      storePolicy({ ...POLICY, dailyCapSats: total + bid.payload.bidSats - 1 });
      const unknown = {
        ...wires,
        spentBeside: (id: string) => wires.spentBeside(id, 'another booking'),
      };
      expect(await runAutonomousCat21Call(bid, unknown)).toMatchObject({ ok: false });
      const unread = { ...wires, spentBeside: () => Promise.reject(new Error('read-failed')) };
      expect(await runAutonomousCat21Call(bid, unread)).toMatchObject({ ok: false });
      expect(postBid).toHaveBeenCalledTimes(1);
    });

    it('counts beside all of today when it was booked yesterday, and is not booked again', async () => {
      const { wires, storePolicy, postBid, ledger, today, own } = await keeping();
      today.now = new Date('2026-12-13T12:00:00Z');
      await ledger.book(ACCOUNT_ID, 50_000);
      storePolicy({ ...POLICY, dailyCapSats: 50_000 + own - 1 });
      expect(await runAutonomousCat21Call(bid, wires)).toMatchObject({ ok: false });
      expect(postBid).toHaveBeenCalledTimes(1);
      storePolicy({ ...POLICY, dailyCapSats: 50_000 + own });
      expect(await runAutonomousCat21Call(bid, wires)).toMatchObject({ ok: true });
      expect(postBid).toHaveBeenCalledTimes(2);
      expect(await ledger.spentToday(ACCOUNT_ID)).toBe(50_000);
    });
  });

  it('what a person sends does not ask the limits for agents', async () => {
    const all = await harness({ policy: { ...POLICY, enabled: false } });
    await all.sendTransaction(orderOfAPerson(all));
    expect(all.broadcast).toHaveBeenCalledTimes(1);
  });
});

describe('a stored state that cannot be read any more once the agent signed', () => {
  type Harness = Awaited<ReturnType<typeof harness>>;
  const cat = { catId: CAT_ID, expectedCatIds: [CAT_ID], expectedInscriptionIds: [] };
  const common = { feeRate: 2, mode: 'autonomous' as const };
  const ways = {
    'a mint': { type: 'cat21_mint', payload: { recipient: BIP86_FIRST_ADDRESS, ...common } },
    'a transfer': {
      type: 'cat21_transfer',
      payload: { catId: CAT_ID, recipient: BIP84_SECOND_ADDRESS, ...common },
    },
    'an accepted bid': bidToAccept().accept,
    'a bid': {
      type: 'cat21_place_bid',
      payload: {
        ...cat,
        catNumber: 7,
        bidSats: 30_000,
        sellerPaymentAddress: BIP84_SECOND_ADDRESS,
        ...common,
      },
    },
  };
  type Way = keyof typeof ways;
  const names: Way[] = ['a mint', 'a transfer', 'an accepted bid', 'a bid'];

  function damage({ root }: Harness) {
    Object.assign(root, { active: 'corrupt' });
  }
  function accountFor(way: Way, broadcastOutcomeUnknown = false) {
    return harness({
      broadcastOutcomeUnknown,
      ...(way === 'a bid' ? { cat: { ...CAT, address: BIP84_SECOND_ADDRESS } } : {}),
    });
  }
  /** Runs `then` right after each signature over a transaction, and counts them. */
  function afterSigning({ wires }: Harness, then: () => void) {
    const { signerFor } = wires;
    const signatures = { count: 0 };
    function done() {
      signatures.count += 1;
      then();
    }
    wires.signerFor = (...args) => {
      const signer = signerFor(...args);
      return {
        ...signer,
        signSilently: (...asked) => signer.signSilently(...asked).finally(done),
        signBidInputs: (...asked) => signer.signBidInputs(...asked).finally(done),
      };
    };
    return signatures;
  }

  const moments: [string, (all: Harness) => { count: number }][] = [
    [
      'the read fails after the signature',
      all =>
        afterSigning(
          all,
          () => void vi.mocked(all.wires.readRoot).mockRejectedValue(new Error('IO error'))
        ),
    ],
    ['it is damaged after the signature', all => afterSigning(all, () => damage(all))],
    [
      'it is damaged in the step that sends',
      all => {
        const { sendTransaction, noteTransaction } = all.wires;
        all.wires.sendTransaction = (...asked) => {
          damage(all);
          return sendTransaction(...asked);
        };
        all.wires.noteTransaction = (...asked) => {
          damage(all);
          return noteTransaction(...asked);
        };
        return afterSigning(all, () => undefined);
      },
    ],
  ];

  it.each(moments.flatMap(([moment, prepare]) => names.map(way => ({ moment, prepare, way }))))(
    '$moment, $way: nothing leaves, and only that is said',
    async ({ prepare, way }) => {
      const all = await accountFor(way);
      const signatures = prepare(all);
      const asked = vi.spyOn(globalThis, 'fetch');
      const result = await runAutonomousCat21Call(ways[way], all.wires);
      expect(signatures.count).toBe(1);
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'broadcast-failed',
          detail: expect.stringMatching(
            /storage-failed: The wallet could not read its own state, so nothing was sent\.$/u
          ),
        },
      });
      expect(JSON.stringify(result)).not.toMatch(/ask the person|nothing was signed|Try again/u);
      expect(all.broadcast).not.toHaveBeenCalled();
      expect(all.postBid).not.toHaveBeenCalled();
      expect(asked).not.toHaveBeenCalled();
      asked.mockRestore();
      expect(all.session.size).toBe(0);
    }
  );

  it.each(names)('is told in words, without the code a window reads: %s', async way => {
    const sending = await accountFor(way);
    function refused() {
      return Promise.reject(new SendRefusedError('storage-failed'));
    }
    sending.wires.sendTransaction = refused;
    sending.wires.noteTransaction = refused;
    expect(await runAutonomousCat21Call(ways[way], sending.wires)).toEqual({
      ok: false,
      value: {
        reason: 'broadcast-failed',
        detail: expect.stringMatching(
          /storage-failed: The wallet could not read its own state, so nothing was sent\.$/u
        ),
      },
    });

    const signing = await accountFor(way);
    const { signerFor } = signing.wires;
    function unsigned() {
      return Promise.reject(new SignerError('storage-failed'));
    }
    signing.wires.signerFor = (...args) => ({
      ...signerFor(...args),
      signSilently: unsigned,
      signBidInputs: unsigned,
    });
    expect(await runAutonomousCat21Call(ways[way], signing.wires)).toEqual({
      ok: false,
      value: {
        reason: 'broadcast-failed',
        detail:
          'sign-failed: storage-failed: The wallet could not read its own state, so nothing was signed. Try again.',
      },
    });
  });

  it.each(names)('is not asked for once it left: %s', async way => {
    const all = await accountFor(way);
    const { broadcast, postBid } = all;
    const answer = broadcast.getMockImplementation();
    broadcast.mockImplementation(rawTx => {
      damage(all);
      return answer?.(rawTx) ?? Promise.reject(new Error('no answer'));
    });
    postBid.mockImplementation(() => Promise.resolve(damage(all)));
    expect(await runAutonomousCat21Call(ways[way], all.wires)).toMatchObject({ ok: true });
    expect(broadcast.mock.calls.length + postBid.mock.calls.length).toBe(1);
  });

  it.each(names.filter(way => way !== 'a bid'))(
    'leaves an unknown outcome an unknown one: %s',
    async way => {
      const all = await accountFor(way, true);
      const answer = all.broadcast.getMockImplementation();
      all.broadcast.mockImplementation(rawTx => {
        damage(all);
        return answer?.(rawTx) ?? Promise.reject(new Error('no answer'));
      });
      const result = await runAutonomousCat21Call(ways[way], all.wires);
      expect(result).toMatchObject({ ok: false, value: { reason: 'result-unknown' } });
      expect(JSON.stringify(result)).not.toMatch(/read its own state|nothing was/u);
      expect(all.broadcast).toHaveBeenCalledTimes(1);
    }
  );
});

describe('the end of a call without a window', () => {
  const ARRIVED = Date.parse('2026-12-12T12:00:00Z');
  const { accept } = bidToAccept();
  const calls = {
    mint: {
      type: 'cat21_mint',
      payload: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
    },
    bid: {
      type: 'cat21_place_bid',
      payload: {
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        catNumber: 7,
        bidSats: 30_000,
        sellerPaymentAddress: BIP84_SECOND_ADDRESS,
        feeRate: 2,
        mode: 'autonomous' as const,
      },
    },
    ask: {
      type: 'cat21_create_ask',
      payload: {
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        priceSats: 50_000,
        paymentAddress: BIP84_FIRST_ADDRESS,
        mode: 'autonomous' as const,
      },
    },
    accept,
  };
  const names = ['mint', 'bid', 'ask', 'accept'] as const;
  type Name = (typeof names)[number];

  beforeEach(() => {
    vi.useFakeTimers({ now: ARRIVED, toFake: ['Date'] });
    return () => vi.useRealTimers();
  });

  function ranOut(name: Name) {
    const left = name === 'bid' || name === 'ask' ? 'published' : 'sent';
    return `The time for this request ran out, so nothing was ${left} for it. You may call again.`;
  }
  function over(detail: string) {
    return { ok: false, value: { reason: 'broadcast-failed', detail } };
  }
  /** An account the call `name` can run on; it arrives now. */
  async function accountFor(name: Name) {
    const all = await harness(
      name === 'bid' ? { cat: { ...CAT, address: BIP84_SECOND_ADDRESS } } : {}
    );
    const left = {
      mint: all.broadcast,
      accept: all.broadcast,
      bid: all.postBid,
      ask: all.publishAsk,
    };
    /** Lets `ms` pass once the coins of what was signed are looked at the last time. */
    function passAtLastLook(ms: number) {
      const { signerFor } = all.wires;
      all.wires.signerFor = (...args) => {
        const signer = signerFor(...args);
        return {
          ...signer,
          confirmPolicy() {
            vi.setSystemTime(ARRIVED + ms);
            return signer.confirmPolicy();
          },
        };
      };
    }
    return { ...all, left: left[name], passAtLastLook };
  }

  it.each(names)('%s, over at the start: nothing is read, signed or booked', async name => {
    const { wires, left, ledger } = await accountFor(name);
    vi.setSystemTime(ARRIVED + 50_000);
    expect(await runAutonomousCat21Call(calls[name], wires)).toEqual(over(ranOut(name)));
    expect(wires.readRoot).not.toHaveBeenCalled();
    expect(left).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it.each(names)(
    '%s, over while it is signed: nothing leaves, and the agent hears so',
    async name => {
      const { wires, left, passAtLastLook } = await accountFor(name);
      passAtLastLook(50_000);
      expect(await runAutonomousCat21Call(calls[name], wires)).toEqual(over(ranOut(name)));
      expect(left).not.toHaveBeenCalled();
    }
  );

  it.each(names)(
    '%s, about to leave right before it: it leaves, and the agent hears so',
    async name => {
      const { wires, left, passAtLastLook, broadcast, postBid, publishAsk } =
        await accountFor(name);
      passAtLastLook(49_999);
      function pass() {
        vi.setSystemTime(ARRIVED + 55_000);
        return Promise.resolve();
      }
      broadcast.mockImplementationOnce(async rawHex => {
        await pass();
        return { txid: btc.Transaction.fromRaw(hex.decode(rawHex)).id };
      });
      postBid.mockImplementationOnce(pass);
      publishAsk.mockImplementationOnce(pass);
      expect(await runAutonomousCat21Call(calls[name], wires)).toMatchObject({ ok: true });
      expect(left).toHaveBeenCalledTimes(1);
    }
  );

  it('a mint nobody knows the outcome of is never said to be unsent', async () => {
    const { wires, broadcast } = await accountFor('mint');
    broadcast.mockImplementationOnce(() => {
      vi.setSystemTime(ARRIVED + 55_000);
      return Promise.reject(new BroadcastOutcomeUnknownError('broadcast HTTP 502: bad gateway'));
    });
    const result = await runAutonomousCat21Call(calls.mint, wires);
    expect(result).toMatchObject({ ok: false, value: { reason: 'result-unknown' } });
    expect(JSON.stringify(result)).not.toContain('ran out');
  });

  it('a bid that may be posted is never said to be unpublished', async () => {
    const { wires, postBid } = await accountFor('bid');
    wires.bidPoster =
      ({ beforePosting, assertMayPostAgain, tries }) =>
      async bid => {
        await beforePosting(bid);
        await postBid(bid);
        // The orderbook gave no answer, and the time ends before the next try.
        tries.open += 1;
        vi.setSystemTime(ARRIVED + 55_000);
        await assertMayPostAgain();
      };
    const result = await runAutonomousCat21Call(calls.bid, wires);
    expect(result).toMatchObject({ ok: false });
    expect(postBid).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('ran out');
  });

  it('an ask that may be published is never said to be unpublished', async () => {
    const { wires } = await accountFor('ask');
    wires.askPublisher =
      ({ assertMayPost }) =>
      async () => {
        vi.setSystemTime(ARRIVED + 55_000);
        await assertMayPost().catch((cause: unknown) => {
          throw new Error(ASK_IS_OPEN, { cause });
        });
      };
    const result = await runAutonomousCat21Call(calls.ask, wires);
    expect(JSON.stringify(result)).toContain(ASK_IS_OPEN);
    expect(JSON.stringify(result)).not.toContain('ran out');
  });

  it('a bid that ran out of time is posted by the next call, signed and booked once', async () => {
    const { wires, postBid, ledger, passAtLastLook } = await accountFor('bid');
    const { signerFor } = wires;
    passAtLastLook(50_000);
    expect(await runAutonomousCat21Call(calls.bid, wires)).toEqual(over(ranOut('bid')));
    const booked = await ledger.spentToday(ACCOUNT_ID);
    const sign = vi.fn();
    wires.signerFor = (...args) => ({ ...signerFor(...args), signBidInputs: sign });
    const again = { ...wires, arrivedAt: Date.now() };
    expect(await runAutonomousCat21Call(calls.bid, again)).toMatchObject({ ok: true });
    expect(sign).not.toHaveBeenCalled();
    expect(postBid).toHaveBeenCalledTimes(1);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(booked);
  });
});

describe('an autonomous call for a cat whose coin carries a rare sat', () => {
  const ORD = 'https://ord.example';
  const CAT21_ORD = 'https://cat21-ord.example';
  const ESPLORA = 'https://esplora.example';
  const RARE_SAT = 'the uncommon sat from block 9';
  const SECOND_CAT_ID = parseCatId('dd'.repeat(32));

  interface CatCoin {
    value: number;
    satRanges: [number, number][];
    /** The index that does not answer for the coin. */
    silent?: string;
    /** A second cat on it. */
    hasSecondCat?: boolean;
    /** An inscription on it. */
    hasInscription?: boolean;
  }
  const INSCRIPTION_ID = `${'d3'.repeat(32)}i0`;
  /** Block 9's first sat lies 300 sats into it. */
  const ONE_RARE_SAT: CatCoin = {
    value: 546,
    satRanges: [[9 * 5_000_000_000 - 300, 9 * 5_000_000_000 + 246]],
  };
  /** The first sats of 1,100 blocks, more than a scan lists, behind 900 common ones. */
  const MORE_THAN_LISTED: CatCoin = {
    value: 2_000,
    satRanges: [
      [5_000_000_100, 5_000_001_000],
      ...Array.from({ length: 1_100 }, (_, i): [number, number] => {
        const sat = (i + 2) * 5_000_000_000;
        return [sat, sat + 1];
      }),
    ],
  };

  /**
   * The cat's coin as the SDK's own reader finds it over the answers the SDK builds
   * from its captured ones.
   */
  function readCatCoin(
    outpoint: string,
    { value, satRanges, silent, hasSecondCat, hasInscription }: CatCoin
  ) {
    const { ord, cat21Ord, ...others } = builtCoinAnswers({
      outpoint,
      value,
      inscriptions: hasInscription ? [{ id: INSCRIPTION_ID, offset: 300 }] : [],
      cats: [
        { key: cat21OrdKeyOfCat(CAT_ID), number: 7, offset: 0 },
        ...(hasSecondCat
          ? [{ key: cat21OrdKeyOfCat(SECOND_CAT_ID), number: 30, offset: 200 }]
          : []),
      ],
    });
    const routes = routesForCoinAnswers(
      {
        ...others,
        ord: { ...ord, sat_ranges: satRanges },
        cat21Ord: { ...cat21Ord, sat_ranges: satRanges },
      },
      { ordApiUrl: ORD, cat21OrdApiUrl: CAT21_ORD, esploraApiUrl: ESPLORA }
    );
    vi.stubGlobal('fetch', (url: string) => {
      if (silent && url.startsWith(silent))
        return Promise.resolve(new Response('busy', { status: 503 }));
      return Promise.resolve(
        url in routes ? Response.json(routes[url]) : new Response('not found', { status: 404 })
      );
    });
    return inspectCatUtxoViaOrd(outpoint, {
      ordApiUrl: ORD,
      cat21OrdApiUrl: CAT21_ORD,
      esploraApiUrl: ESPLORA,
      contentScan: { network: Network.Regtest, rarePalindromes: 'off' },
    });
  }

  const calls: [string, (coinSats?: number) => { type: string; payload: Cat21Intent }, string][] = [
    [
      'a transfer',
      () => ({
        type: 'cat21_transfer',
        payload: {
          catId: CAT_ID,
          recipient: BIP84_SECOND_ADDRESS,
          feeRate: 2,
          mode: 'autonomous',
        },
      }),
      'goes to the recipient',
    ],
    ['an accepted bid', coinSats => bidToAccept(coinSats).accept, 'goes to the buyer'],
  ];

  /** Runs the call; whatever it answers, nothing was signed, sent or booked. */
  async function refusalOf(call: { type: string; payload: Cat21Intent }, coin = ONE_RARE_SAT) {
    const { wires, broadcast, ledger } = await harness({ cat: { ...CAT, value: coin.value } });
    const sign = vi.fn();
    const { signerFor } = wires;
    wires.signerFor = (...args) => ({
      ...signerFor(...args),
      signSilently: sign,
      signBidInputs: sign,
    });
    wires.contentPorts = () => ({
      classifyOutpoint: () => Promise.resolve('clean' as const),
      catUtxoContent: { inspectCatUtxo: outpoint => readCatCoin(outpoint, coin) },
    });
    const result = await runAutonomousCat21Call(call, wires);
    if (result.ok) throw new Error('expected the call to be refused');
    expect(sign).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
    return result.value;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(calls)(
    '%s: a refusal that names the sat, nothing signed, nothing booked',
    async (_name, call, where) => {
      const refusal = await refusalOf(call());
      expect(refusal).toMatchObject({
        reason: 'cat-utxo-refused',
        catUtxoRefused: {
          reason: 'rare-sats',
          rareSats: [{ sat: '45000000000', block: 9, kind: 'uncommon', offset: 300 }],
          moreRareSats: false,
        },
      });
      expect(refusal.detail).toMatch(
        /^This needs a confirmation by the person who owns the wallet/u
      );
      expect(refusal.detail).toContain(`I know that ${RARE_SAT} ${where} (`);
    }
  );

  it.each(calls)(
    '%s of more rare sats than a scan lists: a refusal that says so, nothing signed, nothing booked',
    async (_name, call, where) => {
      const refusal = await refusalOf(call(MORE_THAN_LISTED.value), MORE_THAN_LISTED);
      expect(refusal).toMatchObject({
        reason: 'cat-utxo-refused',
        catUtxoRefused: { reason: 'rare-sats', moreRareSats: true },
      });
      expect(refusal.catUtxoRefused?.rareSats).toHaveLength(1_000);
      expect(keepNumbersOnOneLine(refusal.detail ?? '')).toContain(
        keepNumbersOnOneLine('more than 1 000 rare sats')
      );
      // The confirmation it names is the box a person finds in the wallet.
      expect(refusal.detail).toMatch(
        /^This needs a confirmation by the person who owns the wallet/u
      );
      expect(keepNumbersOnOneLine(refusal.detail ?? '')).toContain(
        keepNumbersOnOneLine(
          `I know that this coin carries more than 1 000 rare sats, and whatever of them leaves ${where} (`
        )
      );
    }
  );

  it.each(calls)(
    '%s of more rare sats than a scan lists: no field of the request confirms it',
    async (_name, call) => {
      const { type, payload } = call(MORE_THAN_LISTED.value);
      const { consentFacts } = await refusalOf({ type, payload }, MORE_THAN_LISTED);
      const [request] = consentFacts?.requests ?? [];
      if (!request) throw new Error('expected the refusal to carry what has to be confirmed');
      expect(request.moreRareSats).not.toBeNull();
      for (const field of ['assetConsents', 'consents', 'assetConsentRequests', 'requests']) {
        const refusal = await refusalOf(
          { type, payload: { ...payload, [field]: [{ token: request.token }] } },
          MORE_THAN_LISTED
        );
        expect(refusal.detail).toContain(field);
      }
    }
  );

  it.each(calls)('%s: no field of the request confirms it', async (_name, call) => {
    const { type, payload } = call();
    const { consentFacts } = await refusalOf({ type, payload });
    const [request] = consentFacts?.requests ?? [];
    if (!request) throw new Error('expected the refusal to carry what has to be confirmed');
    for (const field of ['assetConsents', 'consents', 'assetConsentRequests', 'requests']) {
      const refusal = await refusalOf({
        type,
        payload: { ...payload, [field]: [{ token: request.token }] },
      });
      expect(refusal.detail).toContain(field);
    }
  });

  /** The value and the sats of a coin with nothing but the cat. */
  const COMMON: CatCoin = { value: 546, satRanges: [[5_000_000_100, 5_000_000_646]] };
  interface PartRead {
    how: string;
    coin: CatCoin;
    /** The cats and rare sats read on it, as the refusal lists them. */
    cats: string[];
    rareSats: number;
    /** What the statement names beside the cat; null when nothing was read. */
    read: string | null;
  }
  const partReads: PartRead[] = [
    {
      how: 'ord is silent, only the cat is read',
      coin: { ...COMMON, silent: ORD },
      cats: [CAT_ID],
      rareSats: 0,
      read: null,
    },
    {
      how: 'ord is silent, a second cat is read',
      coin: { ...COMMON, silent: ORD, hasSecondCat: true },
      cats: [CAT_ID, SECOND_CAT_ID],
      rareSats: 0,
      read: 'Cat #30',
    },
    {
      how: 'the cat index is silent, a rare sat is read',
      coin: { ...ONE_RARE_SAT, silent: CAT21_ORD },
      cats: [],
      rareSats: 1,
      read: RARE_SAT,
    },
    {
      how: 'the cat index is silent, more rare sats than a scan lists',
      coin: { ...MORE_THAN_LISTED, silent: CAT21_ORD },
      cats: [],
      rareSats: 1_000,
      read: 'more than 1 000 rare sats',
    },
  ];
  const partReadCalls = partReads.flatMap(part =>
    calls.map(([name, call, where]) => ({ name, call, where, ...part }))
  );
  it.each(partReadCalls)(
    '$name of a coin read in part, $how: refused with what was read, nothing signed, sent or booked',
    async ({ name, call, where, coin, cats, rareSats, read }) => {
      const refusal = await refusalOf(call(coin.value), coin);
      expect(refusal).toMatchObject({
        reason: 'cat-utxo-refused',
        catUtxoRefused: {
          reason: 'content-unknown',
          unknownCause: { kind: 'http-status', status: 503 },
          moreRareSats: rareSats === 1_000,
        },
      });
      const { assets, rareSats: listed } = refusal.catUtxoRefused ?? {};
      expect(assets?.map(asset => asset.kind === 'cat' && asset.catId)).toEqual(cats);
      expect(listed).toHaveLength(rareSats);

      // What the person finds beside the box, word for word.
      const [request, ...others] = refusal.consentFacts?.requests ?? [];
      expect(others).toEqual([]);
      const isCatUnread = name === 'a transfer' && cats.length === 0;
      const rest = `could not be checked${isCatUnread ? ', so the cat may not be on it,' : ','} and `;
      const [statement] = request.statements;
      expect(statement).toContain(
        keepNumbersOnOneLine(
          read
            ? `I know that this coin carries ${read}, that the rest of its contents ${rest}that `
            : `I know that the contents of this coin ${rest}whatever is on it `
        )
      );
      expect(statement).toContain(`${where} (`);
      expect(keepNumbersOnOneLine(refusal.detail ?? '')).toContain(statement);
      expect(refusal.detail).not.toContain('confirm below');
    }
  );

  it.each(partReadCalls)(
    '$name of a coin read in part, $how: no field of the request confirms it',
    async ({ call, coin }) => {
      const { type, payload } = call(coin.value);
      const { consentFacts } = await refusalOf({ type, payload }, coin);
      const [request] = consentFacts?.requests ?? [];
      if (!request) throw new Error('expected the refusal to carry what has to be confirmed');
      for (const field of ['assetConsents', 'consents', 'assetConsentRequests', 'requests']) {
        const refusal = await refusalOf(
          { type, payload: { ...payload, [field]: [{ token: request.token }] } },
          coin
        );
        expect(refusal.detail).toContain(field);
      }
    }
  );

  describe('a bid that says itself where the runes go', () => {
    /** An empty runestone, which overrides where runes go without one. */
    const RUNESTONE = '6a5d0100';

    it.each<[string, CatCoin]>([
      ['ord does not answer', { ...COMMON, silent: ORD }],
      ['ord finds nothing and the cat index does not answer', { ...COMMON, silent: CAT21_ORD }],
    ])('%s: refused, and nothing to confirm', async (_how, coin) => {
      const refusal = await refusalOf(bidToAccept(coin.value, RUNESTONE).accept, coin);
      expect(refusal).toMatchObject({
        reason: 'cat-utxo-refused',
        detail:
          'This coin could not be read (the index answered 503), so it cannot be moved safely. Try again.',
        catUtxoRefused: { reason: 'content-unknown' },
      });
      expect(refusal.consentFacts?.requests ?? []).toEqual([]);
    });

    it('ord read an inscription and no runes, the cat index does not answer: refused with the whole id of what a person can confirm', async () => {
      const coin = { ...COMMON, silent: CAT21_ORD, hasInscription: true };
      const refusal = await refusalOf(bidToAccept(coin.value, RUNESTONE).accept, coin);
      expect(refusal).toMatchObject({
        reason: 'cat-utxo-refused',
        catUtxoRefused: { reason: 'content-unknown' },
      });
      expect(refusal.detail).toContain(
        `I know that this coin carries Inscription ${INSCRIPTION_ID}, that the rest of its contents could not be checked, and that all of it goes to the buyer (`
      );
      const [request, ...others] = refusal.consentFacts?.requests ?? [];
      expect(others).toEqual([]);
      expect(
        request.statementDetails.flatMap(({ counts }) => counts.flatMap(({ items }) => items))
      ).toMatchObject([{ kind: 'inscription', id: INSCRIPTION_ID }]);
    });
  });

  // Nothing on the coin leaves the account, so there is nothing to confirm.
  it.each<[string, CatCoin, string[]]>([
    ['ord does not answer', { ...COMMON, value: 2_000, silent: ORD }, [CAT_ID]],
    ['the cat index does not answer', { ...COMMON, value: 2_000, silent: CAT21_ORD }, []],
    ['the bitcoin API does not answer', { ...COMMON, value: 2_000, silent: ESPLORA }, [CAT_ID]],
    [
      'the cat index does not answer, more rare sats than a scan lists',
      { ...MORE_THAN_LISTED, silent: CAT21_ORD },
      [],
    ],
  ])(
    'a transfer to the own ordinals address, %s: signed once, the whole coin stays with the account',
    async (_how, coin, cats) => {
      const { wires, broadcast, ledger } = await harness({ cat: { ...CAT, value: coin.value } });
      const { signerFor } = wires;
      const signSilently = vi.fn();
      wires.signerFor = (...args) => {
        const signer = signerFor(...args);
        signSilently.mockImplementation(signer.signSilently);
        return { ...signer, signSilently };
      };
      wires.contentPorts = () => ({
        classifyOutpoint: () => Promise.resolve('clean' as const),
        catUtxoContent: { inspectCatUtxo: outpoint => readCatCoin(outpoint, coin) },
      });
      const transfer = {
        type: 'cat21_transfer',
        payload: {
          catId: CAT_ID,
          recipient: BIP86_FIRST_ADDRESS,
          feeRate: 2,
          mode: 'autonomous' as const,
        },
      };
      const result = await runAutonomousCat21Call(transfer, wires);
      expect(result).toMatchObject({ ok: true, value: { catUtxoReadInPart: true } });
      if (!result.ok || result.value.kind !== 'broadcast') throw new Error('expected a send');
      const named = result.value.catUtxoAssets ?? [];
      expect(named.map(asset => asset.kind === 'cat' && asset.catId)).toEqual(cats);

      expect(signSilently).toHaveBeenCalledTimes(1);
      expect(broadcast).toHaveBeenCalledTimes(1);
      const sent = btc.Transaction.fromRaw(hex.decode(broadcast.mock.calls[0][0]));
      const inputs = Array.from({ length: sent.inputsLength }, (_, i) => sent.getInput(i));
      expect(
        inputs.map(({ txid, index }) => [hex.encode(txid ?? new Uint8Array()), index])
      ).toEqual([
        [CAT_TXID, 0],
        [FUNDING.txid, FUNDING.vout],
      ]);
      // The cat's coin comes back whole, so the paying coin alone bears the fee.
      const change = sent.getOutput(1).amount ?? 0n;
      const fee = FUNDING.value - Number(change);
      expect(fee).toBeGreaterThan(0);
      const ordinals = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP86_FIRST_ADDRESS));
      expect(sent.outputsLength).toBe(2);
      expect(sent.getOutput(0)).toEqual({ script: ordinals, amount: BigInt(coin.value) });
      expect(sent.getOutput(1).script).toEqual(PAYMENT);
      expect(await ledger.spentToday(ACCOUNT_ID)).toBe(coin.value + fee);
    }
  );
});

describe('an autonomous mint and a paying coin that was read only in part', () => {
  const ORD = 'https://ord.ordpool.space';
  const CAT21_ORD = 'https://ord.cat21.space';
  const OTHER = { ...FUNDING, txid: 'ac'.repeat(32) };
  const mint = {
    type: 'cat21_mint',
    payload: { recipient: BIP84_SECOND_ADDRESS, feeRate: 2, mode: 'autonomous' as const },
  };
  /** The first sats of 1,100 blocks, more than a scan lists, then common ones. */
  const MORE_THAN_LISTED = [
    ...Array.from({ length: 1_100 }, (_, i) => [
      (i + 2) * 5_000_000_000,
      (i + 2) * 5_000_000_000 + 1,
    ]),
    [5_000_000_100, 5_000_000_100 + FUNDING.value - 1_100],
  ];
  interface PayingCoin {
    /** The server that does not answer for the coin. */
    silent?: string;
    satRanges?: number[][];
  }

  /** The account pays with these coins; the wallet's own reads ask the servers for them. */
  async function mintPaidBy(paying: PayingCoin, coins = [FUNDING]) {
    const { wires, broadcast, ledger } = await harness();
    const { signerFor } = wires;
    const signSilently = vi.fn();
    wires.signerFor = (...args) => {
      const signer = signerFor(...args);
      signSilently.mockImplementation(signer.signSilently);
      return { ...signer, signSilently };
    };
    vi.mocked(wires.availableUtxos).mockResolvedValue(coins);
    wires.contentPorts = network => ordContentPorts(network, () => undefined);
    vi.stubGlobal('fetch', (url: string) => {
      const isPaying = url.includes(FUNDING.txid);
      if (isPaying && paying.silent && url.startsWith(paying.silent))
        return Promise.resolve(new Response('busy', { status: 503 }));
      if (url.includes('/outspend/')) return Promise.resolve(Response.json({ spent: false }));
      return Promise.resolve(
        Response.json({
          address: BIP84_FIRST_ADDRESS,
          indexed: true,
          spent: false,
          value: FUNDING.value,
          sat_ranges: (isPaying && paying.satRanges) || [
            [5_000_000_100, 5_000_000_100 + FUNDING.value],
          ],
          ...(url.startsWith(ORD) ? { inscriptions: [], runes: {} } : { cats: [], runes: null }),
        })
      );
    });
    const result = await runAutonomousCat21Call(mint, wires);
    return { result, broadcast, signSilently, booked: await ledger.spentToday(ACCOUNT_ID) };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const inPart: [string, PayingCoin][] = [
    ['ord does not answer', { silent: ORD }],
    ['the cat index does not answer', { silent: CAT21_ORD }],
    [
      'the cat index does not answer, more rare sats than a scan lists',
      { silent: CAT21_ORD, satRanges: MORE_THAN_LISTED },
    ],
  ];

  it.each(inPart)('%s: refused, nothing signed, sent or booked', async (_how, paying) => {
    const { result, broadcast, signSilently, booked } = await mintPaidBy(paying);
    expect(result).toMatchObject({
      ok: false,
      value: {
        reason: 'intent-invariant-violated',
        funding: {
          code: 'funding-blocked',
          cause: 'unknown-content',
          recommendation: { recommended: { txid: FUNDING.txid, bucket: 'failed' } },
        },
      },
    });
    expect(signSilently).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
    expect(booked).toBe(0);
  });

  it.each(inPart)('%s: another coin, read to the end, pays', async (_how, paying) => {
    const { result, broadcast, signSilently } = await mintPaidBy(paying, [FUNDING, OTHER]);
    expect(result).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
    expect(signSilently).toHaveBeenCalledTimes(1);
    const sent = btc.Transaction.fromRaw(hex.decode(broadcast.mock.calls[0][0]));
    expect(sent.inputsLength).toBe(1);
    expect(hex.encode(sent.getInput(0).txid ?? new Uint8Array())).toBe(OTHER.txid);
  });

  it('the same coin pays once it is read to the end', async () => {
    const { result, broadcast } = await mintPaidBy({});
    expect(result).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});

describe('an autonomous call for a cat whose coin the indexes do not tell about', () => {
  const sentence = `The contents of a coin could not be read just now, so nothing was signed. Try the same request again later. If the coin still cannot be read then, stop: only the person who owns the wallet can decide. What they would have to confirm: I know that the contents of this coin could not be checked, so the cat may not be on it, and whatever is on it goes to the recipient (${BIP84_SECOND_ADDRESS}).`;
  it.each<[string, CatUtxoUnknownCause, () => Promise<CatUtxoContent>]>([
    [
      'no answer',
      { kind: 'read-failed', detail: 'no answer' },
      () => Promise.reject(new Error('no answer')),
    ],
    [
      'an error status',
      { kind: 'http-status', status: 503, detail: 'returned 503' },
      () => Promise.reject(new OrdHttpStatusError('returned 503', 503, 'http://ord.test')),
    ],
    [
      'a coin that is not indexed',
      { kind: 'not-indexed' },
      () => Promise.resolve({ ...onlyTheCat(`${CAT_TXID}:0`), indexed: false, assets: [] }),
    ],
  ])('%s: is told what an agent can do, and the cause', async (_label, cause, inspectCatUtxo) => {
    const { wires, broadcast } = await harness();
    wires.contentPorts = () => ({
      classifyOutpoint: () => Promise.resolve('clean' as const),
      catUtxoContent: { inspectCatUtxo },
    });
    const transfer = {
      type: 'cat21_transfer',
      payload: {
        catId: CAT_ID,
        recipient: BIP84_SECOND_ADDRESS,
        feeRate: 2,
        mode: 'autonomous' as const,
      },
    };
    const result = await runAutonomousCat21Call(transfer, wires);
    expect(result).toMatchObject({
      ok: false,
      value: {
        reason: 'cat-utxo-refused',
        detail: sentence,
        catUtxoRefused: { reason: 'content-unknown', message: sentence, unknownCause: cause },
        consentFacts: { code: 'content-unknown', userMessage: sentence },
      },
    });
    expect(JSON.stringify(result)).not.toContain('confirm below');
    expect(broadcast).not.toHaveBeenCalled();
  });
});
