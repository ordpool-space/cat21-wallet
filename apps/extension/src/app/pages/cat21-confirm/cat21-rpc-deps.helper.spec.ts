import {
  type AgentActionKind,
  BroadcastNotSentError,
  BroadcastOutcomeUnknownError,
} from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import { type UtxoTotals, emptyUtxos } from '@leather.io/services';

import {
  broadcastViaBitcoinApi,
  catFunding,
  stripCat21Prefix,
  toBidNetwork,
  toNetworkLabel,
} from './cat21-rpc-deps.helper';

/**
 * `stripCat21Prefix` is the single seam that translates the agent-policy's
 * `cat21_*` operation allowlist into the bare operation names the SDK structural
 * gate enforces. It is security-adjacent: in autonomous (Path 3) mode this list
 * is what the gate checks before signing without a prompt, so a mis-mapping here
 * would silently widen or narrow what a bot may do. These tests pin the exact
 * mapping and the undefined-vs-empty contract the gateConfig spread relies on.
 */
describe('stripCat21Prefix', () => {
  it('maps every cat21_ operation kind to its bare SDK gate name', () => {
    const source: AgentActionKind[] = [
      'cat21_mint',
      'cat21_transfer',
      'cat21_create_ask',
      'cat21_accept_bid',
    ];

    expect(stripCat21Prefix(source)).toEqual(['mint', 'transfer', 'create_ask', 'accept_bid']);
  });

  it('preserves the caller order and multi-underscore names (create_ask, accept_bid)', () => {
    // Only the leading "cat21_" is stripped; the internal underscore stays.
    expect(stripCat21Prefix(['cat21_accept_bid', 'cat21_mint'])).toEqual(['accept_bid', 'mint']);
  });

  it('returns undefined (not []) for an undefined source so gateConfig omits the key', () => {
    expect(stripCat21Prefix(undefined)).toBeUndefined();
  });

  it('returns undefined (not []) for an empty source', () => {
    expect(stripCat21Prefix([])).toBeUndefined();
  });

  it('maps a single-operation allowlist to exactly that one operation', () => {
    // A bot restricted to buying must not have that list widened by the mapping.
    expect(stripCat21Prefix(['cat21_accept_bid'])).toEqual(['accept_bid']);
  });
});

describe('toNetworkLabel', () => {
  it('passes mainnet and regtest through, everything else is testnet', () => {
    expect(toNetworkLabel('mainnet')).toBe('mainnet');
    expect(toNetworkLabel('regtest')).toBe('regtest');
    expect(toNetworkLabel('testnet')).toBe('testnet');
    expect(toNetworkLabel('signet')).toBe('testnet');
    expect(toNetworkLabel('anything')).toBe('testnet');
  });
});

describe('toBidNetwork', () => {
  it('maps mainnet and regtest through, everything else to testnet3', () => {
    expect(toBidNetwork('mainnet')).toBe('mainnet');
    expect(toBidNetwork('regtest')).toBe('regtest');
    // Note the target differs from toNetworkLabel: the bid DTO enum uses testnet3.
    expect(toBidNetwork('testnet')).toBe('testnet3');
    expect(toBidNetwork('signet')).toBe('testnet3');
  });
});

/**
 * The CAT-21 broadcast port's reading of the bitcoin API's answer
 * (`useCat21RpcDeps` → the core's `BroadcastPort`). Load-bearing seam: the service maps a
 * `BroadcastNotSentError` to the agent's `broadcastNotSent` facts only if this
 * reading lets it through.
 */
