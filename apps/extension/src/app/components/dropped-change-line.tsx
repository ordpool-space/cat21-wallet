import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { styled } from 'leather-styles/jsx';

import { useValueText } from '@app/features/psbt-signer/hooks/use-amount-text';

/** Says which part of a shown fee is change too small to be an output. Nothing without any. */
export function DroppedChangeLine({ sats }: { sats: number }) {
  const dollars = useValueText()(BigInt(sats));
  if (!sats) return null;
  return (
    <styled.p
      color="ink.text-subdued"
      textStyle="body.02"
      data-testid={SendCryptoAssetSelectors.DroppedChange}
    >
      This includes {sats} {sats === 1 ? 'sat' : 'sats'}
      {dollars && ` (${dollars})`} of change that is too small to send back to you.
    </styled.p>
  );
}
