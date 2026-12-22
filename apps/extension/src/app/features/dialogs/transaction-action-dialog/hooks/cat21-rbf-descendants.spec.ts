import { describe, expect, it } from 'vitest';

import {
  type DescendantReadPort,
  droppedDescendantsMessage,
  readUnconfirmedDescendants,
  replacementDescendantsMessage,
} from './cat21-rbf-descendants';

/** Core v30.2 `src/policy/rbf.h:26`: the most transactions one replacement may evict. */
const MAX_REPLACEMENT_CANDIDATES = 100;
/** ordpool-electrs `src/rest.rs:1602`, and api.ordpool.space answering 400 above it (2026-12-11). */
const OUTSPENDS_BATCH_LIMIT = 50;

/**
 * The walk over a stubbed esplora. Shapes as api.ordpool.space answers them
 * (captured 2026-12-11): `/txs/outspends` an array per txid of
 * `{ spent: false }` or `{ spent: true, txid, vin, status: { confirmed, … } }`,
 * `/tx/:txid` a transaction with `txid`, `fee` and `weight`.
 */
const ROOT = 'aa'.repeat(32);
const CHILD = 'bb'.repeat(32);
const GRANDCHILD = 'cc'.repeat(32);

interface EsploraVin {
  txid: string;
  vout: number;
  witness: string[];
  prevout: { scriptpubkey_type: string };
}

interface Node {
  fee: number;
  weight: number;
  /** Per output: the txid spending it, unconfirmed, or null. */
  spentBy: (string | null)[];
  /** The inputs as esplora lists them; by default a P2WPKH spend of each parent output. */
  vin?: EsploraVin[];
}

/** A P2WPKH key spend: a 71-byte signature and a 33-byte public key. */
const P2WPKH_WITNESS = ['30'.repeat(71), '02' + '11'.repeat(32)];

/** The inputs of `txid`: one P2WPKH spend of every output the stubbed nodes say it spends. */
function spendsOf(nodes: Record<string, Node>, txid: string): EsploraVin[] {
  return Object.entries(nodes).flatMap(([parent, node]) =>
    node.spentBy.flatMap((by, vout) =>
      by === txid
        ? [
            {
              txid: parent,
              vout,
              witness: P2WPKH_WITNESS,
              prevout: { scriptpubkey_type: 'v0_p2wpkh' },
            },
          ]
        : []
    )
  );
}

/**
 * A reveal's input: a Taproot script-path spend whose leaf script holds an ord
 * envelope (`OP_FALSE OP_IF "ord" … OP_ENDIF`, ord `src/inscriptions/envelope.rs`)
 * after the `<x-only key> OP_CHECKSIG` it is signed with. Witness: signature,
 * leaf script, control block.
 */
function revealInput(commitTxid: string, vout: number): EsploraVin {
  const leaf = '20' + '22'.repeat(32) + 'ac' + '00' + '63' + '03' + '6f7264' + '68';
  return {
    txid: commitTxid,
    vout,
    witness: ['33'.repeat(64), leaf, 'c0' + '44'.repeat(32)],
    prevout: { scriptpubkey_type: 'v1_p2tr' },
  };
}

function chain(nodes: Record<string, Node>, calls: string[][] = []): DescendantReadPort {
  return {
    outspends(txids) {
      calls.push(txids);
      return Promise.resolve(
        txids.map(txid =>
          (nodes[txid]?.spentBy ?? [null]).map(by =>
            by === null
              ? { spent: false }
              : { spent: true, txid: by, vin: 0, status: { confirmed: false } }
          )
        )
      );
    },
    tx(txid) {
      const node = nodes[txid];
      return Promise.resolve({
        txid,
        fee: node?.fee,
        weight: node?.weight,
        vin: node?.vin ?? spendsOf(nodes, txid),
        vout: (node?.spentBy ?? []).map(() => ({ value: 546 })),
        status: { confirmed: false },
      });
    },
  };
}

