import { useLocation, useNavigate } from 'react-router';

import { btcAsset } from '@leather.io/constants';
import type { AccountAddresses, AccountId } from '@leather.io/models';
import { BtcAvatarIcon } from '@leather.io/ui';
import { createMoney } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';

import { copyToClipboard } from '@app/common/utils/copy-to-clipboard';
import { useToast } from '@app/features/toasts/use-toast';
import { useActivityByAsset } from '@app/query/activity/activity.query';
import {
  useNativeSegwitBtcAccountBalance,
  useTaprootBtcAccountBalance,
} from '@app/query/bitcoin/balance/btc-balance.hooks';

import { BitcoinTokenDetailsLayout } from './bitcoin-token-details.layout';
import { useTokenMarketInfo } from './hooks/use-token-market-info';
import { TokenDetailsError } from './token-details-error';
import { TokenDetailsLoading } from './token-details-loading';

/* HACK -- Cat21: the activity the page shows: what it read, the reason a
   failed read gives, or none yet while the first read runs. */
function readActivity(query: ReturnType<typeof useActivityByAsset>) {
  if (query.data) return query.data;
  if (query.isError) return { unavailable: query.error.message };
  return [];
}

interface BitcoinTokenDetailsProps {
  accountId: AccountId;
  account: AccountAddresses;
}
export function BitcoinTokenDetails({ accountId, account }: BitcoinTokenDetailsProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();

  const nativeSegwitBalance = useNativeSegwitBtcAccountBalance(accountId);
  const taprootBalance = useTaprootBtcAccountBalance(accountId);
  const marketInfo = useTokenMarketInfo(btcAsset);
  const activityQuery = useActivityByAsset(account, btcAsset);

  /* HACK -- Cat21: says that the address was copied only when it was: a person who pastes an
     older one gives out a wrong address. Upstream:
  function handleCopyAddress(address: string) {
    void copyToClipboard(address);
    toast.success('Address copied to clipboard');
  }
  */
  async function handleCopyAddress(address: string) {
    try {
      await copyToClipboard(address);
    } catch {
      toast.error('The address was not copied. Try again.');
      return;
    }
    toast.success('Address copied to clipboard');
  }

  function handleOpenReceive() {
    void navigate(`/${RouteUrls.ReceiveBtc}`, { state: { backgroundLocation: location } });
  }

  const isLoading =
    nativeSegwitBalance.state === 'loading' ||
    taprootBalance.state === 'loading' ||
    marketInfo.isLoading;

  const hasError =
    nativeSegwitBalance.state === 'error' ||
    taprootBalance.state === 'error' ||
    marketInfo.hasError;

  if (isLoading) {
    return <TokenDetailsLoading title="Bitcoin" />;
  }

  if (hasError) {
    return <TokenDetailsError title="Bitcoin" />;
  }

  if (nativeSegwitBalance.state !== 'success' || taprootBalance.state !== 'success') {
    return <TokenDetailsLoading title="Bitcoin" />;
  }

  const nativeBtc = nativeSegwitBalance.value.btc.totalBalance;
  const taprootBtc = taprootBalance.value.btc.totalBalance;
  const totalBalance = createMoney(nativeBtc.amount.plus(taprootBtc.amount), nativeBtc.symbol);

  const nativeQuote = nativeSegwitBalance.value.quote.totalBalance;
  const taprootQuote = taprootBalance.value.quote.totalBalance;
  const fiatBalance = createMoney(nativeQuote.amount.plus(taprootQuote.amount), nativeQuote.symbol);

  const nativeSegwitAddress = account.bitcoin?.zeroIndexNativeSegwitPayerAddress;
  const taprootAddress = account.bitcoin?.zeroIndexTaprootPayerAddress;

  const balances = [
    {
      title: 'Native Segwit',
      address: nativeSegwitAddress,
      btcBalance: nativeSegwitBalance.value.btc.availableBalance,
      fiatBalance: nativeSegwitBalance.value.quote.availableBalance,
      // HACK -- Cat21: the coins the cat probe could not check.
      unchecked: nativeSegwitBalance.value.unchecked,
      onPressAddress: nativeSegwitAddress
        ? () => void handleCopyAddress(nativeSegwitAddress)
        : undefined,
      onPressRow: handleOpenReceive,
    },
    {
      title: 'Taproot',
      address: taprootAddress,
      btcBalance: taprootBalance.value.btc.availableBalance,
      fiatBalance: taprootBalance.value.quote.availableBalance,
      // HACK -- Cat21: the coins the cat probe could not check.
      unchecked: taprootBalance.value.unchecked,
      onPressAddress: taprootAddress ? () => void handleCopyAddress(taprootAddress) : undefined,
      onPressRow: handleOpenReceive,
    },
  ];

  return (
    <BitcoinTokenDetailsLayout
      icon={<BtcAvatarIcon size="xl" />}
      totalBalance={totalBalance}
      fiatBalance={fiatBalance}
      price={marketInfo.price!}
      changePercent={marketInfo.changePercent}
      priceChangeDelta={marketInfo.priceChangeDelta}
      descriptionText={marketInfo.descriptionText}
      balances={balances}
      /* HACK -- Cat21: a failed read is unavailable, not an empty list. Upstream:
      activity={activityQuery.data ?? []}
      */
      activity={readActivity(activityQuery)}
    />
  );
}
