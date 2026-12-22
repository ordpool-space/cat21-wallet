import { styled } from 'leather-styles/jsx';

import { CheckmarkIcon, CopyIcon } from '@leather.io/ui';

import type { OtherAddressFunds } from '@shared/cat21/other-address-funds';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';

interface Cat21OtherAddressFundsProps {
  funds: OtherAddressFunds;
}

/**
 * The sats of the account that cannot pay a cat action, and how to make them:
 * the shared sentence word for word, its address a button that copies it.
 */
export function Cat21OtherAddressFunds({ funds }: Cat21OtherAddressFundsProps) {
  const { onCopy, hasCopied } = useClipboard(funds.paymentAddress);
  const [before, after] = funds.message.split(funds.paymentAddress);
  return (
    <styled.p textStyle="body.02" overflowWrap="anywhere" data-testid="cat21-other-address-funds">
      {before}
      <styled.button
        type="button"
        onClick={onCopy}
        title={hasCopied ? 'Copied!' : 'Copy address'}
        display="inline"
        textAlign="left"
        textDecoration="underline"
        overflowWrap="anywhere"
        cursor="pointer"
        data-testid="cat21-other-address-copy"
      >
        {funds.paymentAddress}
        <styled.span display="inline-block" ml="space.01" verticalAlign="middle">
          {hasCopied ? <CheckmarkIcon variant="small" /> : <CopyIcon variant="small" />}
        </styled.span>
      </styled.button>
      {after}
    </styled.p>
  );
}
