import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Flex } from 'leather-styles/jsx';

import { Caption } from '@leather.io/ui';

import { formatCurrency } from '@app/common/currency-formatter';
import {
  UncheckedCoinsLine,
  uncheckedAmountText,
} from '@app/components/balance/unchecked-coins-line';
import { LoadingRectangle } from '@app/components/loading-rectangle';
import { PrivateText } from '@app/components/privacy/private-text';
/* HACK -- Cat21: the three-state balance; an unread balance is unknown, not 0. Upstream:
import { useCurrentBtcBalanceWithFallback } from '@app/query/bitcoin/balance/btc-balance.hooks';
*/
import { useCurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';

/* HACK -- Cat21: the data-testid prefix of the unchecked state. */
const btcBalanceUncheckedPrefix = 'btc-balance-unchecked';

export function BtcBalance() {
  /* HACK -- Cat21: Upstream:
  const balance = useCurrentBtcBalanceWithFallback();
  */
  const balance = useCurrentBtcBalance();

  if (balance.state === 'loading') return <LoadingRectangle width="72px" height="14px" />;
  if (balance.state === 'unknown') {
    return (
      <Caption data-testid={SendCryptoAssetSelectors.BtcBalanceUnknownCaption}>
        Balance unknown
      </Caption>
    );
  }

  /* HACK -- Cat21: while a coin is unchecked the available amount is not
     known: "Unknown", why, and "Try again", never a number. */
  if (balance.unchecked.length > 0) {
    return (
      <Flex direction="column" alignItems="flex-end" gap="space.01">
        <Caption data-testid={`${btcBalanceUncheckedPrefix}-unknown`}>
          {uncheckedAmountText}
        </Caption>
        <UncheckedCoinsLine
          unchecked={balance.unchecked}
          testIdPrefix={btcBalanceUncheckedPrefix}
        />
      </Flex>
    );
  }

  return (
    <Caption>
      <PrivateText canClickToShow>{formatCurrency(balance.btc.availableBalance)}</PrivateText>
    </Caption>
  );
}
