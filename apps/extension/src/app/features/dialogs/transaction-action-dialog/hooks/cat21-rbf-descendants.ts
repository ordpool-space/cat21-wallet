/**
 * The unconfirmed descendants of a transaction about to be replaced.
 *
 * Bitcoin Core v30.2 evicts the replaced transaction together with every
 * descendant (`validation.cpp:1130-1132` sums their fees into the conflicts'
 * fees), so a replacement must pay at least the original's fee plus every
 * descendant's (BIP125 rule 3) and the incremental relay fee on top (rule 4),
 * and may evict at most `MAX_REPLACEMENT_CANDIDATES` transactions (rule 5).
 *
 * The walk reads esplora's `GET /txs/outspends?txids=…` level by level and
 * `GET /tx/:txid` for each unconfirmed spender's fee and weight. It fails
 * closed: a read that fails or answers in a shape it cannot read, and a set
 * larger than rule 5 allows, block the replacement with the reason; it never
 * goes on as if there were no descendants.
 *
 * A descendant that spends an output of the replaced set into an ord envelope
 * is a pending inscription reveal: replacing the set invalidates the signed
 * reveal, which can leave the funds in its commit output, so the walk blocks the
 * replacement (`spendsOutputIntoEnvelope`, which fails closed on an input it
 * cannot read, so an unreadable input blocks as a possible reveal).
 */
import { spendsOutputIntoEnvelope } from 'ordpool-sdk/core';

/** Core v30.2 `src/policy/rbf.h:26`: the most transactions one replacement may evict. */
const MAX_REPLACEMENT_CANDIDATES = 100;

/** ordpool-electrs `src/rest.rs:1602`: `/txs/outspends` answers 400 above 50 txids. */
const OUTSPENDS_BATCH_LIMIT = 50;

/** The esplora reads the walk needs, as parsed JSON. */
export interface DescendantReadPort {
  /** `GET /txs/outspends?txids=<a,b,…>`: per txid, the spend of each output. */
  outspends(txids: string[]): Promise<unknown>;
  /** `GET /tx/:txid`. */
  tx(txid: string): Promise<unknown>;
}

interface UnconfirmedDescendant {
  txid: string;
  feeSats: number;
}

type BlockReason = 'read-failed' | 'too-many' | 'reveal' | 'own-spend' | 'cat-mint';

