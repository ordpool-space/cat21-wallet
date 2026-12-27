import { describe, expect, it } from 'vitest';

import { NoServerError } from '@leather.io/models';

import { handleReadOnlyProbe, isReadOnlyProbeRequest } from './nmh-read-only-probes';

describe('isReadOnlyProbeRequest', () => {
  it.each([
    [{ type: 'list_cats', id: 'a' }, true],
    [{ type: 'wallet_status', id: 'b' }, true],
    [{ type: 'cat21_ord_status', id: 'c' }, true],
    [{ type: 'list_cats' }, false], // missing id
    [{ type: 'cat21_mint', id: 'd' }, false], // mutating type
    [{ id: 'e' }, false], // missing type
    [null, false],
    ['not-an-object', false],
  ])('classifies %j as %s', (input, expected) => {
    expect(isReadOnlyProbeRequest(input)).toBe(expected);
  });
});

describe('handleReadOnlyProbe', () => {
  it('list_cats happy path returns the cats array as the payload', async () => {
    const reply = await handleReadOnlyProbe(
      { type: 'list_cats', id: 'r1' },
      {
        listCatsAtActiveAccount: () => Promise.resolve(['abc123…i0', 'def456…i0']),
        readWalletStatus: () => {
          throw new Error('not called');
        },
        orderbookAsks: () => Promise.reject(new Error('not called')),
        orderbookBids: () => Promise.reject(new Error('not called')),
        readFeeRates: () => Promise.reject(new Error('not called')),
        readCat21OrdStatus: () => Promise.reject(new Error('not called')),
      }
    );
    expect(reply).toEqual({
      type: 'list_cats:result',
      payload: ['abc123…i0', 'def456…i0'],
    });
  });

  it('list_cats encodes a thrown error inline so the agent learns the probe failed (not silent empty)', async () => {
    const reply = await handleReadOnlyProbe(
      { type: 'list_cats', id: 'r1' },
      {
        listCatsAtActiveAccount: () => Promise.reject(new Error('cat21-ord offline')),
        readWalletStatus: () => {
          throw new Error('not called');
        },
        orderbookAsks: () => Promise.reject(new Error('not called')),
        orderbookBids: () => Promise.reject(new Error('not called')),
        readFeeRates: () => Promise.reject(new Error('not called')),
        readCat21OrdStatus: () => Promise.reject(new Error('not called')),
      }
    );
    expect(reply).toEqual({
      type: 'list_cats:result',
      payload: { error: 'cat21-ord offline' },
    });
  });

  it('wallet_status returns the snapshot the deps produce verbatim', async () => {
    const reply = await handleReadOnlyProbe(
      { type: 'wallet_status', id: 'r1' },
      {
        listCatsAtActiveAccount: () => Promise.reject(new Error('not called')),
        readWalletStatus: () =>
          Promise.resolve({
            network: 'mainnet',
            accountId: 'fp:0',
            agentMode: { enabled: true },
          }),
        orderbookAsks: () => Promise.reject(new Error('not called')),
        orderbookBids: () => Promise.reject(new Error('not called')),
        readFeeRates: () => Promise.reject(new Error('not called')),
        readCat21OrdStatus: () => Promise.reject(new Error('not called')),
      }
    );
    expect(reply).toEqual({
      type: 'wallet_status:result',
      payload: { network: 'mainnet', accountId: 'fp:0', agentMode: { enabled: true } },
    });
  });

  it('cat21_ord_status reachable: false includes the error message so reachability and reason are paired', async () => {
    const reply = await handleReadOnlyProbe(
      { type: 'cat21_ord_status', id: 'r1' },
      {
        listCatsAtActiveAccount: () => Promise.reject(new Error('not called')),
        readWalletStatus: () => {
          throw new Error('not called');
        },
        orderbookAsks: () => Promise.reject(new Error('not called')),
        orderbookBids: () => Promise.reject(new Error('not called')),
        readFeeRates: () => Promise.reject(new Error('not called')),
        readCat21OrdStatus: () => Promise.reject(new Error('ECONNREFUSED')),
      }
    );
    expect(reply).toEqual({
      type: 'cat21_ord_status:result',
      payload: { reachable: false, error: 'ECONNREFUSED' },
    });
  });

  it('cat21_ord_status on a network without a cat21-ord says so, with no word on an outage', async () => {
    const reply = await handleReadOnlyProbe(
      { type: 'cat21_ord_status', id: 'r1' },
      {
        listCatsAtActiveAccount: () => Promise.reject(new Error('not called')),
        readWalletStatus: () => Promise.reject(new Error('not called')),
        orderbookAsks: () => Promise.reject(new Error('not called')),
        orderbookBids: () => Promise.reject(new Error('not called')),
        readFeeRates: () => Promise.reject(new Error('not called')),
        readCat21OrdStatus: () => Promise.reject(new NoServerError('cat21-ord', 'testnet4')),
      }
    );
    expect(reply).toEqual({
      type: 'cat21_ord_status:result',
      payload: { error: 'Cats are not listed on this network.' },
    });
  });

  it('fee_rates passes the tiers through, and a failure comes back as an error', async () => {
    const deps = {
      listCatsAtActiveAccount: () => Promise.reject(new Error('not called')),
      readWalletStatus: () => Promise.reject(new Error('not called')),
      orderbookAsks: () => Promise.reject(new Error('not called')),
      orderbookBids: () => Promise.reject(new Error('not called')),
      readFeeRates: () => Promise.resolve({ fastSatPerVb: 9, normalSatPerVb: 4, slowSatPerVb: 1 }),
      readCat21OrdStatus: () => Promise.reject(new Error('not called')),
    };
    expect(await handleReadOnlyProbe({ type: 'fee_rates', id: 'f1' }, deps)).toEqual({
      type: 'fee_rates:result',
      payload: { fastSatPerVb: 9, normalSatPerVb: 4, slowSatPerVb: 1 },
    });
    expect(
      await handleReadOnlyProbe(
        { type: 'fee_rates', id: 'f2' },
        { ...deps, readFeeRates: () => Promise.reject(new Error('fee rates: HTTP 503')) }
      )
    ).toEqual({ type: 'fee_rates:result', payload: { error: 'fee rates: HTTP 503' } });
  });

  it("orderbook_asks hands the agent's page on, 1 without one, and a non-number as NaN", async () => {
    const pages: number[] = [];
    const deps = {
      listCatsAtActiveAccount: () => Promise.reject(new Error('not called')),
      readWalletStatus: () => Promise.reject(new Error('not called')),
      orderbookAsks: (page: number) => {
        pages.push(page);
        return Promise.resolve({ items: [], nextPage: null });
      },
      orderbookBids: () => Promise.reject(new Error('not called')),
      readFeeRates: () => Promise.reject(new Error('not called')),
      readCat21OrdStatus: () => Promise.reject(new Error('not called')),
    };
    expect(
      await handleReadOnlyProbe({ type: 'orderbook_asks', id: 'l1', payload: { page: 3 } }, deps)
    ).toEqual({ type: 'orderbook_asks:result', payload: { items: [], nextPage: null } });
    await handleReadOnlyProbe({ type: 'orderbook_asks', id: 'l2' }, deps);
    await handleReadOnlyProbe({ type: 'orderbook_asks', id: 'l3', payload: { page: '2' } }, deps);
    expect(pages).toEqual([3, 1, Number.NaN]);
  });

  it('orderbook_bids passes the answer through, and a failure comes back as an error', async () => {
    const deps = {
      listCatsAtActiveAccount: () => Promise.reject(new Error('not called')),
      readWalletStatus: () => Promise.reject(new Error('not called')),
      orderbookAsks: () => Promise.reject(new Error('not called')),
      orderbookBids: (page: number) => Promise.resolve({ items: [], nextPage: null, page }),
      readFeeRates: () => Promise.reject(new Error('not called')),
      readCat21OrdStatus: () => Promise.reject(new Error('not called')),
    };
    expect(await handleReadOnlyProbe({ type: 'orderbook_bids', id: 'b1' }, deps)).toEqual({
      type: 'orderbook_bids:result',
      payload: { items: [], nextPage: null, page: 1 },
    });
    expect(
      await handleReadOnlyProbe({ type: 'orderbook_bids', id: 'b3', payload: { page: 2 } }, deps)
    ).toEqual({ type: 'orderbook_bids:result', payload: { items: [], nextPage: null, page: 2 } });
    expect(
      await handleReadOnlyProbe(
        { type: 'orderbook_bids', id: 'b2' },
        { ...deps, orderbookBids: () => Promise.reject(new Error('The wallet is locked')) }
      )
    ).toEqual({ type: 'orderbook_bids:result', payload: { error: 'The wallet is locked' } });
  });

  it('cat21_ord_status happy path passes the snapshot through', async () => {
    const reply = await handleReadOnlyProbe(
      { type: 'cat21_ord_status', id: 'r1' },
      {
        listCatsAtActiveAccount: () => Promise.reject(new Error('not called')),
        readWalletStatus: () => {
          throw new Error('not called');
        },
        orderbookAsks: () => Promise.reject(new Error('not called')),
        orderbookBids: () => Promise.reject(new Error('not called')),
        readFeeRates: () => Promise.reject(new Error('not called')),
        readCat21OrdStatus: () => Promise.resolve({ reachable: true, height: 921234, cats: 75432 }),
      }
    );
    expect(reply).toEqual({
      type: 'cat21_ord_status:result',
      payload: { reachable: true, height: 921234, cats: 75432 },
    });
  });
});
