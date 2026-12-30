import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';

import { btcAsset } from '@leather.io/constants';
/* HACK -- Cat21: the value in dollars can be missing (`PricedBtcBalance`). Upstream:
import type { AccountQuotedBtcBalance } from '@leather.io/services';
*/
import { BitcoinFilledCircleIcon, BtcAvatarIcon } from '@leather.io/ui';
import { type SerializedCryptoAssetId, getAssetId, serializeAssetId } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { CryptoAssetItemLayout } from '@app/components/crypto-asset-item/crypto-asset-item.layout';
import type { PricedBtcBalance } from '@app/query/bitcoin/balance/btc-balance.query';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

const btcAssetId = serializeAssetId(getAssetId(btcAsset));

interface BtcCryptoAssetItemProps {
  // HACK -- Cat21: upstream: balance: AccountQuotedBtcBalance;
  balance: PricedBtcBalance;
  isLoading: boolean;
  isLoadingAdditionalData?: boolean;
  onSelectAsset?(assetId: SerializedCryptoAssetId): void;
}
export function BtcCryptoAssetItem({
  balance,
  isLoading,
  onSelectAsset: _onSelectAsset,
  isLoadingAdditionalData,
}: BtcCryptoAssetItemProps) {
  const isPrivate = useIsPrivateMode();

  const icon = <BtcAvatarIcon size="xl" indicator={<BitcoinFilledCircleIcon variant="small" />} />;
  const dataTestId = CoreAssetSelectors.BtcAsset;
  const titleLeft = 'Bitcoin';
  const captionLeft = 'BTC';
  const onSelectAsset = _onSelectAsset ? () => _onSelectAsset(btcAssetId) : undefined;

  return (
    <CryptoAssetItemLayout
      availableBalance={balance.btc.totalBalance}
      captionLeft={captionLeft}
      /* HACK -- Cat21: no line in dollars without a price. Upstream:
      fiatBalance={formatCurrency(balance.quote.totalBalance)}
      */
      fiatBalance={balance.quote ? formatCurrency(balance.quote.totalBalance) : undefined}
      icon={icon}
      isLoading={isLoading}
      isLoadingAdditionalData={isLoadingAdditionalData}
      isPrivate={isPrivate}
      onSelectAsset={onSelectAsset}
      titleLeft={titleLeft}
      dataTestId={dataTestId}
    />
  );
}
