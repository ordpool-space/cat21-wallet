import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  fetchCat21AskForCat,
  postBidToCat21Orderbook,
  publishCat21Ask,
  unlistCat21,
} from './cat21-orderbook-client';
import {
  CAT21_ORDERBOOK_BASE_URL,
  Cat21OrderbookCreateBidRequest,
  Cat21SessionHeaders,
} from './cat21-orderbook.types';

const HEADERS: Cat21SessionHeaders = {
  'X-Cat21-Session-Address': 'bc1pordinals',
  'X-Cat21-Session-Valid-Until': '2026-08-01T00:00:00.000Z',
  'X-Cat21-Session-Signature': 'SIG',
};

const REQUEST = {
  catNumber: 42,
  cats: [42, 100],
  network: 'mainnet',
  askSats: 21_000,
  payTo: 'bc1qpayment',
  catTxid: 'ab49227cce490e2137872f7d08924187ee4f4bc7e8b3bda7ac63d7bba1d897df',
  catVout: 0,
  ordinalsAddress: 'bc1pordinals',
};

/** The requests the client made, each with its JSON body parsed. */
const requests: { url: string; method: string; headers: unknown; body: unknown }[] = [];

function answerFetch(respond: () => Promise<Response>) {
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    requests.push({
      url,
      method: init.method ?? 'GET',
      headers: init.headers,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    });
    return respond();
  });
}

/** The orderbook answers `status` with `data` as JSON; a string is sent as it is, undefined as no body. */
function answer(status: number, data?: unknown) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  answerFetch(() => Promise.resolve(new Response(body ?? null, { status })));
}

/** No answer comes: `fetch` rejects as Chrome's does. */
function noAnswer() {
  answerFetch(() => Promise.reject(new TypeError('Failed to fetch')));
}

afterEach(() => {
  requests.length = 0;
  vi.unstubAllGlobals();
});

describe('publishCat21Ask', () => {
  it('POSTs to <base>/api/v1/asks with the request body and all three session headers', async () => {
    answer(201);

    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });

    expect(res).toEqual({ ok: true, value: undefined });
    expect(requests).toEqual([
      {
        url: `${CAT21_ORDERBOOK_BASE_URL}/api/v1/asks`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...HEADERS },
        body: REQUEST,
      },
    ]);
  });

  it('401 → session-rejected', async () => {
    answer(401);
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'session-rejected' } });
  });

  it('422 not-current-owner → mapped verbatim', async () => {
    answer(422, { message: 'not-current-owner' });
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'not-current-owner' } });
  });

  it('422 cats-bundle-drift → mapped verbatim', async () => {
    answer(422, { code: 'cats-bundle-drift' });
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'cats-bundle-drift' } });
  });

  it('422 with an unknown backend code → rejected with the code in detail', async () => {
    answer(422, { message: 'some-new-code' });
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'rejected', detail: 'some-new-code' } });
  });

  it('429 → rate-limited', async () => {
    answer(429);
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'rate-limited' } });
  });

  it('no response (network failure) → network-error', async () => {
    noAnswer();
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('network-error');
  });
});

/**
 * The NestJS ValidationPipe returns `message` as a string[] on a bad DTO. This
 * is the real 400 body captured live from backend2.cat21.space
 * (POST /api/v1/asks with an invalid catNumber), not a hand-written mock:
 * the array branch in mapHttpError only exists because the server emits this.
 */
const REAL_VALIDATION_ARRAY_BODY = {
  message: [
    'catNumber must not be less than 0',
    'catNumber must be an integer number',
    'askSats must be a positive integer',
  ],
  error: 'Bad Request',
  statusCode: 400,
};

