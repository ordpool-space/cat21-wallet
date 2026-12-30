import { afterEach, describe, expect, it, vi } from 'vitest';

import { readUnconfirmedDescendants } from './cat21-rbf-descendants';
import { esploraDescendantPort } from './esplora-descendant-port';

const BASE = 'https://api.example/api';
const ROOT = 'aa'.repeat(32);
const CHILD = 'bb'.repeat(32);
const SECOND_CHILD = 'dd'.repeat(32);

/** An esplora input: a P2WPKH key spend of `txid:vout` (signature, public key). */
function p2wpkhSpend(txid: string, vout: number) {
  return {
    txid,
    vout,
    witness: ['30'.repeat(71), '02' + '11'.repeat(32)],
    prevout: { scriptpubkey_type: 'v0_p2wpkh' },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(answers: Record<string, { status: number; body: unknown }>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      calls.push(url);
      const answer = answers[url] ?? { status: 404, body: 'not found' };
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    })
  );
  return calls;
}

describe('esploraDescendantPort', () => {
  it('reads /txs/outspends with the txids comma-joined and /tx/:txid', async () => {
    const calls = stubFetch({
      [`${BASE}/txs/outspends?txids=${ROOT}`]: {
        status: 200,
        body: [[{ spent: true, txid: CHILD, vin: 0, status: { confirmed: false } }]],
      },
      [`${BASE}/txs/outspends?txids=${CHILD}`]: { status: 200, body: [[{ spent: false }]] },
      [`${BASE}/tx/${CHILD}`]: {
        status: 200,
        body: {
          txid: CHILD,
          fee: 1_000,
          weight: 437,
          vin: [p2wpkhSpend(ROOT, 0)],
          vout: [{ value: 1_000 }],
          status: { confirmed: false },
        },
      },
    });
    expect(await readUnconfirmedDescendants(ROOT, 1, esploraDescendantPort(BASE))).toEqual({
      status: 'known',
      descendants: [{ txid: CHILD, feeSats: 1_000 }],
      feeSats: 1_000,
    });
    expect(calls).toEqual([
      `${BASE}/txs/outspends?txids=${ROOT}`,
      `${BASE}/tx/${CHILD}`,
      `${BASE}/txs/outspends?txids=${CHILD}`,
    ]);
  });

  it('asks for every txid of one level in a single comma-joined outspends call', async () => {
    function unconfirmedSpend(txid: string) {
      return { spent: true, txid, vin: 0, status: { confirmed: false } };
    }
    const calls = stubFetch({
      [`${BASE}/txs/outspends?txids=${ROOT}`]: {
        status: 200,
        body: [[unconfirmedSpend(CHILD), unconfirmedSpend(SECOND_CHILD)]],
      },
      [`${BASE}/txs/outspends?txids=${CHILD},${SECOND_CHILD}`]: {
        status: 200,
        body: [[{ spent: false }], [{ spent: false }]],
      },
      [`${BASE}/tx/${CHILD}`]: {
        status: 200,
        body: {
          txid: CHILD,
          fee: 1_000,
          weight: 437,
          vin: [p2wpkhSpend(ROOT, 0)],
          vout: [{ value: 1_000 }],
        },
      },
      [`${BASE}/tx/${SECOND_CHILD}`]: {
        status: 200,
        body: {
          txid: SECOND_CHILD,
          fee: 2_000,
          weight: 437,
          vin: [p2wpkhSpend(ROOT, 1)],
          vout: [{ value: 1_000 }],
        },
      },
    });
    expect(await readUnconfirmedDescendants(ROOT, 2, esploraDescendantPort(BASE))).toMatchObject({
      status: 'known',
      feeSats: 3_000,
    });
    expect(calls).toContain(`${BASE}/txs/outspends?txids=${CHILD},${SECOND_CHILD}`);
  });

  it('turns an HTTP error into a blocked replacement, naming the status', async () => {
    stubFetch({ [`${BASE}/txs/outspends?txids=${ROOT}`]: { status: 400, body: 'bad' } });
    expect(await readUnconfirmedDescendants(ROOT, 1, esploraDescendantPort(BASE))).toEqual({
      status: 'blocked',
      reason: 'read-failed',
      detail: 'outspends: HTTP 400',
    });
  });
});
