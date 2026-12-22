import { styled } from 'leather-styles/jsx';

import type { OtherAddressFunds } from '@shared/cat21/other-address-funds';

interface Cat21OtherAddressFundsProps {
  funds: OtherAddressFunds;
}

/** The sats of the account that cannot pay a cat action, and how to make them. */
export function Cat21OtherAddressFunds({ funds }: Cat21OtherAddressFundsProps) {
  return (
    <styled.p textStyle="body.02" overflowWrap="anywhere" data-testid="cat21-other-address-funds">
      {funds.message}
    </styled.p>
  );
}
