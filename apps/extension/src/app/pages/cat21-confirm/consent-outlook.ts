import type {
  CatUnitState,
  ConsentOutlook,
} from '@app/features/cat21-confirmation/cat21-cat-unit.model';
import type { FundingPreviewState } from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import type { AcceptBidConsent } from '@background/cat21/cat21-rpc.service';

import type { DeclaredCat21Intent } from './declared-cat21-intent';

/**
 * The inputs a transfer's confirmation request is computed for: the recipient,
 * the cat coin and the fee rate (the fee rate shapes the transaction the
 * request's token is bound to). A preview result counts only for the inputs it
 * carries this key for.
 */
export function transferConsentKey(
  recipient: string,
  catOutpoint: string,
  feeRate: number
): string {
  return JSON.stringify([recipient, catOutpoint, feeRate]);
}

/**
 * The key of the dialog's current transfer inputs: the declared intent's
 * recipient and fee rate, and the cat coin the dialog read. Null while the
 * coin is not read, and for every other action.
 */
export function currentTransferConsentKey(
  declared: DeclaredCat21Intent | null,
  catUnit: CatUnitState
): string | null {
  if (declared?.kind !== 'transfer' || !('outpoint' in catUnit)) return null;
  return transferConsentKey(declared.intent.recipient, catUnit.outpoint, declared.intent.feeRate);
}

/**
 * What the dialog knows about the confirmation, for the action the person may
 * confirm (`kind`, null when they may not):
 *
 * - an accept: the bid's own answer once read; until then, and for a bid without one
 *   (`acceptBidConsent`), unknown.
 * - a transfer: the finished preview's request, but only when the preview ran
 *   for the dialog's current inputs (`currentKey`); a preview still loading or
 *   failed, or one computed for other inputs (a stale or late result), is
 *   unknown.
 */
export function consentOutlookOf(
  kind: DeclaredCat21Intent['kind'] | null,
  fundingState: FundingPreviewState,
  acceptConsent: AcceptBidConsent | null,
  currentKey: string | null
): ConsentOutlook {
  if (kind === 'accept_bid') {
    return acceptConsent ? { status: 'known', ...acceptConsent } : { status: 'unknown' };
  }
  if (kind !== 'transfer' || !('picker' in fundingState) || currentKey === null) {
    return { status: 'unknown' };
  }
  if (fundingState.consentKey !== currentKey) return { status: 'unknown' };
  return {
    status: 'known',
    request: fundingState.assetConsentRequest ?? null,
    stays: fundingState.catCoinStays ?? [],
  };
}
