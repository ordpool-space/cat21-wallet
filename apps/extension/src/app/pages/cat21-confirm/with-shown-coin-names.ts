import { canonicalInscriptionIds } from 'ordpool-sdk/core';

import {
  type CatUnitState,
  namesOnCoin,
} from '@app/features/cat21-confirmation/cat21-cat-unit.model';

/**
 * The names an ask or a bid from the popup's own forms carries at Approve:
 * the cat the person chose, plus every cat and ord inscription the dialog
 * showed on its coin before the click (ord's repeatable `--inscription`, as
 * `expectedCatIds` and `expectedInscriptionIds`), each once (`namesOnCoin`).
 * The service reads the coin again and refuses when it no longer carries
 * exactly these.
 *
 * While the dialog has not read the coin as movable, Approve is held
 * (`catUnitHoldsApprove`) and the intent keeps only the chosen cat, which the
 * service refuses for a coin carrying more.
 */
export function withShownCoinNames<
  T extends { expectedCatIds: string[]; expectedInscriptionIds: string[] },
>(intent: T, catUnit: CatUnitState): T {
  if (catUnit.status !== 'movable') return intent;
  const shown = namesOnCoin(catUnit.assets, intent.expectedCatIds);
  return {
    ...intent,
    expectedCatIds: [...shown.catIds],
    expectedInscriptionIds: canonicalInscriptionIds([
      ...intent.expectedInscriptionIds,
      ...shown.inscriptionIds,
    ]),
  };
}
