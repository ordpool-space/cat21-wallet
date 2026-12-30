import {
  NotReplacedInputError,
  type UtxoClassification,
  classifyOutpoint,
  classifyReplacedInput,
  contentScanVerdictOf,
} from 'ordpool-sdk/core';

import { createCoinCheckLine } from './coin-check-line';
import { endingFetch } from './ending-fetch';
import type { ContentIndexEndpoints } from './plain-send-coins.types';

/**
 * How long the indexes have for one coin. Each request of the check has as long, so the
 * line below sees a silence before the SDK ends the request.
 */
const COIN_CHECK_MS = 60_000;

/**
 * Coins are checked a few at a time, one line for everything in this window
 * or service worker. An account can hold many coins, and an action, a send
 * and a fee bump each check all of theirs. The number is that of the SDK's own
 * scanner (`AUTO_SCAN_CONCURRENCY` in `utxo-content-scanner.service.ts`).
 */
const line = createCoinCheckLine({ atOnce: 5, checkMs: COIN_CHECK_MS, lastTryMs: 10_000 });

/** For a lock, another account and another network: which coins had no answer is forgotten. */
export const forgetCoinOrder = line.forgetOrder;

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
 * A check waits for its turn (`createCoinCheckLine`). It rejects without an answer 60 s
 * after its start, and when the caller's `signal` is aborted: a check still
 * waiting then never starts. While the index is silent it rejects earlier, also
 * unasked. A rejected check never counts as clean, and the next one asks anew.
 */
export async function classifyOutpointAt(
  outpoint: string,
  indexes: ContentIndexEndpoints,
  { signal }: { signal?: AbortSignal } = {}
): Promise<UtxoClassification> {
  return line.checkInTurn(
    `${indexes.ordApiUrl} ${indexes.cat21OrdApiUrl} ${outpoint}`,
    async request =>
      contentScanVerdictOf(
        await classifyOutpoint(outpoint, {
          ...indexes,
          fetch: endingFetch,
          signal: request,
          timeoutMs: COIN_CHECK_MS,
        })
      ),
    signal
  );
}

/**
 * Who spends an input that the pending transaction does not spend (any more);
 * `spentBy` is null for nobody, `height` while the spender waits.
 */
export interface OtherSpender {
  spentBy: string | null;
  height: number | null;
}

interface ReplacedInputOptions {
  /** The bitcoin API of the network, which says who spends the coin. */
  esploraApiUrl: string;
  /** The pending transaction whose input is read. */
  pendingTxid: string;
  signal?: AbortSignal;
}

/**
 * The content of one input of a pending transaction that is replaced
 * (`classifyReplacedInput`): that transaction's own spend does not count
 * against the coin. When the bitcoin API names anybody else as the spender, or
 * the transaction in a block, the answer is that spender. It waits in the same
 * line as every coin check, under a name of its own: when it has no answer, that
 * moves only the next read of this kind back, not the check of the same coin as
 * one to spend.
 */
export async function classifyReplacedInputAt(
  outpoint: string,
  indexes: ContentIndexEndpoints,
  { esploraApiUrl, pendingTxid: replacedTxid, signal }: ReplacedInputOptions
): Promise<UtxoClassification | OtherSpender> {
  return line.checkInTurn(
    `${indexes.ordApiUrl} ${indexes.cat21OrdApiUrl} ${outpoint} replaced ${replacedTxid} ${esploraApiUrl}`,
    async request => {
      try {
        return await classifyReplacedInput(outpoint, {
          ...indexes,
          esploraApiUrl,
          replacedTxid,
          fetch: endingFetch,
          signal: request,
          timeoutMs: COIN_CHECK_MS,
        });
      } catch (error) {
        if (error instanceof NotReplacedInputError)
          return { spentBy: error.spentBy, height: error.height };
        throw error;
      }
    },
    signal
  );
}
