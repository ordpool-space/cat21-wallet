import { styled } from 'leather-styles/jsx';

/* HACK -- Cat21: which rate the amount of a "send max" stands for. */
const sendMaxLines = {
  standard: 'Amount at the standard fee rate. The fee you choose changes it.',
  chosen: 'Amount at the chosen fee rate.',
};

interface ChooseFeeSubtitleProps {
  isSendingMax: boolean;
  isRateChosen: boolean;
}
/* HACK -- Cat21: "send max" names the rate its amount stands for. Upstream:
export function ChooseFeeSubtitle({ isSendingMax }: { isSendingMax: boolean }) {
  const subtitle = isSendingMax ? (
    'Chosen fee will affect your sending amount'
  ) : (
*/
export function ChooseFeeSubtitle({ isSendingMax, isRateChosen }: ChooseFeeSubtitleProps) {
  const subtitle = isSendingMax ? (
    sendMaxLines[isRateChosen ? 'chosen' : 'standard']
  ) : (
    <>
      Fees are deducted from your balance <br /> and will not affect your sending amount
    </>
  );

  return (
    <styled.span color="ink.text-subdued" textAlign="center" textStyle="caption.01">
      {subtitle}
    </styled.span>
  );
}
