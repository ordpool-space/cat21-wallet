import type { OfferNames } from '@app/features/cat21-confirmation/cat21-cat-unit.model';
import { humanizeCat21Error } from '@app/features/cat21-confirmation/cat21-error-copy';
import type { Cat21RpcService } from '@background/cat21/cat21-rpc.service';
import type { Cat21Transport } from '@background/cat21/mode-resolver';

import type { DeclaredCat21Intent } from './declared-cat21-intent';

/**
 * The names the dialog checks an offer's coin against before Approve, or null
 * for an action that is no offer (mint, transfer):
 *
 * - the popup's own listing and bid forms (`popup`) name the chosen cat, and
 *   everything else the dialog shows on its coin goes with it, as execute
 *   names it (`withShownCoinNames`);
 * - an accept, and an agent's request, name their items themselves: the names
 *   as the SDK gate normalised them, the ones execute checks. When the gate
 *   refuses the names or the cat id, its sentence shows before the click. A
 *   gate refusal for another reason leaves the names to the chosen cat and
 *   what the dialog shows, and Approve answers that reason, as for any request.
 */
export function offerNamesFor(
  declared: DeclaredCat21Intent | null,
  transport: Cat21Transport,
  service: Pick<Cat21RpcService, 'offerNames'>
): OfferNames | null {
  if (declared == null) return null;
  if (declared.kind === 'mint' || declared.kind === 'transfer') return null;
  const chosenCatId =
    declared.kind === 'accept_offer' ? declared.intent.expectedCatId : declared.intent.catId;
  const shown: OfferNames = { source: 'coin', chosenCatId };
  if (transport === 'popup' && declared.kind !== 'accept_offer') return shown;
  const gated = service.offerNames(declared);
  if (gated.ok) return { source: 'request', names: gated.names };
  const denial = gated.result;
  if (denial.ok) return shown;
  const detail = denial.value.detail ?? '';
  if (!namesOrCatIdRefused(detail)) return shown;
  return { source: 'invalid', message: humanizeCat21Error(denial.value.reason, detail) };
}

/** The gate refused the names or the offer's cat id, which the dialog's check is built from. */
function namesOrCatIdRefused(detail: string): boolean {
  return ['expected-inscription-', 'expected-cat-id-', 'cat-id-'].some(code =>
    detail.startsWith(code)
  );
}
