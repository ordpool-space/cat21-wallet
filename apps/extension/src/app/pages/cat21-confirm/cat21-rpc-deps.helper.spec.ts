import {
  type AgentActionKind,
  BroadcastNotSentError,
  BroadcastOutcomeUnknownError,
  parseCatId,
} from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import {
  broadcastViaBitcoinApi,
  catFundingCoins,
  classifyOutpointVerdict,
  stripCat21Prefix,
  toBidNetwork,
  toNetworkLabel,
} from './cat21-rpc-deps.helper';

/**
 * `classifyOutpointVerdict` is the funding guard's decision boundary: it maps an
 * ord classification to a `{ verdict, assets }` classification / REJECT. In
 * autonomous (Path 3) mode the verdict decides whether an asset-bearing or
 * unclassifiable coin can be auto-spent for fees with no prompt; the assets are
 * what let the manual notice name WHICH asset. So every branch is money-path.
 * The regtest e2e proves the clean/has-assets paths end to end but always
 * against a fully-indexed ord, so the reject-on-unindexed branch (the one that
 * stops a lagging / reorged ord from reading an asset coin as clean) has no
 * on-chain coverage. These pin it.
 */
type OrdClassification = Parameters<typeof classifyOutpointVerdict>[1];
function classification(over: Partial<OrdClassification> = {}): OrdClassification {
  // Defaults to a fully-indexed, empty (clean) coin.
  return {
    outpoint: 'abc:0',
    indexed: true,
    clean: true,
    rarityChecked: true,
    inscriptionIds: [],
    runes: null,
    catIds: [],
    cats: [],
    catSat: null,
    rareSat: null,
    rareSats: [],
    ...over,
  };
}

