import { useLocation, useNavigate } from 'react-router';

import { btcAsset } from '@leather.io/constants';
import type { AccountAddresses, AccountId } from '@leather.io/models';
import { BtcAvatarIcon } from '@leather.io/ui';
import { createMoney, sumMoney } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';

import { copyToClipboard } from '@app/common/utils/copy-to-clipboard';
import { useToast } from '@app/features/toasts/use-toast';
import { useActivityByAsset } from '@app/query/activity/activity.query';
import {
  useNativeSegwitBtcAccountBalance,
  useTaprootBtcAccountBalance,
} from '@app/query/bitcoin/balance/btc-balance.hooks';
import { useHasDollarValue } from '@app/query/common/market-data/vendors/ordpool-market-data.query';

import { BitcoinTokenDetailsLayout } from './bitcoin-token-details.layout';
import { useTokenMarketInfo } from './hooks/use-token-market-info';
import { TokenDetailsError } from './token-details-error';
import { TokenDetailsLoading } from './token-details-loading';

/* HACK -- Cat21: the activity the page shows: what it read, the reason a
   failed read gives, that a first read waiting for the network has no answer,
   or none yet while the first read runs. */
function readActivity(query: ReturnType<typeof useActivityByAsset>) {
  if (query.data?.length) return query.data;
  if (query.isError) {
    return { unavailable: query.error.message, onRetry: () => void query.refetch() };
  }
  if (query.isPaused && !query.data) {
    const unavailable = 'Your activity could not be read.';
    return { unavailable, onRetry: () => void query.refetch() };
  }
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
  // HACK -- Cat21: no price rows where the coins have no value in dollars.
  const hasPriceRows = useHasDollarValue();
  const activityQuery = useActivityByAsset(account, btcAsset);

  function handleCopyAddress(address: string) {
    void copyToClipboard(address);
    toast.success('Address copied to clipboard');
  }

  function handleOpenReceive() {
    void navigate(`/${RouteUrls.ReceiveBtc}`, { state: { backgroundLocation: location } });
  }

  /* HACK -- Cat21: the page needs the balances, not the price. Upstream also
     waits for `marketInfo.isLoading` and fails with `marketInfo.hasError`. */
  const isLoading = nativeSegwitBalance.state === 'loading' || taprootBalance.state === 'loading';

  const hasError = nativeSegwitBalance.state === 'error' || taprootBalance.state === 'error';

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

  // HACK -- Cat21: no dollar value while no price is known.
  const nativeQuote = nativeSegwitBalance.value.quote;
  const taprootQuote = taprootBalance.value.quote;
  const fiatBalance =
    nativeQuote && taprootQuote
      ? sumMoney([nativeQuote.totalBalance, taprootQuote.totalBalance])
      : undefined;

  const nativeSegwitAddress = account.bitcoin?.zeroIndexNativeSegwitPayerAddress;
  const taprootAddress = account.bitcoin?.zeroIndexTaprootPayerAddress;

  const balances = [
    {
      title: 'Native Segwit',
      address: nativeSegwitAddress,
      btcBalance: nativeSegwitBalance.value.btc.availableBalance,
      fiatBalance: nativeQuote?.availableBalance,
      // HACK -- Cat21: the coins the cat probe could not check.
      unchecked: nativeSegwitBalance.value.unchecked,
      onPressAddress: nativeSegwitAddress
        ? () => handleCopyAddress(nativeSegwitAddress)
        : undefined,
      onPressRow: handleOpenReceive,
    },
    {
      title: 'Taproot',
      address: taprootAddress,
      btcBalance: taprootBalance.value.btc.availableBalance,
      fiatBalance: taprootQuote?.availableBalance,
      // HACK -- Cat21: the coins the cat probe could not check.
      unchecked: taprootBalance.value.unchecked,
      onPressAddress: taprootAddress ? () => handleCopyAddress(taprootAddress) : undefined,
      onPressRow: handleOpenReceive,
    },
  ];

  return (
    <BitcoinTokenDetailsLayout
      icon={<BtcAvatarIcon size="xl" />}
      totalBalance={totalBalance}
      fiatBalance={fiatBalance}
      hasPriceRows={hasPriceRows}
      price={marketInfo.price}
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
