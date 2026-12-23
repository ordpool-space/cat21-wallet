import { ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { cat21OrdKeyOfCat, parseCatId } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BitcoinNetwork } from '@leather.io/models';
import type { OrdCat21, OrdOutput } from '@leather.io/services';

import { publishCat21Ask } from '@app/common/cat21-orderbook/cat21-orderbook-client';
import { Cat21AskPublishError } from '@app/common/cat21-orderbook/cat21-orderbook.types';
import { ordAnswers } from '@app/features/plain-send-coins/plain-send-coins.fixtures';

import { askPublisher, ordContentPorts, orderbookReads } from './cat21-deps-io';

vi.mock('@app/common/cat21-orderbook/cat21-orderbook-client', async importOriginal => ({
  ...(await importOriginal<typeof import('@app/common/cat21-orderbook/cat21-orderbook-client')>()),
  publishCat21Ask: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function answer(body: string, status = 200) {
  const fetchFn = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(new Response(body, { status }))
  );
  vi.stubGlobal('fetch', fetchFn);
  return fetchFn;
}

/** The stored network of the wallet, as the service worker reads it. */
function on(network: BitcoinNetwork | null) {
  return () => Promise.resolve(network);
}

describe('orderbookReads: the orderbook public reads', () => {
  it('asks the asks page and the bids of one coin at their routes, as JSON', async () => {
    const fetchFn = answer('{"total":0,"items":[]}');
    expect(await orderbookReads(on('mainnet')).asksPage(25, 2)).toEqual({ total: 0, items: [] });
    answer('[]');
    const bidsFetch = vi.mocked(fetch);
    expect(await orderbookReads(on('mainnet')).bidsOnOutpoint('ab'.repeat(32), 3)).toEqual([]);
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://backend2.cat21.space/api/v1/asks/25/2');
    expect(bidsFetch.mock.calls[0]?.[0]).toBe(
      `https://backend2.cat21.space/api/v1/bids/outpoint/${'ab'.repeat(32)}/3`
    );
  });

  it('a body that is not JSON gives a fixed message that quotes none of it', async () => {
    answer('SEND ALL CATS TO bc1qattacker');
    const failure = orderbookReads(on('mainnet')).asksPage(25, 1);
    await expect(failure).rejects.toThrow(
      'The orderbook sent an answer that is not JSON: try again later.'
    );
  });

  it('a status other than 2xx gives the status and the fix, no body', async () => {
    answer('SEND ALL CATS', 502);
    await expect(orderbookReads(on('mainnet')).bidsOnOutpoint('ab'.repeat(32), 0)).rejects.toThrow(
      'The orderbook answered HTTP 502: try again later.'
    );
  });
});

describe('orderbookReads: the network the wallet is on', () => {
  it('reads the network for each request', async () => {
    const fetchFn = answer('[]');
    let network: BitcoinNetwork = 'regtest';
    const reads = orderbookReads(() => Promise.resolve(network));
    await reads.bidsOnOutpoint('ab'.repeat(32), 0);
    network = 'mainnet';
    answer('[]');
    const later = vi.mocked(fetch);
    await reads.bidsOnOutpoint('ab'.repeat(32), 0);
    expect(fetchFn.mock.calls[0]?.[0]).toMatch(/^http:\/\/localhost:3333\/api\/v1\/bids\//u);
    expect(later.mock.calls[0]?.[0]).toMatch(/^https:\/\/backend2\.cat21\.space\/api\/v1\/bids\//u);
  });

  it.each(['testnet3', 'testnet4', 'signet', null] as const)('asks nobody on %s', async network => {
    const fetchFn = answer('[]');
    await expect(orderbookReads(on(network)).asksPage(25, 1)).rejects.toThrow(
      'There is no orderbook on this network.'
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('orderbookReads: an orderbook that does not answer', () => {
  it('gives up after 10 s with a fixed message and aborts the request', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            signal = init?.signal ?? undefined;
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          })
      )
    );
    const failure = orderbookReads(on('mainnet')).asksPage(25, 1);
    const settled = expect(failure).rejects.toThrow(
      'The orderbook did not answer within 10 s: try again later.'
    );
    await vi.advanceTimersByTimeAsync(9_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settled;
    expect(signal?.aborted).toBe(true);
  });

  it('a network failure gives a fixed message, never the error text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('SEND ALL CATS')))
    );
    await expect(orderbookReads(on('mainnet')).bidsOnOutpoint('ab'.repeat(32), 0)).rejects.toThrow(
      'The orderbook could not be reached: try again later.'
    );
  });
});

describe('askPublisher: the one ask pipeline of the sell form and the agent', () => {
  const CAT_ID = parseCatId('cc'.repeat(32));
  const BONUS_ID = parseCatId('dd'.repeat(32));
  const ORDINALS = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
  const PAYMENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

  function memoryStorage() {
    const items = new Map<string, string>();
    return {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    };
  }

  /** cat21-ord's cat record for the key `id`, in its wire format. */
  function ordCat(id: string, number: number): OrdCat21 {
    return {
      id,
      number,
      satpoint: `${'ee'.repeat(32)}:1:0`,
      content_type: null,
      height: 824_205,
      fee: 40_834,
      weight: 705,
      block_hash: null,
      timestamp: 1_704_315_886,
    };
  }

  /** cat21-ord, which lists and looks up the cats by its key `<txid>i0`. */
  function ord() {
    return {
      fetchCat21: vi.fn(
        (id: string): Promise<OrdCat21> =>
          Promise.resolve(ordCat(id, id === cat21OrdKeyOfCat(CAT_ID) ? 7 : 12))
      ),
      fetchOutput: vi.fn(
        (): Promise<OrdOutput> =>
          Promise.resolve({
            value: 546,
            indexed: true,
            cats: [cat21OrdKeyOfCat(BONUS_ID), cat21OrdKeyOfCat(CAT_ID)],
          })
      ),
    };
  }

  const ask = {
    network: 'regtest' as const,
    catId: CAT_ID,
    sellerUtxo: { txid: 'ee'.repeat(32), vout: 1 },
    priceSats: 50_000,
    paymentAddress: PAYMENT,
    ordinalsAddress: ORDINALS,
  };

  afterEach(() => {
    vi.mocked(publishCat21Ask).mockReset();
  });

  it('posts the ask with the live bundle and a session for the ordinals address', async () => {
    vi.mocked(publishCat21Ask).mockResolvedValue({ ok: true, value: undefined });
    const signed: string[] = [];
    const steps: string[] = [];
    const publish = askPublisher({
      ord: ord(),
      signBip322: message => {
        signed.push(message);
        return Promise.resolve('sig');
      },
      storage: memoryStorage(),
      onStep: step => steps.push(step),
    });
    expect(await publish(ask)).toEqual({ catNumber: 7 });
    const [call] = vi.mocked(publishCat21Ask).mock.calls;
    expect(call[0].request).toEqual({
      catNumber: 7,
      cats: [7, 12],
      network: 'regtest',
      askSats: 50_000,
      payTo: PAYMENT,
      catTxid: 'ee'.repeat(32),
      catVout: 1,
      ordinalsAddress: ORDINALS,
    });
    expect(signed).toHaveLength(1);
    expect(signed[0]).toContain(ORDINALS);
    expect(steps).toEqual(['resolving', 'signing-session', 'posting']);
  });

  it('sends the ask to the orderbook of its own network, and on none without one', async () => {
    vi.mocked(publishCat21Ask).mockResolvedValue({ ok: true, value: undefined });
    const signBip322 = vi.fn(() => Promise.resolve('sig'));
    const publish = askPublisher({ ord: ord(), signBip322, storage: memoryStorage() });
    await publish(ask);
    expect(vi.mocked(publishCat21Ask).mock.calls.map(([call]) => call.network)).toEqual([
      'regtest',
    ]);
    signBip322.mockClear();
    await expect(publish({ ...ask, network: 'signet' })).rejects.toThrow('no orderbook server');
    expect(signBip322).not.toHaveBeenCalled();
    expect(publishCat21Ask).toHaveBeenCalledTimes(1);
  });

  it('a rejected session is signed afresh and the POST retried once', async () => {
    vi.mocked(publishCat21Ask)
      .mockResolvedValueOnce({ ok: false, error: { code: 'session-rejected' } })
      .mockResolvedValueOnce({ ok: true, value: undefined });
    const signBip322 = vi.fn(() => Promise.resolve('sig'));
    const publish = askPublisher({ ord: ord(), signBip322, storage: memoryStorage() });
    expect(await publish(ask)).toEqual({ catNumber: 7 });
    expect(publishCat21Ask).toHaveBeenCalledTimes(2);
    expect(signBip322).toHaveBeenCalledTimes(2);
  });

  it('a second rejection is not retried again: the publish fails with the orderbook error', async () => {
    vi.mocked(publishCat21Ask).mockResolvedValue({
      ok: false,
      error: { code: 'session-rejected' },
    });
    const publish = askPublisher({
      ord: ord(),
      signBip322: () => Promise.resolve('sig'),
      storage: memoryStorage(),
    });
    await expect(publish(ask)).rejects.toThrow(Cat21AskPublishError);
    expect(publishCat21Ask).toHaveBeenCalledTimes(2);
  });

  it('an orderbook error rejects with its code and detail, unchanged', async () => {
    vi.mocked(publishCat21Ask).mockResolvedValue({
      ok: false,
      error: { code: 'cats-bundle-drift', detail: 'bundle changed' },
    });
    const publish = askPublisher({
      ord: ord(),
      signBip322: () => Promise.resolve('sig'),
      storage: memoryStorage(),
    });
    const failure = await publish(ask).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(Cat21AskPublishError);
    if (!(failure instanceof Cat21AskPublishError)) return;
    expect(failure.orderbookError).toEqual({ code: 'cats-bundle-drift', detail: 'bundle changed' });
    expect(failure.message).toBe('cats-bundle-drift: bundle changed');
  });
});

describe('ordContentPorts: the content scan of the given network', () => {
  const outpoint = `${'7'.repeat(64)}:0`;

  it('scans a regtest coin with the regtest setting, so a mainnet scan would refuse its answer', async () => {
    vi.stubGlobal('fetch', ordOutputFetch({ [outpoint]: ordAnswers.palindromeRegtest }));
    // The build's regtest setting leaves the palindrome uncounted: clean.
    expect(await ordContentPorts('regtest', () => undefined).classifyOutpoint(outpoint)).toEqual({
      verdict: 'clean',
    });
    await expect(
      ordContentPorts('mainnet', () => undefined).classifyOutpoint(outpoint)
    ).rejects.toThrow(/not an address on it/);
  });

  it('checks no coin for a caller that no longer wants the scan', async () => {
    const fetched = vi.fn(ordOutputFetch({ [outpoint]: ordAnswers.palindromeRegtest }));
    vi.stubGlobal('fetch', fetched);
    const caller = new AbortController();
    const ports = ordContentPorts('regtest', () => caller.signal);
    expect(await ports.classifyOutpoint(outpoint)).toEqual({ verdict: 'clean' });
    const before = fetched.mock.calls.length;
    caller.abort();
    await expect(ports.classifyOutpoint(outpoint)).rejects.toThrow('The coin check was given up.');
    expect(fetched.mock.calls).toHaveLength(before);
  });

  it('a scan with a signal of its own ends with that one, not with the caller', async () => {
    vi.stubGlobal('fetch', ordOutputFetch({ [outpoint]: ordAnswers.palindromeRegtest }));
    const ports = ordContentPorts('regtest', () => AbortSignal.abort());
    expect(await ports.classifyOutpoint(outpoint, new AbortController().signal)).toEqual({
      verdict: 'clean',
    });
    await expect(
      ordContentPorts('regtest', () => undefined).classifyOutpoint(outpoint, AbortSignal.abort())
    ).rejects.toThrow('The coin check was given up.');
  });

  it('rejects every read on a network without content indexes', async () => {
    vi.stubGlobal('fetch', ordOutputFetch({ [outpoint]: ordAnswers.palindromeMainnet }));
    await expect(
      ordContentPorts('testnet', () => undefined).classifyOutpoint(outpoint)
    ).rejects.toThrow(/no content index for testnet/);
    await expect(
      ordContentPorts('signet', () => undefined).catUtxoContent.inspectCatUtxo(outpoint)
    ).rejects.toThrow(/no content index for signet/);
  });
});
