import { useState } from 'react';

import {
  type AssetConsent,
  type CoinLinkKind,
  consentGiven,
  defaultCoinLink,
} from 'ordpool-sdk/core';

import { Cat21AssetConsent } from '@app/features/cat21-confirmation/cat21-asset-consent';
import { Cat21CatUnitNotice } from '@app/features/cat21-confirmation/cat21-cat-unit-notice';
import {
  type CatUnitState,
  type ConsentOutlook,
  catCoinStaysOf,
  catUnitHoldsApprove,
  consentBoxShown,
  consentHoldsApprove,
  consentRequestOf,
  describeCatUnit,
  refusedAcceptLabel,
  shownCatUnit,
} from '@app/features/cat21-confirmation/cat21-cat-unit.model';
import { makeCat21ConfirmationCopy } from '@app/features/cat21-confirmation/cat21-confirmation-copy';
import { Cat21ConfirmationDialog } from '@app/features/cat21-confirmation/cat21-confirmation-dialog';
import { Cat21InfoLines } from '@app/features/cat21-confirmation/cat21-info-lines';
import type { Cat21Intent } from '@background/cat21/types';

interface ConsentDialogProps {
  intent: Cat21Intent;
  state: CatUnitState;
  /** What the dialog knows about the confirmation (`consentOutlookOf` in the route). */
  outlook: ConsentOutlook;
  /** What Approve passes on, as the route passes it to the service. */
  onApprove(consents: AssetConsent[]): void;
}

/**
 * A cat21 confirm dialog for a transfer or an accept, composed as the confirm
 * route composes it (`cat21-confirm-route.tsx`, pinned by the architecture
 * spec): the coin's notice with the confirmation box inside it, the
 * dialog's own empty consents, Approve held by `catUnitHoldsApprove` and
 * `consentHoldsApprove`, the lines for what stays below it, the accept label from `refusedAcceptLabel`, and
 * Approve passing the confirmed request's token.
 */
export function ConsentDialog({ intent, state, outlook, onApprove }: ConsentDialogProps) {
  const [consents, setConsents] = useState<AssetConsent[]>([]);
  const request = consentRequestOf(outlook);
  const copy = makeCat21ConfirmationCopy(intent, 12);
  function linkFor(kind: CoinLinkKind, ref: string) {
    return defaultCoinLink(kind, ref);
  }
  const view = describeCatUnit(shownCatUnit(state, outlook, false), linkFor, request);
  const stays = view?.kind === 'moves' || view?.kind === 'confirm' ? catCoinStaysOf(outlook) : [];
  const confirmed = request && consentGiven(request, consents) ? [{ token: request.token }] : [];
  return (
    <Cat21ConfirmationDialog
      copy={{
        ...copy,
        approveButtonLabel: refusedAcceptLabel(intent, state) ?? copy.approveButtonLabel,
      }}
      fundingNotice={
        view ? (
          <>
            <Cat21CatUnitNotice
              view={view}
              consent={
                consentBoxShown(view, request) && request ? (
                  <Cat21AssetConsent
                    request={request}
                    linkFor={linkFor}
                    consents={consents}
                    onChange={setConsents}
                  />
                ) : undefined
              }
              onTryAgain={null}
            />
            <Cat21InfoLines lines={stays} linkFor={linkFor} testId="cat21-cat-unit-stays" />
          </>
        ) : null
      }
      approveDisabled={catUnitHoldsApprove(state) || consentHoldsApprove(state, outlook, consents)}
      onApprove={() => onApprove(confirmed)}
      onReject={() => undefined}
      shown=""
      onOpenLimits={null}
    />
  );
}
