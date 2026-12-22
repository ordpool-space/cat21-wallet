import { type UtxoClassification, classifyOutpoint, contentScanVerdictOf } from 'ordpool-sdk/core';

import { readContentWithinLimit } from './content-read-signal';
import type { ContentIndexEndpoints } from './plain-send-coins.types';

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
 */
export async function classifyOutpointAt(
  outpoint: string,
  indexes: ContentIndexEndpoints
): Promise<UtxoClassification> {
  return readContentWithinLimit('scan', outpoint, async signal =>
    contentScanVerdictOf(await classifyOutpoint(outpoint, { ...indexes, signal }))
  );
}