describe('publishCat21Ask error mapping: shapes verified against the real backend', () => {
  it('maps a NestJS validation array body to rejected with the first message as detail', async () => {
    answer(400, REAL_VALIDATION_ARRAY_BODY);

    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });

    expect(res).toEqual({
      ok: false,
      error: { code: 'rejected', detail: 'catNumber must not be less than 0' },
    });
  });

  it('finds a known ownership code even when it arrives inside a message array', async () => {
    answer(422, { message: ['some-preamble', 'outpoint-mismatch'] });

    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });

    expect(res).toEqual({ ok: false, error: { code: 'outpoint-mismatch' } });
  });

  it('falls back to http-<status> in detail when the error body is empty', async () => {
    answer(400, undefined);

    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });

    expect(res).toEqual({ ok: false, error: { code: 'rejected', detail: 'http-400' } });
  });

  it.each([500, 502, 504])(
    'a %i without a known code → network-error: the ask may be posted',
    async status => {
      answer(status, '<html></html>');
      const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });
      expect(res).toEqual({
        ok: false,
        error: { code: 'network-error', detail: `http-${status}` },
      });
    }
  );

  it('a 503 with a known code is that refusal', async () => {
    answer(503, { code: 'cats-bundle-drift' });
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'cats-bundle-drift' } });
  });

  it.each([
    'not-current-owner',
    'cats-bundle-drift',
    'outpoint-mismatch',
    'network-mismatch',
    'cat-not-found',
  ] as const)('passes through the ownership code %s verbatim', async code => {
    answer(422, { code });

    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS });

    expect(res).toEqual({ ok: false, error: { code } });
  });
});

describe('an answer to a post that does not come', () => {
  it.each([
    ['none', () => Promise.reject(new TypeError('Failed to fetch'))],
    [
      'one that breaks off',
      () =>
        Promise.resolve(
          new Response(
            new ReadableStream({ start: body => body.error(new TypeError('network error')) }),
            { status: 201 }
          )
        ),
    ],
  ])('%s reads the same in every browser', async (_label, respond) => {
    answerFetch(respond);
    const failure = { ok: false, error: { code: 'network-error', detail: 'Network Error' } };
    expect(await publishCat21Ask({ request: REQUEST, headers: HEADERS })).toEqual(failure);
    expect(await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS })).toEqual(
      failure
    );
  });
});

describe('unlistCat21', () => {
  it('DELETEs <base>/api/v1/asks/cat/<catNumber> with the session headers', async () => {
    answer(204);
    const res = await unlistCat21({ catNumber: 42, headers: HEADERS });
    expect(res).toEqual({ ok: true, value: undefined });
    expect(requests).toEqual([
      {
        url: `${CAT21_ORDERBOOK_BASE_URL}/api/v1/asks/cat/42`,
        method: 'DELETE',
        headers: { ...HEADERS },
        body: undefined,
      },
    ]);
  });

  it('401 → session-rejected', async () => {
    answer(401);
    const res = await unlistCat21({ catNumber: 42, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'session-rejected' } });
  });
});

