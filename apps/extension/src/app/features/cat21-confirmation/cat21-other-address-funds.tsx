import { styled } from 'leather-styles/jsx';

import { CheckmarkIcon, CopyIcon } from '@leather.io/ui';

import type { OtherAddressFunds } from '@shared/cat21/other-address-funds';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';

interface Cat21OtherAddressFundsProps {
  funds: OtherAddressFunds;
}

/**
 * The sats of the account that cannot pay a cat action, and how to make them:
 * the shared sentence word for word, its address in a button that copies it (the
 * full stop sits in the button too, so it never stands on a line of its own).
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
        textAlign="left"
        wordBreak="break-all"
        cursor="pointer"
        data-testid="cat21-other-address-copy"
      >
        <styled.span display="inline-block" mr="space.01" verticalAlign="middle">
          {hasCopied ? <CheckmarkIcon variant="small" /> : <CopyIcon variant="small" />}
        </styled.span>
        <styled.span textDecoration="underline" data-testid="cat21-other-address">
          {funds.paymentAddress}
        </styled.span>
        {after}
      </styled.button>
    </styled.p>
  );
}
