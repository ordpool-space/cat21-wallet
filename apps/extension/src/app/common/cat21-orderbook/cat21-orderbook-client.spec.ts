import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BitcoinNetwork } from '@leather.io/models';

import { createBidAttempt } from '@shared/cat21/bid-refusals';

import {
  fetchCat21AskForCat,
  postBidToCat21Orderbook,
  publishCat21Ask,
  unlistCat21,
} from './cat21-orderbook-client';
import { Cat21OrderbookCreateBidRequest, Cat21SessionHeaders } from './cat21-orderbook.types';

vi.mock('axios');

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

/** Build an axios-shaped error the isAxiosError guard accepts. */
function axiosError(status: number, data?: unknown) {
  return { isAxiosError: true, response: { status, data }, message: `http-${status}` };
}

afterEach(() => vi.clearAllMocks());

describe('publishCat21Ask', () => {
  it('POSTs to <base>/api/v1/asks with the request body and all three session headers', async () => {
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 201 });
    vi.mocked(axios.isAxiosError).mockReturnValue(true);

    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });

    expect(res).toEqual({ ok: true, value: undefined });
    expect(axios.post).toHaveBeenCalledWith(`https://backend2.cat21.space/api/v1/asks`, REQUEST, {
      headers: { 'Content-Type': 'application/json', ...HEADERS },
    });
  });

  it('401 → session-rejected', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(401));
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });
    expect(res).toEqual({ ok: false, error: { code: 'session-rejected' }, mayBePublished: true });
  });

  it('422 not-current-owner → mapped verbatim', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(422, { message: 'not-current-owner' }));
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });
    expect(res).toEqual({ ok: false, error: { code: 'not-current-owner' }, mayBePublished: false });
  });

  it('422 cats-bundle-drift → mapped verbatim', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(422, { code: 'cats-bundle-drift' }));
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });
    expect(res).toEqual({ ok: false, error: { code: 'cats-bundle-drift' }, mayBePublished: false });
  });

  it('422 with an unknown backend code → rejected with the code in detail', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(422, { message: 'some-new-code' }));
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });
    expect(res).toEqual({
      ok: false,
      error: { code: 'rejected', detail: 'some-new-code' },
      mayBePublished: false,
    });
  });

  it('429 → rate-limited', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(429));
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });
    expect(res).toEqual({ ok: false, error: { code: 'rate-limited' }, mayBePublished: false });
  });

  it('no response (network failure) → network-error', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(false);
    vi.mocked(axios.post).mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('network-error');
    expect(res).toMatchObject({ mayBePublished: true });
  });

  it.each([
    ['session-expired', false],
    ['session-headers-missing', false],
    ['session-signature-does-not-verify', false],
    ['some-other-code', true],
  ])('a 401 with the code %s: may be published is %s', async (code, mayBePublished) => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(401, { code }));
    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });
    expect(res).toEqual({ ok: false, error: { code: 'session-rejected' }, mayBePublished });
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
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(400, REAL_VALIDATION_ARRAY_BODY));

    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });

    expect(res).toEqual({
      ok: false,
      error: { code: 'rejected', detail: 'catNumber must not be less than 0' },
      mayBePublished: false,
    });
  });

  it('finds a known ownership code even when it arrives inside a message array', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(
      axiosError(422, { message: ['some-preamble', 'outpoint-mismatch'] })
    );

    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });

    expect(res).toEqual({ ok: false, error: { code: 'outpoint-mismatch' }, mayBePublished: false });
  });

  it('falls back to http-<status> in detail when the error body is empty', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(500, undefined));

    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });

    expect(res).toEqual({
      ok: false,
      error: { code: 'rejected', detail: 'http-500' },
      mayBePublished: true,
    });
  });

  it.each([
    'not-current-owner',
    'cats-bundle-drift',
    'outpoint-mismatch',
    'network-mismatch',
    'cat-not-found',
  ] as const)('passes through the ownership code %s verbatim', async code => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(422, { code }));

    const res = await publishCat21Ask({ request: REQUEST, headers: HEADERS, network: 'mainnet' });

    expect(res).toEqual({ ok: false, error: { code }, mayBePublished: false });
  });
});

describe('unlistCat21', () => {
  it('DELETEs <base>/api/v1/asks/cat/<catNumber> with the session headers', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.delete).mockResolvedValueOnce({ status: 204 });
    const res = await unlistCat21({ catNumber: 42, headers: HEADERS, network: 'mainnet' });
    expect(res).toEqual({ ok: true, value: undefined });
    expect(axios.delete).toHaveBeenCalledWith(`https://backend2.cat21.space/api/v1/asks/cat/42`, {
      headers: { ...HEADERS },
    });
  });

  it('401 → session-rejected', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.delete).mockRejectedValueOnce(axiosError(401));
    const res = await unlistCat21({ catNumber: 42, headers: HEADERS, network: 'mainnet' });
    expect(res).toEqual({ ok: false, error: { code: 'session-rejected' } });
  });
});