describe('fetchCat21AskForCat', () => {
  it('200 → { askSats, payTo }', async () => {
    answer(200, { askSats: 21_000, payTo: 'bc1qpayment' });
    const res = await fetchCat21AskForCat({ catNumber: 42 });
    expect(res).toEqual({ ok: true, value: { askSats: 21_000, payTo: 'bc1qpayment' } });
  });

  it('200 with a null body → value null (no ask is not an error)', async () => {
    answer(200, null);
    const res = await fetchCat21AskForCat({ catNumber: 42 });
    expect(res).toEqual({ ok: true, value: null });
  });

  it.each([
    ['', 'no body'],
    ['<html></html>', 'a page'],
    [{ askSats: '21000', payTo: 'bc1qpayment' }, 'only askSats is wrong'],
    [{ askSats: 21_000, payTo: 42 }, 'only payTo is wrong'],
  ])('200 with %j is no ask to show (%s)', async (body, _label) => {
    answer(200, body);
    const res = await fetchCat21AskForCat({ catNumber: 42 });
    expect(res).toEqual({ ok: false, error: { code: 'rejected', detail: 'not-an-ask' } });
  });

  it('404 is a failure: the backend answers an unlisted cat with 200 and null', async () => {
    answer(404);
    const res = await fetchCat21AskForCat({ catNumber: 42 });
    expect(res.ok).toBe(false);
  });

  it('a non-404 server error is a real failure, not a silent "no ask"', async () => {
    answer(500, undefined);
    const res = await fetchCat21AskForCat({ catNumber: 42 });
    // Must NOT collapse to value:null; that would hide an outage as "unlisted".
    expect(res).toEqual({ ok: false, error: { code: 'rejected', detail: 'http-500' } });
  });

  it('a network failure (no response) surfaces as network-error, not null', async () => {
    noAnswer();
    const res = await fetchCat21AskForCat({ catNumber: 42 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('network-error');
  });
});

const BID_REQUEST: Cat21OrderbookCreateBidRequest = {
  network: 'mainnet',
  catTxid: 'ab49227cce490e2137872f7d08924187ee4f4bc7e8b3bda7ac63d7bba1d897df',
  catVout: 0,
  cats: [42],
  headlineCatNumber: 42,
  bidSats: 21_000,
  buyerOrdinalsAddress: 'bc1pbuyerordinals',
  buyerPaymentAddress: 'bc1qbuyerpayment',
  sellerPaymentAddress: 'bc1qsellerpayment',
  psbtBase64: 'cHNidP8BAP0Y',
};

describe('postBidToCat21Orderbook', () => {
  it('POSTs to <base>/api/v1/bids with the request body and all three session headers', async () => {
    answer(201);

    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });

    expect(res).toEqual({ ok: true });
    expect(requests).toEqual([
      {
        url: `${CAT21_ORDERBOOK_BASE_URL}/api/v1/bids`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...HEADERS },
        body: BID_REQUEST,
      },
    ]);
  });

  it('401 → session-rejected (caller clears the token and retries)', async () => {
    answer(401);
    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'session-rejected' } });
  });

  it('403 session-address-mismatch → rejected, NOT retried', async () => {
    answer(403, { code: 'session-address-mismatch' });
    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
    expect(res).toEqual({
      ok: false,
      error: { code: 'rejected', detail: 'session-address-mismatch' },
    });
  });

  it('400 psbt-price-mismatch → mapped verbatim', async () => {
    answer(400, { message: 'psbt-price-mismatch' });
    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'psbt-price-mismatch' } });
  });

  it('400 cats-bundle-drift → mapped verbatim (buyer must re-observe)', async () => {
    answer(400, { code: 'cats-bundle-drift' });
    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'cats-bundle-drift' } });
  });

  it('400 with an unknown backend code → rejected with the code in detail', async () => {
    answer(400, { message: 'some-new-code' });
    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'rejected', detail: 'some-new-code' } });
  });

  it('429 → rate-limited', async () => {
    answer(429);
    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'rate-limited' } });
  });

  it('no response (network failure) → network-error', async () => {
    noAnswer();
    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('network-error');
  });

  it('maps a NestJS validation array body to rejected with the first message as detail', async () => {
    // The real 400 shape from POST /api/v1/bids with a bad body: message is a
    // string[] of class-validator failures (captured live from the backend).
    answer(400, {
      message: ['catTxid must be 64-char lowercase hex', 'bidSats must not be less than 1'],
      error: 'Bad Request',
      statusCode: 400,
    });
    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
    expect(res).toEqual({
      ok: false,
      error: { code: 'rejected', detail: 'catTxid must be 64-char lowercase hex' },
    });
  });

  it.each([
    'network-mismatch',
    'headline-not-in-bundle',
    'bid-below-orderbook-floor',
    'psbt-malformed',
    'psbt-shape-invalid',
    'psbt-input0-mismatch',
    'psbt-output0-mismatch',
    'psbt-output1-mismatch',
    'psbt-output2-mismatch',
    'psbt-price-mismatch',
    'ord-lookup-failed',
    'cat-not-found',
    'cats-bundle-drift',
  ] as const)('passes through the bid rejection code %s verbatim', async code => {
    answer(400, { code });
    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code } });
  });

  it('falls back to http-<status> when the bid error body is empty', async () => {
    answer(400, undefined);
    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'rejected', detail: 'http-400' } });
  });

  it.each([500, 502, 504])(
    'a %i without a known code → network-error: the bid may be posted',
    async status => {
      answer(status, '<html></html>');
      const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
      expect(res).toEqual({
        ok: false,
        error: { code: 'network-error', detail: `http-${status}` },
      });
    }
  );

  it('a 503 with a known code is that refusal', async () => {
    answer(503, { code: 'ord-lookup-failed' });
    const res = await postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS });
    expect(res).toEqual({ ok: false, error: { code: 'ord-lookup-failed' } });
  });
});
