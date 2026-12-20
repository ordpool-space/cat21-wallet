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

/** A coin the probe could not check, and why, in words fit to show a user. */
export interface UncheckedOutpoint {
  id: { txid: string; vout: number };
  cause: string;
}

/**
 * What the probe found per coin. Both lists are held back from spending: a
 * cat-bearing coin because it carries a cat, an unchecked one because nobody
 * knows whether it does.
 */
export interface CatProbeOutcome {
  catBearing: { txid: string; vout: number }[];
  unchecked: UncheckedOutpoint[];
}

/** `/output` probes one call keeps open at once against cat21-ord. */
const maxOpenOutputProbes = 8;

/**
 * Phase 3.0 safety helper: returns the subset of given UTXOs that hold cats.
 * Used by `UtxosService.getDescriptorUtxos` (mainnet) to ensure the BTC send
 * flow never picks a cat-bearing UTXO as a payment input.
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
 * Treating an unindexed output as cat-bearing closes that, the same way a
 * thrown probe does.
 *
 * Failure mode: if cat21-ord cannot be reached, the per-UTXO probe throws, or
 * the output is not yet indexed, the safe answer is "treat the UTXO as
 * cat-bearing", so the BTC send flow will not touch it. This is the right
 * default: if we cannot verify a UTXO is cat-free, we don't risk spending a cat
 * by mistake.
 */
export async function fetchCatBearingUtxoIds(
  client: Cat21OutputProbe,
  utxos: { txid: string; vout: number }[],
  options: ApiRequestOptions = {}
): Promise<{ txid: string; vout: number }[]> {
  if (utxos.length === 0) return [];

  async function hasCat(utxo: { txid: string; vout: number }): Promise<boolean> {
    try {
      const out = await client.fetchOutput(`${utxo.txid}:${utxo.vout}`, options);
      return out.indexed !== true || out.cats.length > 0;
    } catch {
      return true;
    }
  }

  // `hasCat` never rejects, so every UTXO gets its answer, in input order.
  const answers: boolean[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    while (next < utxos.length) {
      const index = next;
      next += 1;
      answers[index] = await hasCat(utxos[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(maxOpenOutputProbes, utxos.length) }, worker));

  // Only an answer of `false` frees a UTXO; anything else withholds it.
  return utxos.filter((_utxo, index) => answers[index] !== false);
}
