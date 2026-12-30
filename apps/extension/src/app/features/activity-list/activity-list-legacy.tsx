import { useMemo } from 'react';
import { Outlet } from 'react-router';

import { Box } from 'leather-styles/jsx';
import uniqby from 'lodash.uniqby';

import { LoadingSpinner } from '@app/components/loading-spinner';
import { useBitcoinPendingTransactions } from '@app/query/bitcoin/address/transactions-by-address.hooks';
import {
  useBitcoinTransactionsFailure,
  useGetBitcoinTransactionsByAddressListQuery,
} from '@app/query/bitcoin/address/transactions-by-address.query';
import { isFirstReadRunning } from '@app/services/fetch-state';
import {
  useHasCurrentBitcoinAccount,
  useZeroIndexTaprootAddress,
} from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';
import { useCurrentAccountNativeSegwitIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';

import { convertBitcoinTxsToListType } from './activity-list.utils';
import { ActivityEmpty } from './components/activity-empty';
import { ActivityUnavailable } from './components/activity-unavailable';
import { PendingTransactionList } from './components/pending-transaction-list/pending-transaction-list';
import { ActivityListTabWrapper } from './components/tab-wrapper';
import { TransactionList } from './components/transaction-list/transaction-list';

// TODO: temporary really ugly fix while we address conditional data problem of
// bitcoin sometimes being undefined
function useNsBitcoinAddress() {
  try {
    return useCurrentAccountNativeSegwitIndexZeroPayer().address;
  } catch {
    return '';
  }
}

function useTrBitcoinAddress() {
  try {
    return useZeroIndexTaprootAddress();
  } catch {
    return '';
  }
}

export function ActivityListLegacy() {
  const nsBitcoinAddress = useNsBitcoinAddress();
  const trBitcoinAddress = useTrBitcoinAddress();

  /* HACK -- Cat21: a first read still runs when the page is drawn anew. Upstream:
  const [
    { isLoading: isLoadingNsBitcoinTransactions, data: nsBitcoinTransactions = [] },
    { isLoading: isLoadingTrBitcoinTransactions, data: trBitcoinTransactions = [] },
  ] = useGetBitcoinTransactionsByAddressListQuery([nsBitcoinAddress, trBitcoinAddress]);
  */
  const [nsQuery, trQuery] = useGetBitcoinTransactionsByAddressListQuery([
    nsBitcoinAddress,
    trBitcoinAddress,
  ]);

  const { data: nsBitcoinTransactions = [] } = nsQuery;
  const { data: trBitcoinTransactions = [] } = trQuery;

  const [{ data: nsPendingTxs = [] }, { data: trPendingTxs = [] }] = useBitcoinPendingTransactions([
    nsBitcoinAddress,
    trBitcoinAddress,
  ]);
  const bitcoinPendingTxs = useMemo(
    () => uniqby([...nsPendingTxs, ...trPendingTxs], 'txid'),
    [nsPendingTxs, trPendingTxs]
  );

  const hasBitcoinAccounts = useHasCurrentBitcoinAccount();

  /* HACK -- Cat21: Upstream:
  const isLoading = isLoadingNsBitcoinTransactions || isLoadingTrBitcoinTransactions;
  */
  const nsFailure = useBitcoinTransactionsFailure(nsBitcoinAddress, nsQuery);
  const trFailure = useBitcoinTransactionsFailure(trBitcoinAddress, trQuery);
  const isLoading =
    (!nsFailure && isFirstReadRunning(nsQuery)) || (!trFailure && isFirstReadRunning(trQuery));

  /* HACK -- Cat21: an address of the account whose transactions are not known. Without a
     connection there is no failure to name. */
  const isUnavailable =
    (nsBitcoinAddress !== '' && !nsQuery.data) || (trBitcoinAddress !== '' && !trQuery.data);
  const unavailable = isUnavailable && (
    <ActivityUnavailable errorMessage={nsFailure?.message || trFailure?.message || ''} />
  );

  const transactionListBitcoinTxs = useMemo(() => {
    return convertBitcoinTxsToListType(
      uniqby([...nsBitcoinTransactions, ...trBitcoinTransactions], 'txid')
    );
  }, [nsBitcoinTransactions, trBitcoinTransactions]);

  // HACK -- Cat21: the list is bitcoin alone.
  const hasPendingTransactions = bitcoinPendingTxs.length > 0;
  const hasTransactions = transactionListBitcoinTxs.length > 0;

  const hasTxs = hasPendingTransactions || hasTransactions;

  if (isLoading)
    return (
      <ActivityListTabWrapper padContent>
        <LoadingSpinner />
        <Outlet />
      </ActivityListTabWrapper>
    );

  // HACK -- Cat21: a history that could not be read is not an empty one. Upstream: if (!hasTxs)
  if (!hasTxs && !unavailable)
    return (
      <ActivityListTabWrapper padContent>
        <ActivityEmpty />
        <Outlet />
      </ActivityListTabWrapper>
    );

  return (
    <>
      <ActivityListTabWrapper>
        {/* HACK -- Cat21: says so when the list lacks what could not be read. */}
        {unavailable && <Box pb="space.05">{unavailable}</Box>}
        {hasPendingTransactions && (
          <PendingTransactionList bitcoinTxs={hasBitcoinAccounts ? bitcoinPendingTxs : []} />
        )}
        {hasTransactions && (
          <TransactionList
            bitcoinTxs={hasBitcoinAccounts ? transactionListBitcoinTxs : []}
            currentBitcoinAddress={nsBitcoinAddress}
          />
        )}
      </ActivityListTabWrapper>
      <Outlet />
    </>
  );
}