describe('readUnconfirmedDescendants', () => {
  it('finds no descendant for an original whose outputs are unspent', async () => {
    const port = chain({ [ROOT]: { fee: 300, weight: 560, spentBy: [null, null] } });
    expect(await readUnconfirmedDescendants(ROOT, 2, port)).toEqual({
      status: 'known',
      descendants: [],
      feeSats: 0,
    });
  });

  it('sums the fee of every unconfirmed descendant, children and grandchildren', async () => {
    const port = chain({
      [ROOT]: { fee: 300, weight: 560, spentBy: [null, CHILD] },
      [CHILD]: { fee: 1_000, weight: 437, spentBy: [GRANDCHILD] },
      [GRANDCHILD]: { fee: 2_500, weight: 600, spentBy: [null] },
    });
    expect(await readUnconfirmedDescendants(ROOT, 2, port)).toEqual({
      status: 'known',
      descendants: [
        { txid: CHILD, feeSats: 1_000 },
        { txid: GRANDCHILD, feeSats: 2_500 },
      ],
      feeSats: 3_500,
    });
  });

  it('counts a child spending two outputs of the original once', async () => {
    const port = chain({
      [ROOT]: { fee: 300, weight: 560, spentBy: [CHILD, CHILD] },
      [CHILD]: { fee: 1_000, weight: 437, spentBy: [null] },
    });
    expect(await readUnconfirmedDescendants(ROOT, 2, port)).toMatchObject({ feeSats: 1_000 });
  });

  it('ignores a confirmed spender: it is in a block and cannot be evicted', async () => {
    const port: DescendantReadPort = {
      outspends: () =>
        Promise.resolve([[{ spent: true, txid: CHILD, vin: 0, status: { confirmed: true } }]]),
      tx: () => Promise.reject(new Error('a confirmed spender is never read')),
    };
    expect(await readUnconfirmedDescendants(ROOT, 1, port)).toEqual({
      status: 'known',
      descendants: [],
      feeSats: 0,
    });
  });

  it('blocks the replacement when the outspends read fails, never assuming no descendants', async () => {
    const port: DescendantReadPort = {
      outspends: () => Promise.reject(new Error('HTTP 503')),
      tx: () => Promise.reject(new Error('unused')),
    };
    expect(await readUnconfirmedDescendants(ROOT, 1, port)).toEqual({
      status: 'blocked',
      reason: 'read-failed',
      detail: 'outspends: HTTP 503',
    });
  });

  it('blocks the replacement when a descendant’s fee cannot be read', async () => {
    const port = chain({
      [ROOT]: { fee: 300, weight: 560, spentBy: [CHILD] },
      // No `fee` in the answer.
    });
    expect(await readUnconfirmedDescendants(ROOT, 1, port)).toMatchObject({
      status: 'blocked',
      reason: 'read-failed',
    });
  });

  it('blocks when electrs does not know the transaction (an empty spend list), never reading it as unspent', async () => {
    // electrs answers `[]` for a txid it has no record of.
    const port: DescendantReadPort = {
      outspends: () => Promise.resolve([[]]),
      tx: () => Promise.reject(new Error('unused')),
    };
    expect(await readUnconfirmedDescendants(ROOT, 2, port)).toMatchObject({
      status: 'blocked',
      reason: 'read-failed',
    });
  });

  it('blocks on an outspends answer of the wrong length', async () => {
    const port: DescendantReadPort = {
      outspends: () => Promise.resolve([]),
      tx: () => Promise.reject(new Error('unused')),
    };
    expect(await readUnconfirmedDescendants(ROOT, 1, port)).toMatchObject({
      status: 'blocked',
      reason: 'read-failed',
    });
  });

  it(`blocks when more than ${MAX_REPLACEMENT_CANDIDATES} transactions would be replaced (rule 5)`, async () => {
    // The original has exactly MAX_REPLACEMENT_CANDIDATES unconfirmed children.
    const children = Array.from({ length: MAX_REPLACEMENT_CANDIDATES }, (_, i) =>
      i.toString(16).padStart(64, '0')
    );
    const nodes: Record<string, Node> = {
      [ROOT]: { fee: 300, weight: 560, spentBy: children },
    };
    for (const child of children) nodes[child] = { fee: 200, weight: 440, spentBy: [null] };
    expect(
      await readUnconfirmedDescendants(ROOT, MAX_REPLACEMENT_CANDIDATES, chain(nodes))
    ).toMatchObject({
      status: 'blocked',
      reason: 'too-many',
    });
  });

  it(`asks for at most ${OUTSPENDS_BATCH_LIMIT} txids per outspends call`, async () => {
    const children = Array.from({ length: OUTSPENDS_BATCH_LIMIT + 1 }, (_, i) =>
      i.toString(16).padStart(64, '0')
    );
    const nodes: Record<string, Node> = { [ROOT]: { fee: 300, weight: 560, spentBy: children } };
    for (const child of children) nodes[child] = { fee: 200, weight: 440, spentBy: [null] };
    const calls: string[][] = [];
    const result = await readUnconfirmedDescendants(
      ROOT,
      OUTSPENDS_BATCH_LIMIT + 1,
      chain(nodes, calls)
    );
    expect(result).toMatchObject({ status: 'known', feeSats: 200 * (OUTSPENDS_BATCH_LIMIT + 1) });
    expect(calls.map(c => c.length)).toEqual([1, OUTSPENDS_BATCH_LIMIT, 1]);
  });
});