describe('fetchCat21AskForCat', () => {
  it('200 → { askSats, payTo }', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.get).mockResolvedValueOnce({ data: { askSats: 21_000, payTo: 'bc1qpayment' } });
    const res = await fetchCat21AskForCat({ catNumber: 42, network: 'mainnet' });
    expect(res).toEqual({ ok: true, value: { askSats: 21_000, payTo: 'bc1qpayment' } });
  });

  it('200 with a null body → value null (no ask is not an error)', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.get).mockResolvedValueOnce({ data: null });
    const res = await fetchCat21AskForCat({ catNumber: 42, network: 'mainnet' });
    expect(res).toEqual({ ok: true, value: null });
  });

  it('404 is a failure: the backend answers an unlisted cat with 200 and null', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.get).mockRejectedValueOnce(axiosError(404));
    const res = await fetchCat21AskForCat({ catNumber: 42, network: 'mainnet' });
    expect(res.ok).toBe(false);
  });

  it('a non-404 server error is a real failure, not a silent "no ask"', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.get).mockRejectedValueOnce(axiosError(500, undefined));
    const res = await fetchCat21AskForCat({ catNumber: 42, network: 'mainnet' });
    // Must NOT collapse to value:null; that would hide an outage as "unlisted".
    expect(res).toEqual({ ok: false, error: { code: 'rejected', detail: 'http-500' } });
  });

  it('a network failure (no response) surfaces as network-error, not null', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(false);
    vi.mocked(axios.get).mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res = await fetchCat21AskForCat({ catNumber: 42, network: 'mainnet' });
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
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 201 });

    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });

    expect(res).toEqual({ ok: true });
    expect(axios.post).toHaveBeenCalledWith(
      `https://backend2.cat21.space/api/v1/bids`,
      BID_REQUEST,
      {
        headers: { 'Content-Type': 'application/json', ...HEADERS },
      }
    );
  });

  it('401 without a code → session-rejected (caller clears the token and retries)', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(401));
    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });
    expect(res).toEqual({ ok: false, error: { code: 'session-rejected' } });
  });

  it('403 session-address-mismatch → mapped verbatim, NOT retried', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(
      axiosError(403, { code: 'session-address-mismatch' })
    );
    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });
    expect(res).toEqual({
      ok: false,
      error: { code: 'session-address-mismatch' },
    });
  });

  it('400 psbt-wrong-price-exact → mapped verbatim', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(
      axiosError(400, { code: 'psbt-wrong-price-exact' })
    );
    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });
    expect(res).toEqual({ ok: false, error: { code: 'psbt-wrong-price-exact' } });
  });

  it('400 cats-bundle-drift → mapped verbatim (buyer must re-observe)', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(400, { code: 'cats-bundle-drift' }));
    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });
    expect(res).toEqual({ ok: false, error: { code: 'cats-bundle-drift' } });
  });

  it('400 with an unknown backend code → rejected with the status in detail', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(400, { code: 'some-new-code' }));
    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });
    expect(res).toEqual({ ok: false, error: { code: 'rejected', detail: 'http-400' } });
  });

  it('429 → rate-limited', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(429));
    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });
    expect(res).toEqual({ ok: false, error: { code: 'rate-limited' } });
  });

  it('no response (network failure) → network-error', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(false);
    vi.mocked(axios.post).mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('network-error');
  });

  it('maps a NestJS validation array body to rejected', async () => {
    // The real 400 shape from POST /api/v1/bids with a bad body: message is a
    // string[] of class-validator failures (captured live from the backend).
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(
      axiosError(400, {
        message: ['catTxid must be 64-char lowercase hex', 'bidSats must not be less than 1'],
        error: 'Bad Request',
        statusCode: 400,
      })
    );
    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });
    expect(res).toEqual({
      ok: false,
      error: { code: 'rejected', detail: 'http-400' },
    });
  });

  it.each([
    'network-mismatch',
    'headline-not-in-bundle',
    'bid-below-orderbook-floor',
    'psbt-malformed',
    'psbt-shape-invalid',
    'psbt-missing-seller-input',
    'psbt-cat-output-wrong-address',
    'psbt-payment-output-wrong-address',
    'psbt-change-output-wrong-address',
    'psbt-wrong-price-exact',
    'psbt-buyer-input-unspendable',
    'funding-too-many-inputs',
    'prevout-fetch-failed',
    'ord-lookup-failed',
    'cat-not-found',
    'cats-bundle-drift',
  ] as const)('passes through the bid rejection code %s verbatim', async code => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(400, { code }));
    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });
    expect(res).toEqual({ ok: false, error: { code } });
  });

  it('a known code in a 5xx → rejected: the bid may be stored', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(502, { code: 'cats-bundle-drift' }));
    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });
    expect(res).toEqual({ ok: false, error: { code: 'rejected', detail: 'http-502' } });
  });

  describe('a bid whose coins have too many unconfirmed inputs', () => {
    const code = 'funding-too-many-inputs';
    const REFUSED = 'The orderbook did not take the bid, so it is not posted.';
    const OPEN = 'The orderbook did not confirm the bid, so it may or may not be posted';

    /** What is said of the bid after `failure`, an error of axios as the real one makes it. */
    async function saidAfter(failure: object) {
      const real = await vi.importActual<typeof import('axios')>('axios');
      vi.mocked(axios.isAxiosError).mockImplementation(real.isAxiosError);
      vi.mocked(axios.post).mockRejectedValueOnce(
        Object.assign(new real.AxiosError('the request failed'), failure)
      );
      const sent = createBidAttempt({ open: 0 }).send(() =>
        postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS, network: 'mainnet' })
      );
      return sent.then(
        () => 'posted',
        (err: unknown) => String(err)
      );
    }

    it('is told as not posted when the orderbook says so', async () => {
      const said = await saidAfter({ response: { status: 400, data: { code } } });
      expect(said).toContain(`${code}. ${REFUSED}`);
    });

    it.each<[string, object]>([
      ['a timeout', { code: 'ECONNABORTED' }],
      ['a broken connection', { code: 'ERR_NETWORK' }],
      ['a 400 without a code', { response: { status: 400, data: { message: code } } }],
      ['a 400 with an unknown code', { response: { status: 400, data: { code: `${code}-2` } } }],
      ['this code with a 500', { response: { status: 500, data: { code } } }],
      ['this code with a 422', { response: { status: 422, data: { code } } }],
    ])('has an open outcome after %s', async (_label, failure) => {
      const said = await saidAfter(failure);
      expect(said).toContain(OPEN);
      expect(said).not.toContain('is not posted');
    });
  });

  it('falls back to http-<status> when the bid error body is empty', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(true);
    vi.mocked(axios.post).mockRejectedValueOnce(axiosError(400, undefined));
    const res = await postBidToCat21Orderbook({
      request: BID_REQUEST,
      headers: HEADERS,
      network: 'mainnet',
    });
    expect(res).toEqual({ ok: false, error: { code: 'rejected', detail: 'http-400' } });
  });
});

