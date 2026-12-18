import type { AssetConsentRequest } from 'ordpool-sdk/core';

import type {
  CatUnitState,
  ConsentOutlook,
} from '@app/features/cat21-confirmation/cat21-cat-unit.model';
import type { FundingPreviewState } from '@app/features/cat21-confirmation/cat21-funding-notice.model';

import type { DeclaredCat21Intent } from './declared-cat21-intent';

/**
 * The inputs a transfer's confirmation request is computed for: the recipient,
 * the cat coin and the fee rate. A preview result counts only for the inputs
 * it carries this key for.
 */
export function transferConsentKey(
  _recipient: string,
  _catOutpoint: string,
  _feeRate: number
): string {
  throw new Error('transferConsentKey: specified, not built');
}

/** The key of the dialog's current transfer inputs; null while the coin is not read, and for other actions. */
export function currentTransferConsentKey(
  _declared: DeclaredCat21Intent | null,
  _catUnit: CatUnitState
): string | null {
  throw new Error('currentTransferConsentKey: specified, not built');
}

/**
 * What the dialog knows about the confirmation: an accept's request once read;
 * a transfer's finished preview request only when it ran for the dialog's
 * current inputs (`currentKey`); otherwise unknown.
 */
export function consentOutlookOf(
  _kind: DeclaredCat21Intent['kind'] | null,
  _fundingState: FundingPreviewState,
  _acceptRequest: AssetConsentRequest | null,
  _currentKey: string | null
): ConsentOutlook {
  throw new Error('consentOutlookOf: specified, not built');
}
