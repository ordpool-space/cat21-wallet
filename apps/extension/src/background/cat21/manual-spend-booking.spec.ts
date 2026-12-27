import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { browserStorage } from '@tests/unit/browser-storage';
import {
  BIP84_FIRST_ADDRESS,
  BIP84_SECOND_ADDRESS,
  BIP86_FIRST_ADDRESS,
  FINGERPRINT,
  MNEMONIC,
  areas,
  storedRoot,
  unreadableRoots,
} from '@tests/unit/key-access-fixtures';
import { limitsInStorage } from '@tests/unit/limits-in-storage';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import { deriveTaprootAccount } from '@leather.io/bitcoin';
import { deriveRootKeychainFromMnemonicSync } from '@leather.io/crypto';

import { type Cat21SpendRequest, isCat21SpendRequest } from '@shared/cat21-spend-messages';
import type { AccountLimits } from '@shared/cat21/agent-limits';
import { AGENT_OPERATION_KINDS } from '@shared/cat21/stored-agent-policy';
import { AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY } from '@shared/storage/agent-limits-keys';
import { SPEND_LEDGER_KEY } from '@shared/storage/spend-ledger-key';

import { createAgentLimits } from './agent-limits';
import {
  type ExpectedAccount,
  SignerError,
  createBackgroundSigner,
  keyAccessOn,
} from './background-signer';
import { answerCat21SpendPort, answerCat21SpendRequest } from './manual-spend-booking';
import { type OneAtATime, createOneAtATime } from './one-at-a-time';
import { SpendLedgerError, createSpendLedger } from './spend-ledger';

const ACCOUNT_ID = `${FINGERPRINT}:0`;
const OWN_PAGE = { id: 'own', url: 'chrome-extension://own/popup.html' };
const POLICY: AgentPolicy = {
  enabled: false,
  maxSpendPerActionSats: 50_000,
  dailyCapSats: 100_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 1_000,
  allowedCounterparties: [],
  allowedOperations: [...AGENT_OPERATION_KINDS],
};

/** A send of 20,000 sats from the account's payment address, 1,000 of it fee. */
function manualSendHex(): string {
  const tx = new btc.Transaction();
  tx.addInput({
    txid: new Uint8Array(32).fill(7),
    index: 0,
    witnessUtxo: {
      script: btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP84_FIRST_ADDRESS)),
      amount: 20_000n,
    },
  });
  tx.addOutputAddress(BIP84_SECOND_ADDRESS, 19_000n, btc.NETWORK);
  return hex.encode(tx.toPSBT());
}

async function harness(
  opts: {
    policy?: unknown;
    walletType?: 'software' | 'ledger';
    storedLedger?: unknown;
    /** Storage takes no write. */
    isFull?: boolean;
    /** How the kept request came in; null when there is none. */
    transportOf?(requestId: string): Promise<'mcp-nmh' | 'popup' | null>;
    /** The turn the ledger shares with the limits, and those limits. */
    oneAtATime?: OneAtATime;
    readLimits?(accountId: string): Promise<AccountLimits>;
  } = {}
) {
  const root = await storedRoot({ walletType: opts.walletType });
  const keyAccess = keyAccessOn(areas(root));
  const clock = { now: new Date('2026-12-13T12:00:00Z') };
  const failing = { writes: 0, reads: 0 };
  const store = new Map<string, unknown>(
    opts.storedLedger === undefined ? [] : [[SPEND_LEDGER_KEY, opts.storedLedger]]
  );
  const ledger = createSpendLedger({
    local: {
      get: (key: string) =>
        failing.reads-- > 0
          ? Promise.reject(new Error('no answer'))
          : Promise.resolve(store.has(key) ? { [key]: store.get(key) } : {}),
      set: (items: Record<string, unknown>) => {
        if (opts.isFull || failing.writes-- > 0) return Promise.reject(new Error('full'));
        for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
        return Promise.resolve();
      },
    },
    now: () => clock.now,
    oneAtATime: opts.oneAtATime ?? createOneAtATime(),
  });
  const wires = {
    isOwnPage: (sender: unknown) => sender === OWN_PAGE,
    readRoot: vi.fn(() => Promise.resolve(root)),
    readLimits: opts.readLimits ?? limitsInStorage(() => ({ [ACCOUNT_ID]: opts.policy })),
    signerFor: (
      expected: ExpectedAccount,
      readPolicy: () => Promise<AgentPolicy | undefined>,
      checkedPolicy: AgentPolicy | null
    ) =>
      createBackgroundSigner({
        keyAccess,
        ledger,
        mayBeOut: () => Promise.resolve(false),
        expected: () => expected,
        policy: () => readPolicy(),
        checkedPolicy,
        now: () => Date.parse('2026-12-13T12:00:00Z'),
      }),
    transportOf: vi.fn(opts.transportOf ?? (() => Promise.resolve(null))),
    spentToday: (id: string) => ledger.spentToday(id),
  };
  return { wires, ledger, clock, store, failing };
}