describe('the orderbook of the network the wallet is on', () => {
  function everyCall(network: BitcoinNetwork) {
    return Promise.all([
      publishCat21Ask({ request: REQUEST, headers: HEADERS, network }),
      unlistCat21({ catNumber: 42, headers: HEADERS, network }),
      fetchCat21AskForCat({ catNumber: 42, network }),
      postBidToCat21Orderbook({ request: BID_REQUEST, headers: HEADERS, network }),
    ]);
  }

  it('regtest asks the orderbook on this computer', async () => {
    vi.mocked(axios.post).mockResolvedValue({ status: 201 });
    vi.mocked(axios.delete).mockResolvedValue({ status: 200 });
    vi.mocked(axios.get).mockResolvedValue({ data: null });
    await everyCall('regtest');
    const asked = [axios.post, axios.delete, axios.get].flatMap(send =>
      vi.mocked(send).mock.calls.map(([url]) => url)
    );
    expect(asked.sort()).toEqual([
      'http://localhost:3333/api/v1/asks',
      'http://localhost:3333/api/v1/asks/cat/42',
      'http://localhost:3333/api/v1/asks/cat/42',
      'http://localhost:3333/api/v1/bids',
    ]);
  });

  it.each(['testnet3', 'testnet4', 'signet'] as const)(
    '%s has no orderbook: nothing is asked and every call fails',
    async network => {
      vi.mocked(axios.isAxiosError).mockReturnValue(false);
      const failure = {
        ok: false,
        error: { code: 'no-orderbook', detail: 'There is no orderbook on this network.' },
      };
      // Nobody was asked, so no ask can stand in the orderbook.
      const neverPublished = { ...failure, mayBePublished: false };
      expect(await everyCall(network)).toEqual([neverPublished, failure, failure, failure]);
      expect(axios.post).not.toHaveBeenCalled();
      expect(axios.delete).not.toHaveBeenCalled();
      expect(axios.get).not.toHaveBeenCalled();
    }
  );

  it('a failed request is told as one, never as a network without an orderbook', async () => {
    vi.mocked(axios.isAxiosError).mockReturnValue(false);
    for (const send of [axios.post, axios.delete, axios.get]) {
      vi.mocked(send).mockRejectedValue(new Error('timeout'));
    }
    const failure = { ok: false, error: { code: 'network-error', detail: 'timeout' } };
    const maybePublished = { ...failure, mayBePublished: true };
    expect(await everyCall('regtest')).toEqual([maybePublished, failure, failure, failure]);
  });
});