export type ReplacementDescendants =
  | { status: 'known'; descendants: UnconfirmedDescendant[]; feeSats: number }
  | { status: 'blocked'; reason: BlockReason; detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The txids of the unconfirmed transactions spending outputs of one
 * transaction. The answer lists one entry per output; electrs answers `[]` for
 * a txid it does not know, so a count that differs from the transaction's
 * outputs is unreadable, never "nothing spends it".
 */
function unconfirmedSpenders(spends: unknown, outputCount: number): string[] | null {
  if (!Array.isArray(spends) || spends.length !== outputCount) return null;
  const txids: string[] = [];
  for (const spend of spends) {
    if (!isRecord(spend) || typeof spend.spent !== 'boolean') return null;
    if (!spend.spent) continue;
    const status = spend.status;
    if (typeof spend.txid !== 'string' || !isRecord(status)) return null;
    if (typeof status.confirmed !== 'boolean') return null;
    if (!status.confirmed) txids.push(spend.txid);
  }
  return txids;
}

/** A descendant's fee and its number of outputs, which its outspends answer must match. */
function descendantOf(
  txid: string,
  tx: unknown
): (UnconfirmedDescendant & { outputCount: number }) | null {
  if (!isRecord(tx) || tx.txid !== txid) return null;
  if (typeof tx.fee !== 'number' || !Number.isSafeInteger(tx.fee) || tx.fee < 0) return null;
  if (!Array.isArray(tx.vout) || tx.vout.length === 0) return null;
  return { txid, feeSats: tx.fee, outputCount: tx.vout.length };
}

function blocked(reason: BlockReason, detail: string): ReplacementDescendants {
  return { status: 'blocked', reason, detail };
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The spenders of each txid in `level`, read in batches the endpoint accepts. */
async function spendersOfLevel(
  level: string[],
  outputCounts: Map<string, number>,
  port: DescendantReadPort
): Promise<string[] | ReplacementDescendants> {
  const found: string[] = [];
  for (const batch of chunks(level, OUTSPENDS_BATCH_LIMIT)) {
    let answer: unknown;
    try {
      answer = await port.outspends(batch);
    } catch (err) {
      return blocked(
        'read-failed',
        `outspends: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (!Array.isArray(answer) || answer.length !== batch.length) {
      return blocked('read-failed', 'outspends: an answer per txid was expected');
    }
    for (const [i, spends] of answer.entries()) {
      const txids = unconfirmedSpenders(spends, outputCounts.get(batch[i]) ?? 0);
      if (txids === null) return blocked('read-failed', 'outspends: unreadable spend');
      found.push(...txids);
    }
  }
  return found;
}

/**
 * Every unconfirmed descendant of `rootTxid` with its fee, and their summed
 * fee, or why the replacement is blocked. `rootOutputCount` is the number of
 * outputs of the transaction being replaced.
 */
export async function readUnconfirmedDescendants(
  rootTxid: string,
  rootOutputCount: number,
  port: DescendantReadPort
): Promise<ReplacementDescendants> {
  const seen = new Set([rootTxid]);
  const outputCounts = new Map([[rootTxid, rootOutputCount]]);
  const descendants: UnconfirmedDescendant[] = [];
  // Each descendant's inputs, checked for a reveal once the whole set is known:
  // a reveal can spend a shallower transaction too and be read before its commit.
  const inputsOf = new Map<string, Parameters<typeof spendsOutputIntoEnvelope>[0]['vin']>();
  let level = [rootTxid];
  while (level.length > 0) {
    const spenders = await spendersOfLevel(level, outputCounts, port);
    if (!Array.isArray(spenders)) return spenders;
    // A child spending two outputs of one parent is listed twice.
    const next = [...new Set(spenders)].filter(txid => !seen.has(txid));
    for (const txid of next) seen.add(txid);
    // The original plus its descendants are what the replacement evicts.
    if (seen.size > MAX_REPLACEMENT_CANDIDATES) {
      return blocked(
        'too-many',
        `more than ${MAX_REPLACEMENT_CANDIDATES} transactions would be replaced`
      );
    }
    for (const txid of next) {
      let tx: unknown;
      try {
        tx = await port.tx(txid);
      } catch (err) {
        return blocked(
          'read-failed',
          `tx ${txid}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      const descendant = descendantOf(txid, tx);
      if (descendant === null) return blocked('read-failed', `tx ${txid}: unreadable`);
      if (!isRecord(tx) || !Array.isArray(tx.vin))
        return blocked('read-failed', `tx ${txid}: no inputs`);
      const vin = tx.vin;
      const parents = [...seen].filter(parent => parent !== txid);
      // outspends named it a spender, so its inputs must spend the replaced set.
      const spendsReplaced = vin.some(
        input => isRecord(input) && typeof input.txid === 'string' && parents.includes(input.txid)
      );
      if (!spendsReplaced) {
        return blocked('read-failed', `tx ${txid}: spends none of the replaced transactions`);
      }
      inputsOf.set(txid, vin);
      outputCounts.set(txid, descendant.outputCount);
      descendants.push({ txid, feeSats: descendant.feeSats });
    }
    level = next;
  }
  for (const [txid, vin] of inputsOf) {
    for (const parent of seen) {
      if (parent !== txid && spendsOutputIntoEnvelope({ vin }, parent)) {
        return blocked('reveal', txid);
      }
    }
  }
  return {
    status: 'known',
    descendants,
    feeSats: descendants.reduce((sum, d) => sum + d.feeSats, 0),
  };
}

/**
 * The addresses a descendant's inputs spend from, or null when an input's
 * previous output is unreadable. Esplora names no address for a script without
 * one (P2PK, bare multisig); the wallet has no key of that kind.
 */
function spentAddresses(tx: Record<string, unknown>): string[] | null {
  if (!Array.isArray(tx.vin)) return null;
  const addresses: string[] = [];
  for (const input of tx.vin) {
    if (!isRecord(input) || !isRecord(input.prevout)) return null;
    const address = input.prevout.scriptpubkey_address;
    if (typeof address === 'string') addresses.push(address);
    else if (address !== undefined || typeof input.prevout.scriptpubkey !== 'string') return null;
  }
  return addresses;
}

/**
 * The unconfirmed descendants a replacement may evict, or why it may evict
 * none: one of them spends from an address of the wallet (the person's own
 * later transaction, which would disappear), or mints a cat (nLockTime 21).
 * `readOwnAddresses` answers null or rejects when the wallet cannot name its
 * addresses. It is asked only when there is a descendant, and since it can take
 * seconds, the descendants are read again after it.
 */
export async function readEvictableDescendants(
  rootTxid: string,
  rootOutputCount: number,
  port: DescendantReadPort,
  readOwnAddresses: () => Promise<ReadonlySet<string> | null>
): Promise<ReplacementDescendants> {
  const found = await readUnconfirmedDescendants(rootTxid, rootOutputCount, port);
  if (found.status === 'blocked' || found.descendants.length === 0) return found;

  const [read] = await Promise.allSettled([readOwnAddresses()]);
  const own = read.status === 'fulfilled' ? read.value : null;
  if (!own) return blocked('read-failed', 'own addresses');

  const txs = new Map<string, unknown>();
  const result = await readUnconfirmedDescendants(rootTxid, rootOutputCount, {
    outspends: txids => port.outspends(txids),
    async tx(txid) {
      const tx = await port.tx(txid);
      txs.set(txid, tx);
      return tx;
    },
  });
  if (result.status === 'blocked') return result;
  for (const { txid } of result.descendants) {
    const tx = txs.get(txid);
    const addresses = isRecord(tx) ? spentAddresses(tx) : null;
    if (!isRecord(tx) || addresses === null || typeof tx.locktime !== 'number') {
      return blocked('read-failed', `tx ${txid}: unreadable`);
    }
    if (addresses.some(address => own.has(address))) return blocked('own-spend', txid);
    if (tx.locktime === 21) return blocked('cat-mint', txid);
  }
  return result;
}

/**
 * Whether the replacement evicts a transaction now that `shown` does not name. One that is
 * gone since is no reason to stop: the replacement drops less then.
 */
export function evictsUnnamed(
  now: Extract<ReplacementDescendants, { status: 'known' }>,
  shown: Extract<ReplacementDescendants, { status: 'known' }>
): boolean {
  const named = new Set(shown.descendants.map(({ txid }) => txid));
  return now.descendants.some(({ txid }) => !named.has(txid));
}

/**
 * Why the dialog offers no replacement while the descendants are being read or
 * cannot be, as the sentence it shows.
 */
export function replacementDescendantsMessage(
  state: { status: 'loading' } | Extract<ReplacementDescendants, { status: 'blocked' }>
): string {
  if (state.status === 'loading') return 'Checking for transactions that spend this one…';
  if (state.reason === 'reveal') {
    return `A transaction that spends this one (${shortTxid(state.detail)}) is, or may be, a pending inscription reveal. Raising this fee would replace it and invalidate the signed reveal, which can leave the funds locked in the inscription's commit output. Wait until it confirms.`;
  }
  if (state.reason === 'own-spend') {
    return `The fee of this transaction cannot be raised, because your later transaction ${shortTxid(state.detail)} spends from it.`;
  }
  if (state.reason === 'cat-mint') {
    return 'The fee of this transaction cannot be raised, because a cat that is being minted depends on it.';
  }
  if (state.reason === 'too-many') {
    return `Raising this fee would replace more than ${MAX_REPLACEMENT_CANDIDATES} transactions at once, more than the network accepts.`;
  }
  return 'The transactions that spend this one could not be checked, so its fee cannot be raised safely now. Close this and try again in a moment.';
}

function shortTxid(txid: string): string {
  return `${txid.slice(0, 8)}…${txid.slice(-8)}`;
}

/**
 * What raising the fee drops, as the sentence the dialog shows before Submit,
 * or null when nothing spends the transaction. The network evicts every
 * descendant with the original; a payment the person made from its change
 * does not happen unless it is sent again.
 */
export function droppedDescendantsMessage(
  state: Extract<ReplacementDescendants, { status: 'known' }>
): string | null {
  const count = state.descendants.length;
  if (count === 0) return null;
  const txids = state.descendants.map(d => shortTxid(d.txid)).join(', ');
  const which = count === 1 ? 'transaction that spends' : `${count} transactions that spend`;
  return `Raising this fee also replaces the ${which} this one (${txids}). The network drops them; anything you sent in them has to be sent again.`;
}