/** The compressed public key of m/86'/0'/0'/0/0 of the fixture seed, hex. */
const BIP86_FIRST_PUBLIC_KEY = hex.encode(
  deriveTaprootAccount(deriveRootKeychainFromMnemonicSync(MNEMONIC), 'mainnet')(0)
    .keychain.deriveChild(0)
    .deriveChild(0).publicKey ?? new Uint8Array()
);

/** The popup's account: the BIP84 and BIP86 first addresses of the fixture seed. */
const POPUP_ACCOUNT = {
  paymentAddress: BIP84_FIRST_ADDRESS,
  ordinalsAddress: BIP86_FIRST_ADDRESS,
  ordinalsPublicKey: BIP86_FIRST_PUBLIC_KEY,
};

const BOOK: Extract<Cat21SpendRequest, { kind: 'book-manual' }> = {
  source: 'cat21-spend',
  kind: 'book-manual',
  accountId: ACCOUNT_ID,
  networkId: 'mainnet',
  psbtHex: '',
  inputIndexes: 'all',
  account: POPUP_ACCOUNT,
  requestId: null,
  isTicked: false,
};

describe("the popup's spend questions to the service worker", () => {
  it("books a manual signature's spend into the ledger and answers the sats", async () => {
    const { wires, ledger } = await harness({ policy: POLICY });
    const reply = await answerCat21SpendRequest(
      { ...BOOK, psbtHex: manualSendHex() },
      OWN_PAGE,
      wires
    );
    expect(reply).toEqual({ ok: true, sats: 20_000 });
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(20_000);
  });

  it('counts two bids on one cat, each with a coin of its own, both in full', async () => {
    const { wires, ledger } = await harness({ policy: POLICY });
    for (const coin of [7, 8]) {
      const bid = btc.Transaction.fromPSBT(hex.decode(manualSendHex()));
      const { txid: _, ...paying } = bid.getInput(0);
      const tx = new btc.Transaction();
      // The seller's coin with the cat, which this account does not sign.
      tx.addInput({
        txid: new Uint8Array(32).fill(5),
        index: 0,
        witnessUtxo: {
          script: btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP84_SECOND_ADDRESS)),
          amount: 546n,
        },
      });
      tx.addInput({ ...paying, txid: new Uint8Array(32).fill(coin) });
      tx.addOutputAddress(BIP84_SECOND_ADDRESS, 19_546n, btc.NETWORK);
      expect(
        await answerCat21SpendRequest(
          { ...BOOK, psbtHex: hex.encode(tx.toPSBT()), inputIndexes: [1] },
          OWN_PAGE,
          wires
        )
      ).toEqual({ ok: true, sats: 20_000 });
    }
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(40_000);
  });

  it("answers the day's spend from the ledger, the agent's bookings included", async () => {
    const { wires, ledger } = await harness();
    await ledger.book(ACCOUNT_ID, 7_000);
    expect(
      await answerCat21SpendRequest(
        { source: 'cat21-spend', kind: 'spent-today', accountId: ACCOUNT_ID },
        OWN_PAGE,
        wires
      )
    ).toEqual({ ok: true, sats: 7_000 });
  });

  it('a booking over the caps of the stored policy is refused with its reason, nothing booked', async () => {
    const { wires, ledger } = await harness({
      policy: { ...POLICY, maxSpendPerActionSats: 5_000 },
    });
    expect(
      await answerCat21SpendRequest({ ...BOOK, psbtHex: manualSendHex() }, OWN_PAGE, wires)
    ).toEqual({ ok: false, reason: 'spend-above-action-cap' });
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('a booking over what is left of the day says so', async () => {
    const { wires, ledger } = await harness({ policy: { ...POLICY, dailyCapSats: 26_999 } });
    await ledger.book(ACCOUNT_ID, 7_000);
    expect(
      await answerCat21SpendRequest({ ...BOOK, psbtHex: manualSendHex() }, OWN_PAGE, wires)
    ).toEqual({ ok: false, reason: 'spend-above-daily-cap' });
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(7_000);
  });

  it('answers no other sender: no state read, nothing booked', async () => {
    const { wires, ledger } = await harness();
    const contentScript = { id: 'own', url: 'https://example.com/', tab: {} };
    expect(
      await answerCat21SpendRequest({ ...BOOK, psbtHex: manualSendHex() }, contentScript, wires)
    ).toEqual({ ok: false, reason: 'sender-refused' });
    expect(wires.readRoot).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('refuses an account that is not the active one', async () => {
    const { wires } = await harness();
    expect(
      await answerCat21SpendRequest(
        { ...BOOK, accountId: `${FINGERPRINT}:1`, psbtHex: manualSendHex() },
        OWN_PAGE,
        wires
      )
    ).toEqual({ ok: false, reason: 'account-changed' });
  });

  it.each([
    ['another account', { accountId: `${FINGERPRINT}:1` }],
    ['another network', { networkId: 'testnet4' }],
  ])('the window shows %s than the wallet: nothing booked, no ask', async (_, shown) => {
    const { wires, ledger } = await harness({ policy: POLICY });
    const refused = { ok: false, reason: 'account-changed' };
    expect(
      await answerCat21SpendRequest(
        { ...BOOK, ...shown, psbtHex: manualSendHex() },
        OWN_PAGE,
        wires
      )
    ).toEqual(refused);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
    const inUse: Cat21SpendRequest = {
      source: 'cat21-spend',
      kind: 'in-use',
      accountId: ACCOUNT_ID,
      networkId: 'mainnet',
    };
    expect(await answerCat21SpendRequest({ ...inUse, ...shown }, OWN_PAGE, wires)).toEqual(refused);
    expect(await answerCat21SpendRequest(inUse, OWN_PAGE, wires)).toEqual({ ok: true, sats: 0 });
  });

  it('books for a Ledger account too, nothing decrypted', async () => {
    const { wires, ledger } = await harness({ policy: POLICY, walletType: 'ledger' });
    expect(
      await answerCat21SpendRequest({ ...BOOK, psbtHex: manualSendHex() }, OWN_PAGE, wires)
    ).toEqual({ ok: true, sats: 20_000 });
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(20_000);
  });

  it('a stored policy that cannot be read refuses: its caps are unknown, nothing booked', async () => {
    const { wires, ledger } = await harness({ policy: { ...POLICY, dailyCapSats: '100000' } });
    expect(
      await answerCat21SpendRequest({ ...BOOK, psbtHex: manualSendHex() }, OWN_PAGE, wires)
    ).toEqual({ ok: false, reason: 'policy-unreadable' });
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('a damaged ledger is told apart from storage that does not answer', async () => {
    const today: Cat21SpendRequest = {
      source: 'cat21-spend',
      kind: 'spent-today',
      accountId: ACCOUNT_ID,
    };
    const booking = { ...BOOK, psbtHex: manualSendHex() };
    const { wires } = await harness({ policy: POLICY, storedLedger: 'corrupt' });
    for (const request of [today, booking]) {
      expect(await answerCat21SpendRequest(request, OWN_PAGE, wires)).toEqual({
        ok: false,
        reason: 'record-damaged',
        opensAt: Date.parse('2026-12-15T00:00:00Z'),
      });
    }
    const failing = {
      ...wires,
      spentToday: () => Promise.reject(new SpendLedgerError('read-failed')),
    };
    expect(await answerCat21SpendRequest(today, OWN_PAGE, failing)).toEqual({
      ok: false,
      reason: 'spend-ledger-failed',
    });
  });

  it('refuses bytes that are no hex', async () => {
    const { wires } = await harness();
    expect(await answerCat21SpendRequest({ ...BOOK, psbtHex: 'zz' }, OWN_PAGE, wires)).toEqual({
      ok: false,
      reason: 'invalid-psbt',
    });
  });
});

describe('a manual spend while the ledger is damaged', () => {
  const OPENS = Date.parse('2026-12-15T00:00:00Z');
  const NEEDS_TICK = { ok: false, reason: 'record-damaged', opensAt: OPENS };
  const AGENT_LOCKED = { ok: false, reason: 'agent-locked', opensAt: OPENS };
  const GOES_ON = { ok: true, sats: 20_000 };
  function booking(over: Partial<typeof BOOK> = {}) {
    return { ...BOOK, psbtHex: manualSendHex(), ...over };
  }

  it.each([
    ['with limits, without the tick', POLICY, false, NEEDS_TICK],
    ['with limits and the tick', POLICY, true, GOES_ON],
    ['without limits', undefined, false, GOES_ON],
  ])('a person %s', async (_, policy, isTicked, reply) => {
    const { wires, store } = await harness({ policy, storedLedger: 'corrupt' });
    expect(await answerCat21SpendRequest(booking({ isTicked }), OWN_PAGE, wires)).toEqual(reply);
    expect(wires.transportOf).not.toHaveBeenCalled();
    expect(store.get(SPEND_LEDGER_KEY)).toBe('corrupt');
  });

  it.each([
    ['by an agent', () => Promise.resolve('mcp-nmh' as const), AGENT_LOCKED],
    ['answered or expired meanwhile', () => Promise.resolve(null), AGENT_LOCKED],
    ['that cannot be read', () => Promise.reject(new Error('no answer')), AGENT_LOCKED],
    ['by a person', () => Promise.resolve('popup' as const), GOES_ON],
  ])('a kept request %s, ticked, with and without limits', async (_, transportOf, reply) => {
    for (const policy of [POLICY, undefined]) {
      const { wires } = await harness({ policy, storedLedger: 'corrupt', transportOf });
      const request = booking({ requestId: 'kept', isTicked: true });
      expect(await answerCat21SpendRequest(request, OWN_PAGE, wires)).toEqual(reply);
      expect(wires.transportOf).toHaveBeenCalledWith('kept');
    }
  });

  it('the kept request is read in the step that would book', async () => {
    let kept: 'popup' | null = 'popup';
    const { wires, ledger } = await harness({
      policy: POLICY,
      storedLedger: 'corrupt',
      transportOf: () => Promise.resolve(kept),
    });
    // Another question stands before it in the ledger's order.
    const before = ledger.spentToday(ACCOUNT_ID).catch(() => {
      kept = null;
    });
    const reply = answerCat21SpendRequest(
      booking({ requestId: 'kept', isTicked: true }),
      OWN_PAGE,
      wires
    );
    await before;
    expect(await reply).toEqual(AGENT_LOCKED);
  });

  it('the limit per action still refuses, ticked too', async () => {
    const { wires } = await harness({
      policy: { ...POLICY, maxSpendPerActionSats: 19_999 },
      storedLedger: 'corrupt',
    });
    expect(await answerCat21SpendRequest(booking({ isTicked: true }), OWN_PAGE, wires)).toEqual({
      ok: false,
      reason: 'spend-above-action-cap',
    });
  });

  it('the tick changes nothing while the ledger is sound', async () => {
    const { wires, ledger } = await harness({ policy: POLICY });
    await ledger.book(ACCOUNT_ID, 80_001);
    expect(await answerCat21SpendRequest(booking({ isTicked: true }), OWN_PAGE, wires)).toEqual({
      ok: false,
      reason: 'spend-above-daily-cap',
    });
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(80_001);
  });

  it('without a stored mark an agent is locked and the person goes on', async () => {
    const { wires } = await harness({
      policy: POLICY,
      storedLedger: 'corrupt',
      isFull: true,
      transportOf: () => Promise.resolve('mcp-nmh'),
    });
    const byAgent = booking({ requestId: 'kept', isTicked: true });
    expect(await answerCat21SpendRequest(byAgent, OWN_PAGE, wires)).toEqual({
      ...AGENT_LOCKED,
      opensAt: { atLeast: OPENS },
    });
    expect(await answerCat21SpendRequest(booking({ isTicked: true }), OWN_PAGE, wires)).toEqual(
      GOES_ON
    );
  });

  it('what a person spent in the last moment of the lock lies on the day before the new ledger', async () => {
    const { wires, ledger, clock, store } = await harness({
      policy: POLICY,
      storedLedger: 'corrupt',
    });
    await answerCat21SpendRequest(booking(), OWN_PAGE, wires);
    clock.now = new Date(OPENS - 1);
    expect(await answerCat21SpendRequest(booking({ isTicked: true }), OWN_PAGE, wires)).toEqual(
      GOES_ON
    );
    clock.now = new Date(OPENS);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
    expect(store.get(SPEND_LEDGER_KEY)).toEqual({ carriedOver: true, accounts: {} });
    expect(await answerCat21SpendRequest(booking(), OWN_PAGE, wires)).toEqual(GOES_ON);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(20_000);
  });

  it.each([
    ['with limits and the tick', POLICY],
    ['without limits', undefined],
  ])('a person %s, while storage does not answer: refused, nothing booked', async (_, policy) => {
    const { wires, store, failing } = await harness({ policy, storedLedger: 'corrupt' });
    failing.reads = 1;
    expect(await answerCat21SpendRequest(booking({ isTicked: true }), OWN_PAGE, wires)).toEqual({
      ok: false,
      reason: 'read-failed',
    });
    expect([...store]).toEqual([[SPEND_LEDGER_KEY, 'corrupt']]);
  });

  it.each([
    ['a person with the tick', null],
    ['an agent', 'kept'],
  ])('%s, while the new ledger is not stored: refused, then booked', async (_, requestId) => {
    const { wires, ledger, clock, failing } = await harness({
      policy: POLICY,
      storedLedger: 'corrupt',
      transportOf: () => Promise.resolve('mcp-nmh'),
    });
    await answerCat21SpendRequest(booking(), OWN_PAGE, wires);
    clock.now = new Date(OPENS);
    failing.writes = 1;
    const request = booking({ requestId, isTicked: requestId === null });
    expect(await answerCat21SpendRequest(request, OWN_PAGE, wires)).toEqual({
      ok: false,
      reason: 'persist-failed',
    });
    expect(await answerCat21SpendRequest(request, OWN_PAGE, wires)).toEqual(GOES_ON);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(20_000);
  });
});

describe('a spend that waits behind a save of tighter limits meets the tighter ones', () => {
  const LIMITS = { ...POLICY, enabled: true };
  const TIGHTER = { ...LIMITS, maxSpendPerActionSats: 10_000 };

  /** Limits and ledger in one turn, as in the service worker. */
  async function saving() {
    const { local, session, chromeStorage } = browserStorage({
      local: {
        [AGENT_LIMITS_KEY]: { accounts: { [ACCOUNT_ID]: LIMITS }, toCheck: [], of: 'first' },
        [AGENT_LIMITS_MOVED_KEY]: 'first',
      },
    });
    const oneAtATime = createOneAtATime();
    const limits = createAgentLimits({
      local: chromeStorage.local,
      session: chromeStorage.session,
      oneAtATime,
      accountsWithSpend: () => Promise.resolve([]),
    });
    const { wires, ledger } = await harness({
      oneAtATime,
      readLimits: accountId => limits.readFor(accountId),
    });
    expect(await limits.readFor(ACCOUNT_ID)).toEqual(LIMITS);
    const isWriting = Promise.withResolvers<void>();
    const isStored = Promise.withResolvers<void>();
    local.before.set('set', () => {
      isWriting.resolve();
      return isStored.promise;
    });
    const saved = limits.save(ACCOUNT_ID, TIGHTER, LIMITS);
    await isWriting.promise;
    // Until the write lands the limits before it count.
    expect(await limits.readFor(ACCOUNT_ID)).toEqual(LIMITS);
    expect(session.writes).toEqual([]);
    return { wires, ledger, saved, limits, store: () => isStored.resolve() };
  }

  it('by hand', async () => {
    const { wires, ledger, saved, store } = await saving();
    const bookings = vi.spyOn(ledger, 'bookIfAllowed');
    const booking = answerCat21SpendRequest({ ...BOOK, psbtHex: manualSendHex() }, OWN_PAGE, wires);
    await vi.waitFor(() => expect(bookings).toHaveBeenCalledTimes(1));
    store();
    expect(await saved).toEqual({ outcome: 'stored' });
    expect(await booking).toEqual({ ok: false, reason: 'spend-above-action-cap' });
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('by an agent, whose call began with the limits before', async () => {
    const { wires, ledger, saved, limits, store } = await saving();
    const bookings = vi.spyOn(ledger, 'bookIfAllowed');
    const signer = wires.signerFor(
      { accountId: ACCOUNT_ID, network: 'mainnet' },
      async () => {
        const now = await limits.readFor(ACCOUNT_ID);
        return typeof now === 'string' ? undefined : now;
      },
      LIMITS
    );
    const signing = signer
      .signSilently(hex.decode(manualSendHex()), 'all', { kind: 'no-cat' })
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(bookings).toHaveBeenCalledTimes(1));
    store();
    expect(await saved).toEqual({ outcome: 'stored' });
    expect(await signing).toEqual(new SignerError('policy-changed'));
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });
});

describe('isCat21SpendRequest', () => {
  it('recognises the three questions and nothing else', () => {
    expect(isCat21SpendRequest({ ...BOOK, psbtHex: '00' })).toBe(true);
    expect(
      isCat21SpendRequest({ source: 'cat21-spend', kind: 'spent-today', accountId: ACCOUNT_ID })
    ).toBe(true);
    const inUse = { source: 'cat21-spend', kind: 'in-use', accountId: ACCOUNT_ID };
    expect(isCat21SpendRequest({ ...inUse, networkId: 'mainnet' })).toBe(true);
    expect(isCat21SpendRequest(inUse)).toBe(false);
    expect(isCat21SpendRequest({ ...BOOK, psbtHex: '00', networkId: undefined })).toBe(false);
    expect(isCat21SpendRequest({ ...BOOK, requestId: undefined })).toBe(false);
    expect(isCat21SpendRequest({ ...BOOK, isTicked: undefined })).toBe(false);
    expect(isCat21SpendRequest({ ...BOOK, kind: 'book-anything' })).toBe(false);
    expect(isCat21SpendRequest({ ...BOOK, inputIndexes: ['0'] })).toBe(false);
    expect(isCat21SpendRequest({ source: 'cat21-result-bus' })).toBe(false);
  });
});

function portFrom(sender: unknown) {
  const listeners: ((message: unknown) => void)[] = [];
  return {
    sender,
    postMessage: vi.fn(),
    onMessage: { addListener: (l: (message: unknown) => void) => listeners.push(l) },
    ask: (message: unknown) => listeners.forEach(l => l(message)),
  };
}

async function settled() {
  for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0));
}

describe('answerCat21SpendPort: the service worker answers on the spend port', () => {
  it("answers the question with the port's sender, over that port", async () => {
    const { wires, ledger } = await harness();
    await ledger.book(ACCOUNT_ID, 4_000);
    const port = portFrom(OWN_PAGE);
    answerCat21SpendPort(port, wires);
    port.ask({ source: 'cat21-spend', kind: 'spent-today', accountId: ACCOUNT_ID });
    await settled();
    expect(port.postMessage).toHaveBeenCalledWith({ ok: true, sats: 4_000 });
  });

  it("refuses another sender's port", async () => {
    const { wires } = await harness();
    const port = portFrom({ id: 'own', url: 'https://example.com/', tab: {} });
    answerCat21SpendPort(port, wires);
    port.ask({ source: 'cat21-spend', kind: 'spent-today', accountId: ACCOUNT_ID });
    await settled();
    expect(port.postMessage).toHaveBeenCalledWith({ ok: false, reason: 'sender-refused' });
  });

  it('refuses a request of another shape instead of leaving the page waiting', async () => {
    const { wires } = await harness();
    const port = portFrom(OWN_PAGE);
    answerCat21SpendPort(port, wires);
    port.ask({ source: 'cat21-spend', kind: 'book-anything' });
    await settled();
    expect(port.postMessage).toHaveBeenCalledWith({ ok: false, reason: 'invalid-request' });
  });

  it('refuses while the stored state is not read, and does not say there is no account', async () => {
    const { wires, ledger } = await harness();
    async function answers() {
      return [
        await answerCat21SpendRequest(BOOK, OWN_PAGE, wires),
        await answerCat21SpendRequest(
          { source: 'cat21-spend', kind: 'spent-today', accountId: ACCOUNT_ID },
          OWN_PAGE,
          wires
        ),
      ];
    }
    const refused = { ok: false, reason: 'storage-failed' };
    for (const [name, root] of await unreadableRoots()) {
      wires.readRoot.mockImplementation(() => Promise.resolve<any>(root));
      expect(await answers(), name).toEqual([refused, refused]);
    }
    wires.readRoot.mockImplementation(() => Promise.reject(new Error('IO error')));
    expect(await answers()).toEqual([refused, refused]);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('answers a failure underneath as a refusal', async () => {
    const { wires } = await harness();
    const port = portFrom(OWN_PAGE);
    answerCat21SpendPort(port, {
      ...wires,
      isOwnPage: () => {
        throw new Error('boom');
      },
    });
    port.ask({ source: 'cat21-spend', kind: 'spent-today', accountId: ACCOUNT_ID });
    await settled();
    expect(port.postMessage).toHaveBeenCalledWith({ ok: false, reason: 'spend-ledger-failed' });
  });

  it('a page that closed meanwhile gets no answer and breaks nothing', async () => {
    const { wires } = await harness();
    const port = portFrom(OWN_PAGE);
    port.postMessage.mockImplementation(() => {
      throw new Error('Attempting to use a disconnected port object');
    });
    answerCat21SpendPort(port, wires);
    port.ask({ source: 'cat21-spend', kind: 'spent-today', accountId: ACCOUNT_ID });
    await settled();
    expect(port.postMessage).toHaveBeenCalledTimes(1);
  });
});
