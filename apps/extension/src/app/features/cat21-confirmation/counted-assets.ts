import {
  type AssetConsentRequest,
  CatUtxoRefusedError,
  NAMED_ONE_BY_ONE_MAX,
  type ToldSentence,
  type UtxoAssetDetail,
  pickAnotherCoinSentence,
} from 'ordpool-sdk/core';

/** Whether every count in the sentences comes with its whole list (`SentenceCount.complete`). */
function countsEverything(sentences: readonly ToldSentence[]): boolean {
  return sentences.every(sentence => sentence.counts.every(count => count.complete));
}

type LeavingContents = Pick<AssetConsentRequest, 'statementDetails' | 'moreRareSats' | 'unchecked'>;

/**
 * Whether the coin carries more rare sats than the scan lists, with the listed ones at
 * hand. A coin read in part says so in `unchecked`, one read to the end in `moreRareSats`.
 */
function listsPartOfRareSats({
  moreRareSats,
  unchecked,
}: Omit<LeavingContents, 'statementDetails'>) {
  if (unchecked === null) return moreRareSats !== null && moreRareSats.items.length > 0;
  return (
    moreRareSats === null &&
    unchecked.moreRareSats === true &&
    unchecked.known.some(({ kind }) => kind === 'rare-sat')
  );
}

/**
 * Whether a person can confirm what leaves with the cat's coin. Every count comes with
 * its whole list, or the only open ones are of rare sats, of which the scan lists a part:
 * then the statement says "more than" the ones listed, and where the rest goes too.
 * A request that counts nothing passes as well, also one for a coin nobody could read to
 * the end, whose statement says that: a yes here is no proof that the coin was read.
 */
export function canBeConfirmed({ statementDetails, ...request }: LeavingContents): boolean {
  if (countsEverything(statementDetails)) return true;
  if (!listsPartOfRareSats(request)) return false;
  return statementDetails.every(({ counts }) =>
    counts.every(({ complete, kind }) => complete || kind === 'rare-sat')
  );
}

/**
 * Whether the scan found rare sats on a coin that it does not list, so nobody could say
 * which of them leave: a mint asks for another coin instead of a confirmation.
 */
export function hasUnlistedRareSats({
  moreRareSats,
  rareSat,
  rareSats,
}: Pick<UtxoAssetDetail, 'moreRareSats' | 'rareSat' | 'rareSats'>): boolean {
  return moreRareSats || (rareSat !== null && rareSats.length === 0);
}

/** A coin that cannot pay for a mint, and the sentence a person and an agent read about it. */
interface AnotherCoinNeeded {
  request: AssetConsentRequest;
  sentence: ToldSentence;
}

/**
 * The first request of a mint that no confirmation lifts, because it counts assets it
 * cannot list all of: nobody could say what leaves, so another coin has to pay. The
 * SDK's sentence names what a coin that was read carries, or says that it could not be
 * read. Null when a person can confirm every request. The window and the service ask here.
 */
export function anotherCoinNeeded(
  requests: readonly AssetConsentRequest[]
): AnotherCoinNeeded | null {
  const request = requests.find(({ statementDetails }) => !countsEverything(statementDetails));
  if (!request) return null;
  const unread = { text: unreadCoinSentence(request.outpoint), counts: [] };
  return { request, sentence: pickAnotherCoinSentence(request) ?? unread };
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
