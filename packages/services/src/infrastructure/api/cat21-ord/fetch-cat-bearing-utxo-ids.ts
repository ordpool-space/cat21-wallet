import type { ApiRequestOptions } from '../types';
import type { OrdOutput } from './cat21-ord-api.schema';

/**
 * The single cat21-ord capability `fetchCatBearingUtxoIds` needs: probe one
 * output. Typing it structurally (rather than against the full
 * `Cat21OrdApiClient` class) keeps this module free of the DI decorators, so the
 * flagship safety helper can be imported and tested without standing up the
 * inversify container, cache, and rate-limiter. A real `Cat21OrdApiClient`
 * satisfies it.
 */
export interface Cat21OutputProbe {
  fetchOutput(outpoint: string, options?: ApiRequestOptions): Promise<OrdOutput>;
}

interface OutpointRef {
  txid: string;
  vout: number;
}

/** A coin the probe could not check, and why, in words fit to show a user. */
interface UncheckedOutpoint<T extends OutpointRef = OutpointRef> {
  id: T;
  cause: string;
}

/**
 * What the probe found per coin. Both lists are held back from spending: a
 * cat-bearing coin because it carries a cat, an unchecked one because nobody
 * knows whether it does. A coin in neither list answered cat-free.
 */
export interface CatProbeOutcome<T extends OutpointRef = OutpointRef> {
  catBearing: T[];
  unchecked: UncheckedOutpoint<T>[];
}

/** `/output` probes one call keeps open at once against cat21-ord. */
const maxOpenOutputProbes = 8;

/** Why an output that answered 200 counts as unchecked. */
export const notIndexedCause = 'cat21-ord has not indexed this coin yet';

/**
 * Why a probe that threw could not check the coin: the HTTP status when the
 * server answered, else that it gave no usable answer. Never the outpoint or
 * the request URL.
 */
function probeFailureCause(error: unknown): string {
  const status = httpStatusOf(error);
  if (status !== null) return `cat21-ord answered HTTP ${status}`;
  if (error instanceof Error && error.name === 'ZodError') {
    return 'cat21-ord answered in an unexpected shape';
  }
  return 'cat21-ord did not answer';
}

/** The HTTP status of a failed request that got an answer, read by shape. */
function httpStatusOf(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('response' in error)) return null;
  const { response } = error;
  if (typeof response !== 'object' || response === null || !('status' in response)) return null;
  return typeof response.status === 'number' ? response.status : null;
}

type ProbeAnswer = { kind: 'clean' } | { kind: 'cat' } | { kind: 'unchecked'; cause: string };

/**
 * Phase 3.0 safety helper: tells which of the given UTXOs hold cats and which
 * could not be checked. Used by `UtxosService.getDescriptorUtxos` (mainnet) to
 * ensure the BTC send flow never picks a cat-bearing or unchecked UTXO as a
 * payment input.
 *
 * On the wire this is one `/output/<txid>:<vout>` query per UTXO, at most
 * `maxOpenOutputProbes` open at once and queued through the cat21-ord
 * rate-limiter, so a wallet with many UTXOs does not send them all at once.
 * A per-UTXO probe is more conservative than a per-address scan: it
 * tolerates address-reuse, multi-cat outputs, and not-yet-indexed receive
 * addresses correctly.
 *
 * The `out.cats` check reads the wire field as cat21-ord actually emits it:
 * its response-rewriting middleware renames ord's `inscriptions` to `cats` in
 * JSON, so the upstream name never arrives. A non-empty array means the output
 * holds a cat.
 *
 * `out.indexed` gates that read. cat21-ord answers 200 with an empty `cats`
 * both for a genuinely cat-free output AND for one it has not caught up to (a
 * lagging / restarting / reorged indexer), and the two are byte-identical. An
 * `indexed: false` answer is "no answer", not "no cat", so a cat that just
 * landed would read as cat-free and the BTC send flow would spend it for fees.
 * An unindexed output is therefore unchecked, the same as a thrown probe.
 *
 * Failure mode: if cat21-ord cannot be reached, the per-UTXO probe throws, or
 * the output is not yet indexed, the UTXO is unchecked, with the cause. The
 * caller holds an unchecked UTXO back exactly like a cat-bearing one: if we
 * cannot verify a UTXO is cat-free, we don't risk spending a cat by mistake.
 * Only an aborted `options.signal` rejects: the caller stopped waiting, which
 * says nothing about any coin.
 */
export async function fetchCatBearingUtxoIds<T extends OutpointRef>(
  client: Cat21OutputProbe,
  utxos: T[],
  options: ApiRequestOptions = {}
): Promise<CatProbeOutcome<T>> {
  if (utxos.length === 0) return { catBearing: [], unchecked: [] };

  async function probeOne(utxo: T): Promise<ProbeAnswer> {
    try {
      const out = await client.fetchOutput(`${utxo.txid}:${utxo.vout}`, options);
      if (out.indexed !== true) return { kind: 'unchecked', cause: notIndexedCause };
      return out.cats.length > 0 ? { kind: 'cat' } : { kind: 'clean' };
    } catch (error) {
      if (options.signal?.aborted) throw error;
      return { kind: 'unchecked', cause: probeFailureCause(error) };
    }
  }

  // `probeOne` rejects only on the caller's abort, so every UTXO gets its
  // answer, in input order.
  const answers: ProbeAnswer[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    while (next < utxos.length) {
      const index = next;
      next += 1;
      answers[index] = await probeOne(utxos[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(maxOpenOutputProbes, utxos.length) }, worker));

  // Only a `clean` answer frees a UTXO; a missing answer withholds it.
  const catBearing: T[] = [];
  const unchecked: UncheckedOutpoint<T>[] = [];
  utxos.forEach((utxo, index) => {
    const answer: ProbeAnswer = answers[index] ?? { kind: 'unchecked', cause: 'not probed' };
    if (answer.kind === 'cat') catBearing.push(utxo);
    if (answer.kind === 'unchecked') unchecked.push({ id: utxo, cause: answer.cause });
  });
  return { catBearing, unchecked };
}
