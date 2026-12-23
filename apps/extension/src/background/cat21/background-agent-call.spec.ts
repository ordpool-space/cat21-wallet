import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { decryptMnemonic } from '@stacks/encryption';
import {
  BIP84_FIRST_ADDRESS,
  BIP84_SECOND_ADDRESS,
  BIP86_FIRST_ADDRESS,
  FINGERPRINT,
  areas,
  storedRoot,
} from '@tests/unit/key-access-fixtures';
import {
  type AgentActionKind,
  type AgentPolicy,
  BroadcastOutcomeUnknownError,
  type CatUtxoContent,
  parseCatId,
} from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Cat21OrdCat } from '@shared/cat21/cat21-ord-cats';
import { AGENT_OPERATION_KINDS } from '@shared/cat21/stored-agent-policy';

import { type AgentCallWires, runAutonomousCat21Call } from './background-agent-call';
import { type ExpectedAccount, createBackgroundSigner, keyAccessOn } from './background-signer';
import { ordContentPorts } from './cat21-deps-io';
import type { Cat21RpcDeps } from './cat21-rpc.service';
import { createSpendLedger } from './spend-ledger';
import type { Cat21Intent } from './types';

// The decryption key access runs, observed: the same function, a spy around it.
vi.mock('@stacks/encryption', async importOriginal => {
  const actual = await importOriginal<typeof import('@stacks/encryption')>();
  return { ...actual, decryptMnemonic: vi.fn(actual.decryptMnemonic) };
});

afterEach(() => {
  vi.mocked(decryptMnemonic).mockClear();
});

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
    assets: [{ kind: 'cat', catId: CAT_ID, number: 7, satpoint: `${outpoint}:0`, sat: 5_000 }],
    runeNames: [],
    runeBalances: null,
  };
}

async function harness(
  opts: {
    policy?: unknown;
    unlocked?: boolean;
    root?: Record<string, unknown>;
    broadcastOutcomeUnknown?: boolean;
    cat?: Cat21OrdCat;
  } = {}
) {
  const base = opts.root ?? (await storedRoot());
  const root = {
    ...base,
    agentPolicy: {
      policies: { [ACCOUNT_ID]: 'policy' in opts ? opts.policy : POLICY },
      spentToday: {},
    },
  };
  const keyAccess = keyAccessOn(areas(root, { unlocked: opts.unlocked }));
  const store = new Map<string, unknown>();
  const ledger = createSpendLedger({
    local: {
      get: (key: string) => Promise.resolve(store.has(key) ? { [key]: store.get(key) } : {}),
      set: (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
        return Promise.resolve();
      },
    },
    now: () => new Date('2026-12-12T12:00:00Z'),
  });
  const broadcast = vi.fn((rawHex: string) =>
    opts.broadcastOutcomeUnknown
      ? Promise.reject(new BroadcastOutcomeUnknownError('broadcast HTTP 502: bad gateway'))
      : Promise.resolve({
          txid: btc.Transaction.fromRaw(hex.decode(rawHex)).id,
          channel: 'mempool' as const,
        })
  );
  const postBid = vi.fn((_bid: Parameters<Cat21RpcDeps['postBid']>[0]) => Promise.resolve());
  const publishAsk = vi.fn((_ask: Parameters<Cat21RpcDeps['publishAsk']>[0]) => Promise.resolve());
  const sessionSigners: ((message: string) => Promise<string>)[] = [];
  const wires: AgentCallWires = {
    isUnlocked: () => keyAccess.isUnlocked(),
    readRoot: vi.fn(() => Promise.resolve(root)),
    signerFor: (expected: ExpectedAccount, readPolicy, checkedPolicy) =>
      createBackgroundSigner({
        keyAccess,
        ledger,
        expected: () => expected,
        policy: id => (id === expected.accountId ? readPolicy() : Promise.resolve(undefined)),
        checkedPolicy,
        now: () => Date.parse('2026-12-12T12:00:00Z'),
      }),
    spentToday: id => ledger.spentToday(id),
    fetchCat: vi.fn(() => Promise.resolve(opts.cat ?? CAT)),
    availableUtxos: vi.fn(() => Promise.resolve([FUNDING])),
    contentPorts: () => ({
      classifyOutpoint: () => Promise.resolve('clean' as const),
      catUtxoContent: {
        inspectCatUtxo: (outpoint: string) => Promise.resolve(onlyTheCat(outpoint)),
      },
    }),
    broadcaster: () => broadcast,
    bidPoster: () => postBid,
    askPublisher: signBip322 => {
      sessionSigners.push(signBip322);
      return publishAsk;
    },
  };
  /** Switches agent mode off in the stored policy, as the settings screen would. */
  function switchAgentModeOff() {
    root.agentPolicy.policies[ACCOUNT_ID] = { ...POLICY, enabled: false };
  }
  /** Stores another policy, as the settings screen would. */
  function storePolicy(policy: AgentPolicy) {
    root.agentPolicy.policies[ACCOUNT_ID] = policy;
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
    ['agent mode switched off', { ...POLICY, enabled: false }, 'no-policy'],
    ['a lower daily cap', { ...POLICY, dailyCapSats: 100_000 }, 'policy-changed'],
  ])('%s: posts nothing, the booking stays', async (_label, stored, reason) => {
    const sellerCat: Cat21OrdCat = { ...CAT, address: BIP84_SECOND_ADDRESS };
    const { wires, ledger, postBid, storePolicy } = await harness({ cat: sellerCat });
    const makeSigner = wires.signerFor;
    wires.signerFor = (expected, readPolicy, checkedPolicy) => {
      const signer = makeSigner(expected, readPolicy, checkedPolicy);
      return {
        ...signer,
        signBidInputs: async (psbt, inputIndexes) => {
          const signed = await signer.signBidInputs(psbt, inputIndexes);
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
      value: { reason: 'broadcast-failed', detail: `bid-post-failed: ${reason}` },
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
    expect(contentPorts).toHaveBeenCalledWith('mainnet');

    // On a test network the account's network goes through too, never a fixed one.
    const onTestnet = await harness({ root: await storedRoot({ networkId: 'testnet' }) });
    const testnetPorts = vi.fn(onTestnet.wires.contentPorts);
    onTestnet.wires.contentPorts = testnetPorts;
    await runAutonomousCat21Call(askCall, onTestnet.wires);
    expect(testnetPorts).toHaveBeenCalledWith('testnet');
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
    ['agent mode switched off', { ...POLICY, enabled: false }, 'no-policy'],
    ['a higher floor price', { ...POLICY, floorPriceSatsPerCat: 60_000 }, 'policy-changed'],
  ])('%s while the call runs: publishes nothing', async (_label, stored, reason) => {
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
      value: { reason: 'broadcast-failed', detail: `ask-publish-failed: ${reason}` },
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
