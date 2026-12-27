import {
  CatUtxoRefusedError,
  NAMED_ONE_BY_ONE_MAX,
  type ToldSentence,
  type UtxoAssetDetail,
} from 'ordpool-sdk/core';

/** Whether every count in the sentences comes with its whole list (`SentenceCount.complete`). */
export function countsEverything(sentences: readonly ToldSentence[]): boolean {
  return sentences.every(sentence => sentence.counts.every(count => count.complete));
}

/** The SDK's sentence for a coin nobody could read, without a way to confirm it. */
export function unreadCoinSentence(outpoint: string): string {
  return new CatUtxoRefusedError(outpoint, {
    reason: 'content-unknown',
    content: null,
    unknownCause: { kind: 'read-failed', detail: 'more on the coin than the scan lists' },
    catIds: [],
    inscriptionIds: [],
    unitSatpoint: null,
  }).userMessage;
}

/**
 * The runes of a coin whose lines stand on the screen, for the look-up of their
 * links. Behind a count there is none: opening a window asks nothing for a list
 * that may never be opened.
 */
export function runeNamesShown(assets: UtxoAssetDetail | undefined): string[] {
  const names = assets?.runeNames ?? [];
  return names.length > NAMED_ONE_BY_ONE_MAX ? [] : names;
}