describe('readUnconfirmedDescendants: a reveal hangs on the transaction', () => {
  it('blocks the replacement when a child reveals an inscription from its output', async () => {
    const port = chain({
      [ROOT]: { fee: 300, weight: 560, spentBy: [CHILD, null] },
      [CHILD]: { fee: 500, weight: 800, spentBy: [null], vin: [revealInput(ROOT, 0)] },
    });
    expect(await readUnconfirmedDescendants(ROOT, 2, port)).toEqual({
      status: 'blocked',
      reason: 'reveal',
      detail: CHILD,
    });
  });

  it('blocks when the reveal spends a descendant, deeper in the chain', async () => {
    const port = chain({
      [ROOT]: { fee: 300, weight: 560, spentBy: [CHILD] },
      [CHILD]: { fee: 400, weight: 600, spentBy: [GRANDCHILD] },
      [GRANDCHILD]: { fee: 500, weight: 800, spentBy: [null], vin: [revealInput(CHILD, 0)] },
    });
    expect(await readUnconfirmedDescendants(ROOT, 1, port)).toEqual({
      status: 'blocked',
      reason: 'reveal',
      detail: GRANDCHILD,
    });
  });

  it('blocks when a descendant lists no inputs, never reading it as a plain spend', async () => {
    const port = chain({
      [ROOT]: { fee: 300, weight: 560, spentBy: [CHILD] },
      [CHILD]: { fee: 500, weight: 800, spentBy: [null], vin: [] },
    });
    // outspends named it a spender, so an input list that spends nothing of the
    // replaced set contradicts it and is unreadable.
    expect(await readUnconfirmedDescendants(ROOT, 1, port)).toEqual({
      status: 'blocked',
      reason: 'read-failed',
      detail: `tx ${CHILD}: spends none of the replaced transactions`,
    });
  });

  it('blocks a reveal that also spends a shallower transaction, read before its commit', async () => {
    // ROOT → CHILD → COMMIT; the reveal spends ROOT:1 (a key spend, so it is
    // found next to CHILD) and COMMIT:0 into the envelope.
    const COMMIT = 'dd'.repeat(32);
    const REVEAL = 'ee'.repeat(32);
    const port = chain({
      [ROOT]: { fee: 300, weight: 560, spentBy: [CHILD, REVEAL] },
      [CHILD]: { fee: 400, weight: 600, spentBy: [COMMIT] },
      [COMMIT]: { fee: 400, weight: 600, spentBy: [REVEAL] },
      [REVEAL]: {
        fee: 500,
        weight: 800,
        spentBy: [null],
        vin: [
          {
            txid: ROOT,
            vout: 1,
            witness: P2WPKH_WITNESS,
            prevout: { scriptpubkey_type: 'v0_p2wpkh' },
          },
          revealInput(COMMIT, 0),
        ],
      },
    });
    expect(await readUnconfirmedDescendants(ROOT, 2, port)).toEqual({
      status: 'blocked',
      reason: 'reveal',
      detail: REVEAL,
    });
  });

  it('blocks a reveal whose envelope input is not the first', async () => {
    const port = chain({
      [ROOT]: { fee: 300, weight: 560, spentBy: [CHILD, CHILD] },
      [CHILD]: {
        fee: 500,
        weight: 800,
        spentBy: [null],
        vin: [
          {
            txid: ROOT,
            vout: 0,
            witness: P2WPKH_WITNESS,
            prevout: { scriptpubkey_type: 'v0_p2wpkh' },
          },
          revealInput(ROOT, 1),
        ],
      },
    });
    expect(await readUnconfirmedDescendants(ROOT, 2, port)).toMatchObject({
      status: 'blocked',
      reason: 'reveal',
    });
  });

  it('lets a Taproot script-path spend without an envelope through', async () => {
    const leaf = '20' + '22'.repeat(32) + 'ac';
    const port = chain({
      [ROOT]: { fee: 300, weight: 560, spentBy: [CHILD] },
      [CHILD]: {
        fee: 500,
        weight: 800,
        spentBy: [null],
        vin: [
          {
            txid: ROOT,
            vout: 0,
            witness: ['33'.repeat(64), leaf, 'c0' + '44'.repeat(32)],
            prevout: { scriptpubkey_type: 'v1_p2tr' },
          },
        ],
      },
    });
    expect(await readUnconfirmedDescendants(ROOT, 1, port)).toEqual({
      status: 'known',
      descendants: [{ txid: CHILD, feeSats: 500 }],
      feeSats: 500,
    });
  });

  it('lets a plain spend of the output through, with its fee', async () => {
    const port = chain({
      [ROOT]: { fee: 300, weight: 560, spentBy: [CHILD] },
      [CHILD]: { fee: 500, weight: 800, spentBy: [null] },
    });
    expect(await readUnconfirmedDescendants(ROOT, 1, port)).toEqual({
      status: 'known',
      descendants: [{ txid: CHILD, feeSats: 500 }],
      feeSats: 500,
    });
  });
});