describe('classifyOutpointVerdict', () => {
  it('rejects an unindexed output (ord "no answer" is not clean)', () => {
    // Disabling the `!indexed` guard makes this return has-assets instead of
    // throwing: the money-path regression the branch exists to stop.
    expect(() =>
      classifyOutpointVerdict('abc:0', classification({ indexed: false, clean: false }))
    ).toThrow(/has not indexed/);
  });

  it('names what a partly indexed output carries and marks the rest unknown (incomplete)', () => {
    // An ord without a rune index (`runes: null`) is not indexed for this
    // output, yet named an inscription: the coin is has-assets, never clean,
    // and `incomplete` keeps it from counting as named (the SDK's scanner rule).
    const inscriptionId = 'dead'.repeat(16) + 'i0';
    const verdict = classifyOutpointVerdict(
      'abc:0',
      classification({ indexed: false, clean: false, inscriptionIds: [inscriptionId] })
    );
    expect(verdict).toMatchObject({
      verdict: 'has-assets',
      assets: { inscriptionIds: [inscriptionId], incomplete: true },
    });
  });

  it('rejects an indexed output whose rare-sat check was skipped and that showed nothing else', () => {
    // A skipped check is an unknown rarity, not a common one: the content is
    // unknown, as the SDK's scanner answers it (scan-failed).
    expect(() =>
      classifyOutpointVerdict(
        'abc:0',
        classification({ indexed: true, clean: false, rarityChecked: false })
      )
    ).toThrow(/rarity is unknown/);
  });

  it('rejects an unindexed output even if the empty read looks clean', () => {
    // Defensive: `indexed` is checked before `clean`, so a bogus
    // {indexed:false, clean:true} still rejects rather than passing as clean.
    expect(() =>
      classifyOutpointVerdict('abc:0', classification({ indexed: false, clean: true }))
    ).toThrow(/has not indexed/);
  });

  it('classifies an indexed coin carrying no assets as a clean verdict with empty assets', () => {
    expect(classifyOutpointVerdict('abc:0', classification({ clean: true }))).toEqual({
      verdict: 'clean',
      assets: {
        inscriptionIds: [],
        runeNames: [],
        catIds: [],
        cats: [],
        catSat: null,
        rareSat: null,
        runeBalances: null,
        rareSats: [],
        incomplete: false,
      },
    });
  });

  it('classifies a dirty coin as has-assets AND NAMES each asset (id / rune name / cat / rare sat)', () => {
    // The notice renders from these names, so a count would lose the property.
    // `runeNames` are the KEYS of ord's runes map (ord's spelling, spacers).
    const rareSat = { sat: '1000000', block: 5, rarity: 'uncommon' as const };
    const rareSats = [{ sat: '1000000', offset: 0, block: 5, kind: 'uncommon' as const }];
    expect(
      classifyOutpointVerdict(
        'abc:0',
        classification({
          clean: false,
          inscriptionIds: ['dead'.repeat(16) + 'i0'],
          // ord's balance object, as /output/<outpoint> serialises it.
          runes: { 'UNCOMMON•GOODS': { amount: 100_050, divisibility: 2, symbol: '⧉' } },
          catIds: [parseCatId('cafe'.repeat(16))],
          cats: [{ catId: parseCatId('cafe'.repeat(16)), number: 2121 }],
          catSat: 1_234_567_890,
          rareSat,
          rareSats,
        })
      )
    ).toEqual({
      verdict: 'has-assets',
      assets: {
        inscriptionIds: ['dead'.repeat(16) + 'i0'],
        runeNames: ['UNCOMMON•GOODS'],
        catIds: [parseCatId('cafe'.repeat(16))],
        cats: [{ catId: parseCatId('cafe'.repeat(16)), number: 2121 }],
        catSat: 1_234_567_890,
        rareSat,
        // The balances ride along, so the card and the notice show the amount.
        runeBalances: { 'UNCOMMON•GOODS': { amount: '100050', divisibility: 2, symbol: '⧉' } },
        // Every rare sat on the coin, one line each on the card.
        rareSats,
        incomplete: false,
      },
    });
  });

  it('carries each cat with its number, so the notice can say "Cat #N"', () => {
    // The SDK's classifyOutpoint looks the numbers up; this mapping is the only
    // way they reach the funding notice. A number the lookup could not resolve
    // travels as null, and the notice then names the cat by its id.
    const resolved = { catId: parseCatId('cafe'.repeat(16)), number: 2121 };
    const unresolved = { catId: parseCatId('beef'.repeat(16)), number: null };
    const result = classifyOutpointVerdict(
      'abc:0',
      classification({
        clean: false,
        catIds: [resolved.catId, unresolved.catId],
        cats: [resolved, unresolved],
      })
    );
    expect(result).toMatchObject({ assets: { cats: [resolved, unresolved] } });
  });
});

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

describe('catFundingCoins', () => {
  function owned(txidChar: string, value: number) {
    return { txid: txidChar.repeat(64), vout: 0, value, address: 'bc1q', path: '', keyOrigin: '' };
  }
  const plain = owned('1', 10_000);
  const cat = owned('2', 546);
  const catBeingSpent = owned('3', 546);
  const subDustCat = owned('4', 100);

  it('funds a cat action from `available` plus the cat-bearing coins, so the scan can name a cat', () => {
    expect(
      catFundingCoins({ available: [plain], protected: [cat], outbound: [], dust: [] })
    ).toEqual([
      { txid: plain.txid, vout: 0, value: 10_000 },
      { txid: cat.txid, vout: 0, value: 546 },
    ]);
  });

  it('leaves out a cat-bearing coin a pending transaction spends or that is dust', () => {
    expect(
      catFundingCoins({
        available: [plain],
        protected: [cat, catBeingSpent, subDustCat],
        outbound: [catBeingSpent],
        dust: [subDustCat],
      })
    ).toEqual([
      { txid: plain.txid, vout: 0, value: 10_000 },
      { txid: cat.txid, vout: 0, value: 546 },
    ]);
  });
});
