import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';

import { Caption } from '@leather.io/ui';

import { formatCurrency } from '@app/common/currency-formatter';
import { LoadingRectangle } from '@app/components/loading-rectangle';
import { PrivateText } from '@app/components/privacy/private-text';
/* HACK -- Cat21: the three-state balance; an unread balance is unknown, not 0. Upstream:
import { useCurrentBtcBalanceWithFallback } from '@app/query/bitcoin/balance/btc-balance.hooks';
*/
import { useCurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';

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

  return (
    <Caption>
      <PrivateText canClickToShow>{formatCurrency(balance.btc.availableBalance)}</PrivateText>
    </Caption>
  );
}
