import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import {
  BIP84_FIRST_ADDRESS,
  BIP84_SECOND_ADDRESS,
  BIP86_FIRST_ADDRESS,
  FINGERPRINT,
  MNEMONIC,
  areas,
  storedRoot,
} from '@tests/unit/key-access-fixtures';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import { deriveTaprootAccount } from '@leather.io/bitcoin';
import { deriveRootKeychainFromMnemonicSync } from '@leather.io/crypto';

import { type Cat21SpendRequest, isCat21SpendRequest } from '@shared/cat21-spend-messages';
import type { CoinAddresses } from '@shared/cat21/coin-addresses';
import type { SpendOutcome } from '@shared/cat21/spent-outpoints';

import { type ExpectedAccount, createBackgroundSigner, keyAccessOn } from './background-signer';
import { answerCat21SpendPort, answerCat21SpendRequest } from './manual-spend-booking';
import { createSpendLedger } from './spend-ledger';

vi.mock('@stacks/encryption', async importOriginal =>
  (await import('@tests/unit/key-stretching-once')).decryptingOnce(importOriginal)
);
vi.mock('@scure/bip39', async importOriginal =>
  (await import('@tests/unit/key-stretching-once')).seedingOnce(importOriginal)
);

const ACCOUNT_ID = `${FINGERPRINT}:0`;
const OWN_PAGE = { id: 'own', url: 'chrome-extension://own/popup.html' };
const POLICY: AgentPolicy = {
  enabled: false,
  maxSpendPerActionSats: 50_000,
  dailyCapSats: 100_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 1_000,
  allowedCounterparties: [],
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

async function harness(opts: { policy?: unknown; walletType?: 'software' | 'ledger' } = {}) {
  const root = {
    ...(await storedRoot({ walletType: opts.walletType })),
    agentPolicy: {
      policies: opts.policy === undefined ? {} : { [ACCOUNT_ID]: opts.policy },
      spentToday: {},
    },
  };
  const keyAccess = keyAccessOn(areas(root));
  const store = new Map<string, unknown>();
  const ledger = createSpendLedger({
    local: {
      get: (key: string) => Promise.resolve(store.has(key) ? { [key]: store.get(key) } : {}),
      set: (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
        return Promise.resolve();
      },
    },
    now: () => new Date('2026-12-13T12:00:00Z'),
  });
  const wires = {
    isOwnPage: (sender: unknown) => sender === OWN_PAGE,
    readRoot: vi.fn(() => Promise.resolve(root)),
    signerFor: (
      expected: ExpectedAccount,
      readPolicy: () => Promise<AgentPolicy | undefined>,
      checkedPolicy: AgentPolicy | null,
      coinAddresses: () => CoinAddresses
    ) =>
      createBackgroundSigner({
        keyAccess,
        ledger,
        expected: () => expected,
        policy: () => readPolicy(),
        checkedPolicy,
        coinAddresses,
        // Every coin is a spent one: a manual booking does not ask.
        spentAmong: outpoints => Promise.resolve(new Map(outpoints.map(o => [o, 'sent'] as const))),
        now: () => Date.parse('2026-12-13T12:00:00Z'),
      }),
    spentToday: (id: string) => ledger.spentToday(id),
    noteSpend: vi.fn(() => Promise.resolve(true)),
    spentSince: vi.fn(
      (_outpoint: string, _since: number): Promise<SpendOutcome | null> => Promise.resolve(null)
    ),
  };
  return { wires, ledger };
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
  psbtHex: '',
  inputIndexes: 'all',
  // The coin `manualSendHex` spends, where the popup's scan found it.
  coinAddresses: { [`${'07'.repeat(32)}:0`]: BIP84_FIRST_ADDRESS },
  account: POPUP_ACCOUNT,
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
    ).toEqual({ ok: false, reason: 'over-limit' });
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it("refuses a coin the popup's scan found at another address, nothing booked", async () => {
    const { wires, ledger } = await harness({ policy: POLICY });
    const request = {
      ...BOOK,
      psbtHex: manualSendHex(),
      coinAddresses: { [`${'07'.repeat(32)}:0`]: BIP84_SECOND_ADDRESS },
    };
    expect(await answerCat21SpendRequest(request, OWN_PAGE, wires)).toEqual({
      ok: false,
      reason: 'coin-not-at-payment-address',
    });
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it("keeps a transaction's coins from the agent when a page of ours says it went out", async () => {
    const { wires, ledger } = await harness();
    const outpoints = [`${'07'.repeat(32)}:0`];
    const spent: Cat21SpendRequest = {
      source: 'cat21-spend',
      kind: 'coins-spent',
      attemptId: 'one',
      outcome: 'unclear',
      outpoints,
    };
    expect(await answerCat21SpendRequest(spent, OWN_PAGE, wires)).toEqual({ ok: true, sats: 0 });
    expect(wires.noteSpend.mock.calls).toEqual([[{ id: 'one', outpoints }, 'unclear']]);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);

    const website = { id: 'own', url: 'https://example.com/', tab: {} };
    expect(await answerCat21SpendRequest(spent, website, wires)).toEqual({
      ok: false,
      reason: 'sender-refused',
    });
    expect(wires.noteSpend).toHaveBeenCalledTimes(1);

    wires.noteSpend.mockResolvedValueOnce(false);
    expect(await answerCat21SpendRequest(spent, OWN_PAGE, wires)).toEqual({
      ok: false,
      reason: 'spent-coins-unreadable',
    });
  });

  it("says whether a broadcast spent a cat's coin, to its own pages only", async () => {
    const { wires, ledger } = await harness();
    const outpoint = `${'07'.repeat(32)}:0`;
    const asked: Cat21SpendRequest = {
      source: 'cat21-spend',
      kind: 'coin-state',
      outpoint,
      since: 1_000,
    };
    expect(await answerCat21SpendRequest(asked, OWN_PAGE, wires)).toEqual({ ok: true, sats: 0 });
    expect(wires.spentSince.mock.calls).toEqual([[outpoint, 1_000]]);
    const refusals: [SpendOutcome, string][] = [
      ['sent', 'coin-already-spent'],
      ['unclear', 'coin-maybe-spent'],
    ];
    for (const [outcome, reason] of refusals) {
      wires.spentSince.mockResolvedValueOnce(outcome);
      expect(await answerCat21SpendRequest(asked, OWN_PAGE, wires)).toEqual({ ok: false, reason });
    }
    wires.spentSince.mockRejectedValueOnce(new Error('storage is gone'));
    expect(await answerCat21SpendRequest(asked, OWN_PAGE, wires)).toEqual({
      ok: false,
      reason: 'spent-coins-unreadable',
    });
    expect(wires.spentSince).toHaveBeenCalledTimes(4);
    const website = { id: 'own', url: 'https://example.com/', tab: {} };
    expect(await answerCat21SpendRequest(asked, website, wires)).toEqual({
      ok: false,
      reason: 'sender-refused',
    });
    expect(wires.spentSince).toHaveBeenCalledTimes(4);
    expect(await ledger.spentToday(ACCOUNT_ID)).toBe(0);
  });

  it('reads a question about a coin only with an outpoint and a time', () => {
    const asked = { source: 'cat21-spend', kind: 'coin-state' };
    const outpoint = `${'07'.repeat(32)}:0`;
    expect(isCat21SpendRequest({ ...asked, outpoint, since: 1_000 })).toBe(true);
    expect(isCat21SpendRequest({ ...asked, outpoint })).toBe(false);
    expect(isCat21SpendRequest({ ...asked, outpoint, since: Number.NaN })).toBe(false);
    expect(isCat21SpendRequest({ ...asked, outpoint: '07', since: 1_000 })).toBe(false);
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

  it('refuses bytes that are no hex', async () => {
    const { wires } = await harness();
    expect(await answerCat21SpendRequest({ ...BOOK, psbtHex: 'zz' }, OWN_PAGE, wires)).toEqual({
      ok: false,
      reason: 'invalid-psbt',
    });
  });
});

describe('isCat21SpendRequest', () => {
  it('recognises the two questions and nothing else', () => {
    expect(isCat21SpendRequest({ ...BOOK, psbtHex: '00' })).toBe(true);
    expect(
      isCat21SpendRequest({ source: 'cat21-spend', kind: 'spent-today', accountId: ACCOUNT_ID })
    ).toBe(true);
    expect(isCat21SpendRequest({ ...BOOK, kind: 'book-anything' })).toBe(false);
    expect(isCat21SpendRequest({ ...BOOK, inputIndexes: ['0'] })).toBe(false);
    expect(isCat21SpendRequest({ source: 'cat21-result-bus' })).toBe(false);
  });

  it("takes the popup's word of spent coins only with an outcome and well-formed outpoints", () => {
    const coin = `${'07'.repeat(32)}:0`;
    const spent = {
      source: 'cat21-spend',
      kind: 'coins-spent',
      attemptId: 'one',
      outcome: 'sent',
    };
    expect(isCat21SpendRequest({ ...spent, outpoints: [coin] })).toBe(true);
    expect(isCat21SpendRequest({ ...spent, outcome: 'unclear', outpoints: [coin] })).toBe(true);
    expect(isCat21SpendRequest({ ...spent, outcome: 'refused', outpoints: [coin] })).toBe(true);
    expect(isCat21SpendRequest({ ...spent, outcome: 'gone', outpoints: [coin] })).toBe(false);
    expect(isCat21SpendRequest({ ...spent, attemptId: '', outpoints: [coin] })).toBe(false);
    expect(isCat21SpendRequest({ ...spent, attemptId: 7, outpoints: [coin] })).toBe(false);
    for (const outpoints of [
      undefined,
      [],
      coin,
      [coin, 7],
      [`${'07'.repeat(31)}:0`],
      [`${'0A'.repeat(32)}:0`],
      [`${'07'.repeat(32)}:-1`],
      [`${'07'.repeat(32)}:01`],
      ['07'.repeat(32)],
    ]) {
      expect(isCat21SpendRequest({ ...spent, outpoints })).toBe(false);
    }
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
