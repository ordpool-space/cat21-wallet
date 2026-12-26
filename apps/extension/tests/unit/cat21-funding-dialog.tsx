import { render } from '@testing-library/react';

import { makeCat21ConfirmationCopy } from '@app/features/cat21-confirmation/cat21-confirmation-copy';
import { Cat21ConfirmationDialog } from '@app/features/cat21-confirmation/cat21-confirmation-dialog';
import { Cat21FundingNotice } from '@app/features/cat21-confirmation/cat21-funding-notice';
import {
  type FundingPreviewState,
  type FundingViewContext,
  describeFundingNotice,
  describeFundingPicker,
  isApproveBlocked,
} from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import { Cat21FundingPicker } from '@app/features/cat21-confirmation/cat21-funding-picker';

const mintCopy = makeCat21ConfirmationCopy(
  { recipient: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', feeRate: 5, mode: 'manual' },
  null
);

/**
 * A cat21 mint confirm dialog over a funding preview, composed as the confirm
 * route composes it: the notice and the coin list in the notice slot, Approve
 * held by the same model (`isApproveBlocked`). The list is open when the
 * preview holds Approve for a pick, or when `openPicker` says the person
 * opened it.
 */
export function renderFundingDialog(
  state: FundingPreviewState,
  context: FundingViewContext,
  openPicker = false
) {
  const model = describeFundingNotice(state);
  const picker = describeFundingPicker(state, context);
  render(
    <Cat21ConfirmationDialog
      copy={mintCopy}
      fundingNotice={
        <>
          <Cat21FundingNotice
            model={model}
            limitReason={null}
            limitTitle={null}
            onTryAgain={null}
            context={context}
            onChooseCoin={() => undefined}
          />
          {picker ? (
            <Cat21FundingPicker
              model={picker}
              open={openPicker || picker.mustChoose}
              onPick={() => undefined}
              onScan={() => undefined}
            />
          ) : null}
        </>
      }
      approveDisabled={isApproveBlocked(model)}
      onApprove={() => undefined}
      shown=""
      onReject={() => undefined}
      onOpenLimits={null}
    />
  );
}
