import { type UtxoClassification, classifyOutpoint, contentScanVerdictOf } from 'ordpool-sdk/core';

import { createCoinCheckLine } from './coin-check-line';
import type { ContentIndexEndpoints } from './plain-send-coins.types';

/**
 * Coins are checked a few at a time, one line for everything in this window
 * or service worker. An account can hold many coins, and an action, a send
 * and a fee bump each check all of theirs. The number is that of the SDK's own
 * scanner (`AUTO_SCAN_CONCURRENCY` in `utxo-content-scanner.service.ts`).
 */
const checkInTurn = createCoinCheckLine({ atOnce: 5, checkMs: 60_000 });

/**
 * The four-class content scan of one outpoint against the given indexes: the
 * SDK's `classifyOutpoint` (full ord for inscriptions, runes and rare sats;
 * cat21-ord for cats) read by the SDK's own rule (`contentScanVerdictOf`, the
 * rule of its `UtxoContentScanner`). Rejects on a failed read, on an answer
 * from another network than `indexes.contentScan` names, and on a coin whose
 * content is unknown with nothing found, so a caller never reads any of them
 * as clean; a coin with something found but the rest unchecked answers
 * has-assets marked `incomplete`. The cat21 ports (`ordContentPorts`) and the
 * plain send's coin scan both run it.
 *
 * A check waits for its turn (`checkInTurn`). It rejects without an answer 60 s
 * after its start, and when the caller's `signal` is aborted: a check still
 * waiting then never starts.
 */
export async function classifyOutpointAt(
  outpoint: string,
  indexes: ContentIndexEndpoints,
  { signal }: { signal?: AbortSignal } = {}
): Promise<UtxoClassification> {
  return checkInTurn(
    async request =>
      contentScanVerdictOf(await classifyOutpoint(outpoint, { ...indexes, signal: request })),
    signal
  );
}
