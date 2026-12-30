import { styled } from 'leather-styles/jsx';

import type { FeeChange } from './shown-transaction';

/** Why a send has to be approved again. */
const feeChangedText: Record<FeeChange, string> = {
  coins: 'Your coins changed, so the fee was calculated again. Check it and approve again.',
  rates: 'The fee rates changed, so the fee was calculated again. Check it and approve again.',
  both: 'Your coins and the fee rates changed, so the fee was calculated again. Check it and approve again.',
};

/** Says why the shown fee is another one, on the screen and to a screen reader at once. */
export function FeeChangedLine({ change }: { change: FeeChange }) {
  return (
    <styled.p pb="space.03" textStyle="body.02" role="alert" data-testid="fee-changed">
      {feeChangedText[change]}
    </styled.p>
  );
}
