import { canonicalInscriptionIds } from 'ordpool-sdk/core';

import type { CatUnitState } from '@app/features/cat21-confirmation/cat21-cat-unit.model';

/**
 * The names a listing or a bid from the popup's own forms carries at Approve:
 * the cat the person chose, plus every cat and ord inscription the dialog
 * showed on its coin before the click (ord's repeatable `--inscription`), in
 * ord's spelling and order, each once (a lockTime-21 reveal is a cat and an
 * ord inscription under one id). The service reads the coin again and
 * refuses when it no longer carries exactly these.
 *
 * While the dialog has not read the coin as movable, Approve is held
 * (`catUnitHoldsApprove`) and the intent keeps only the chosen cat, which the
 * service refuses for a coin carrying more.
 */
export function withShownCoinNames<T extends { expectedInscriptionIds: string[] }>(
  intent: T,
  catUnit: CatUnitState
): T {
  if (catUnit.status !== 'movable') return intent;
  return {
    ...intent,
    expectedInscriptionIds: canonicalInscriptionIds([
      ...intent.expectedInscriptionIds,
      ...catUnit.assets.map(asset => asset.id),
    ]),
  };
}
