import { useLocation, useNavigate } from 'react-router';

import { btcAsset } from '@leather.io/constants';
import type { AccountAddresses, AccountId } from '@leather.io/models';
import { BtcAvatarIcon } from '@leather.io/ui';
// HACK -- Cat21: also the sum of two values. Upstream: import { createMoney } from '@leather.io/utils';
import { createMoney, sumMoney } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';

import { copyToClipboard } from '@app/common/utils/copy-to-clipboard';
import { useToast } from '@app/features/toasts/use-toast';
import { useActivityByAsset } from '@app/query/activity/activity.query';
import {
  useNativeSegwitBtcAccountBalance,
  useTaprootBtcAccountBalance,
} from '@app/query/bitcoin/balance/btc-balance.hooks';

import { BitcoinBalanceNotRead } from './bitcoin-balance-not-read';
import { BitcoinTokenDetailsLayout } from './bitcoin-token-details.layout';
import { useTokenMarketInfo } from './hooks/use-token-market-info';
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

  /* HACK -- Cat21: the page needs no price and waits for none. Upstream:
  const isLoading =
    nativeSegwitBalance.state === 'loading' ||
    taprootBalance.state === 'loading' ||
    marketInfo.isLoading;

  const hasError =
    nativeSegwitBalance.state === 'error' ||
    taprootBalance.state === 'error' ||
    marketInfo.hasError;
  */
  const isLoading = nativeSegwitBalance.state === 'loading' || taprootBalance.state === 'loading';

  if (isLoading) {
    return <TokenDetailsLoading title="Bitcoin" />;
  }

  /* HACK -- Cat21: coins that could not be read are named so, with why and a way to read them
     again; the page itself exists. Upstream:
  if (hasError) {
    return <TokenDetailsError title="Bitcoin" />;
  }
  */
  if (nativeSegwitBalance.state === 'error') {
    return <BitcoinBalanceNotRead errorMessage={nativeSegwitBalance.errorMessage} />;
  }
  if (taprootBalance.state === 'error') {
    return <BitcoinBalanceNotRead errorMessage={taprootBalance.errorMessage} />;
  }

  if (nativeSegwitBalance.state !== 'success' || taprootBalance.state !== 'success') {
    return <TokenDetailsLoading title="Bitcoin" />;
  }

  const nativeBtc = nativeSegwitBalance.value.btc.totalBalance;
  const taprootBtc = taprootBalance.value.btc.totalBalance;
  const totalBalance = createMoney(nativeBtc.amount.plus(taprootBtc.amount), nativeBtc.symbol);

  /* HACK -- Cat21: no value in dollars without a price. Upstream:
  const nativeQuote = nativeSegwitBalance.value.quote.totalBalance;
  const taprootQuote = taprootBalance.value.quote.totalBalance;
  const fiatBalance = createMoney(nativeQuote.amount.plus(taprootQuote.amount), nativeQuote.symbol);
  */
  const nativeQuote = nativeSegwitBalance.value.quote;
  const taprootQuote = taprootBalance.value.quote;
  const fiatBalance =
    nativeQuote && taprootQuote && sumMoney([nativeQuote.totalBalance, taprootQuote.totalBalance]);

  const nativeSegwitAddress = account.bitcoin?.zeroIndexNativeSegwitPayerAddress;
  const taprootAddress = account.bitcoin?.zeroIndexTaprootPayerAddress;

  const balances = [
    {
      title: 'Native Segwit',
      address: nativeSegwitAddress,
      btcBalance: nativeSegwitBalance.value.btc.availableBalance,
      // HACK -- Cat21: upstream: fiatBalance: nativeSegwitBalance.value.quote.availableBalance,
      fiatBalance: nativeQuote && nativeQuote.availableBalance,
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
      // HACK -- Cat21: upstream: fiatBalance: taprootBalance.value.quote.availableBalance,
      fiatBalance: taprootQuote && taprootQuote.availableBalance,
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
      // HACK -- Cat21: null when no price is known. Upstream: price={marketInfo.price!}
      price={marketInfo.price ?? null}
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