describe('broadcastViaBitcoinApi', () => {
  it('returns the txid of an accepted broadcast, sent through the bitcoin API', async () => {
    const post = vi.fn(() => Promise.resolve(new Response('b'.repeat(64))));
    await expect(broadcastViaBitcoinApi(post)('hex')).resolves.toEqual({
      txid: 'b'.repeat(64),
      channel: 'mempool',
    });
    expect(post).toHaveBeenCalledWith('hex');
  });

  it('lets a busy API through as BroadcastNotSentError, sent once', async () => {
    const post = vi.fn(() =>
      Promise.resolve(
        new Response('busy, retry shortly', { status: 503, headers: { 'Retry-After': '7' } })
      )
    );
    const error = await broadcastViaBitcoinApi(post)('hex').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BroadcastNotSentError);
    expect(error instanceof BroadcastNotSentError ? error.retryAfterSeconds : null).toBe(7);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('hex');
  });

  it('reads a refusal of the node as not sent, sent once', async () => {
    const post = vi.fn(() =>
      Promise.resolve(
        new Response('sendrawtransaction RPC error: {"code":-26,"message":"tx-size"}', {
          status: 400,
        })
      )
    );
    const error = await broadcastViaBitcoinApi(post)('hex').catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect(error).not.toBeInstanceOf(BroadcastNotSentError);
    expect(error instanceof Error ? error.message : '').toMatch(/broadcast HTTP 400.*tx-size/);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('reads a failed request as one the node may have taken', async () => {
    const error = await broadcastViaBitcoinApi(() =>
      Promise.reject(new TypeError('Failed to fetch'))
    )('hex').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BroadcastOutcomeUnknownError);
  });
});

// BIP84's first two receive addresses (the BIP's test vectors).
const PAYMENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const RECEIVE_1 = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';

describe('catFunding: the coins a cat action is paid with', () => {
  /** The coins of a set with these buckets; the others stay empty. */
  function catFundingCoins(
    buckets: Pick<UtxoTotals, 'available' | 'protected' | 'outbound' | 'dust'>,
    paymentAddress: string
  ) {
    return catFunding({ ...emptyUtxos, ...buckets }, paymentAddress).coins;
  }

  function owned(txidChar: string, value: number) {
    return { txid: txidChar.repeat(64), vout: 0, value, address: PAYMENT, path: '', keyOrigin: '' };
  }
  const plain = owned('1', 10_000);
  const cat = owned('2', 546);
  const catBeingSpent = owned('3', 546);
  const subDustCat = owned('4', 100);

  it('funds a cat action from `available` plus the cat-bearing coins, so the scan can name a cat', () => {
    expect(
      catFundingCoins({ available: [plain], protected: [cat], outbound: [], dust: [] }, PAYMENT)
    ).toEqual([
      { txid: plain.txid, vout: 0, value: 10_000 },
      { txid: cat.txid, vout: 0, value: 546 },
    ]);
  });

  it('leaves out a cat-bearing coin a pending transaction spends or that is dust', () => {
    expect(
      catFundingCoins(
        {
          available: [plain],
          protected: [cat, catBeingSpent, subDustCat],
          outbound: [catBeingSpent],
          dust: [subDustCat],
        },
        PAYMENT
      )
    ).toEqual([
      { txid: plain.txid, vout: 0, value: 10_000 },
      { txid: cat.txid, vout: 0, value: 546 },
    ]);
  });

  it('keeps to the payment address, free and held-back coins alike', () => {
    const elsewhere = { ...owned('5', 20_000), address: RECEIVE_1 };
    const catElsewhere = { ...owned('6', 546), address: RECEIVE_1 };
    expect(
      catFundingCoins(
        {
          available: [elsewhere, plain],
          protected: [cat, catElsewhere],
          outbound: [],
          dust: [],
        },
        PAYMENT
      ).map(coin => coin.txid)
    ).toEqual([plain.txid, cat.txid]);
  });

  it('takes no coin without an address it can read, nor for an empty payment address', () => {
    const unread = { ...owned('7', 20_000), address: '' };
    const totals = { available: [unread], protected: [], outbound: [], dust: [] };
    expect(catFundingCoins(totals, PAYMENT)).toEqual([]);
    expect(catFundingCoins(totals, '')).toEqual([]);
  });
});
