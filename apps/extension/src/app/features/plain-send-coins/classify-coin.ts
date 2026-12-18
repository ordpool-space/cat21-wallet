import { type UtxoClassification, classifyOutpoint } from 'ordpool-sdk/core';

import { classifyOutpointVerdict } from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';

import type { ContentIndexEndpoints } from './plain-send-coins.types';

/**
 * The four-class content scan of one outpoint against the given indexes: the
 * SDK's `classifyOutpoint` (full ord for inscriptions, runes and rare sats;
 * cat21-ord for cats), its answer mapped by `classifyOutpointVerdict`. Rejects
 * on a failed read and on an output ord has not indexed, so a caller never
 * reads either as clean. The cat21 ports (`ordContentPorts`) and the plain
 * send's coin scan both run it.
 */
export async function classifyOutpointAt(
  outpoint: string,
  indexes: ContentIndexEndpoints
): Promise<UtxoClassification> {
  return classifyOutpointVerdict(outpoint, await classifyOutpoint(outpoint, indexes));
}