describe('replacementDescendantsMessage', () => {
  it('says why a transaction with a pending reveal keeps its fee', () => {
    expect(
      replacementDescendantsMessage({ status: 'blocked', reason: 'reveal', detail: CHILD })
    ).toBe(
      `A transaction that spends this one (${CHILD.slice(0, 8)}…${CHILD.slice(-8)}) is, or may be, a pending inscription reveal. Raising this fee would replace it and invalidate the signed reveal, which can leave the funds locked in the inscription's commit output. Wait until it confirms.`
    );
  });

  it('names the network limit when too many transactions would be replaced', () => {
    expect(
      replacementDescendantsMessage({ status: 'blocked', reason: 'too-many', detail: '' })
    ).toBe(
      `Raising this fee would replace more than ${MAX_REPLACEMENT_CANDIDATES} transactions at once, more than the network accepts.`
    );
  });
});

describe('droppedDescendantsMessage', () => {
  it('says nothing when nothing spends the transaction', () => {
    expect(droppedDescendantsMessage({ status: 'known', descendants: [], feeSats: 0 })).toBeNull();
  });

  it('names each transaction the replacement drops, so a payment made from its change is not lost unnoticed', () => {
    expect(
      droppedDescendantsMessage({
        status: 'known',
        descendants: [
          { txid: CHILD, feeSats: 1_000 },
          { txid: GRANDCHILD, feeSats: 2_500 },
        ],
        feeSats: 3_500,
      })
    ).toBe(
      'Raising this fee also replaces the 2 transactions that spend this one (bbbbbbbb…bbbbbbbb, cccccccc…cccccccc). The network drops them; anything you sent in them has to be sent again.'
    );
  });

  it('speaks of one transaction in the singular', () => {
    expect(
      droppedDescendantsMessage({
        status: 'known',
        descendants: [{ txid: CHILD, feeSats: 1_000 }],
        feeSats: 1_000,
      })
    ).toContain('also replaces the transaction that spends this one (bbbbbbbb…bbbbbbbb)');
  });
});

describe('readEvictableDescendants: what a replacement may evict', () => {
  it.todo('lets foreign spends through, each with its fee');
  it.todo('blocks when a descendant of any generation spends from an address of the account');
  it.todo('blocks when a descendant of any generation mints a cat');
  it.todo('blocks when a descendant or the addresses of the account cannot be read');
});

describe('checkBump: a later transaction may depend on this one', () => {
  it.todo('refuses an output at a foreign address that is no public key hash');
  it.todo('refuses while a transaction that must not be lost spends from it');
});
