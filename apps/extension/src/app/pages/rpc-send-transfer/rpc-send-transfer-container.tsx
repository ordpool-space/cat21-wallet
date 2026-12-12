import { Outlet, useNavigate } from 'react-router';

import { RouteUrls } from '@shared/route-urls';
// HACK -- Cat21: "Reject" answers the site the way closing the window does.
import { closeWindow } from '@shared/utils';

/* HACK -- Cat21: the three-state balance; the request waits for a known one. Upstream:
import { useCurrentBtcBalanceWithFallback } from '@app/query/bitcoin/balance/btc-balance.hooks';
*/
import { BtcBalanceNotKnown } from '@app/components/balance/btc-balance-not-known';
import { BitcoinUtxosLoader } from '@app/components/loaders/bitcoin-utxos-loader';
import { BitcoinFeeEditorProvider } from '@app/features/fee-editor/bitcoin/bitcoin-fee-editor.provider';
import { useCurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';
// HACK -- Cat21: the coin set the screen also waits on.
import { useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';
import { useAccountRequest } from '@app/services/accounts/use-account-request';

import { RpcSendTransferProvider } from './rpc-send-transfer.context';
import { useRpcSendTransfer } from './use-rpc-send-transfer';

export function RpcSendTransferContainer() {
  const sendTransferState = useRpcSendTransfer();
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  /* HACK -- Cat21: Upstream:
  const { isLoading: isLoadingBalance, btc: btcBalance } = useCurrentBtcBalanceWithFallback();
  */
  const balance = useCurrentBtcBalance();
  // HACK -- Cat21: the coin set, known or not; see the gate below.
  const { coinState } = useCurrentUtxos();
  const account = useAccountRequest();

  const navigate = useNavigate();

  const { recipients } = sendTransferState;

  /* HACK -- Cat21: a site's send request is shown only against a known
     balance and coin set, which set the send limit and the coins it pays
     from; until then the window says why it waits, and the user can reject
     the request. */
  if (balance.state !== 'known')
    return <BtcBalanceNotKnown balance={balance} subject="balance" onReject={closeWindow} />;
  if (coinState.state !== 'known')
    return <BtcBalanceNotKnown balance={coinState} subject="coins" onReject={closeWindow} />;
  const btcBalance = balance.btc;
  const isLoadingBalance = false;

  return (
    <BitcoinUtxosLoader>
      {utxos => (
        <BitcoinFeeEditorProvider
          account={account}
          availableBalance={btcBalance.availableBalance}
          isSendingMax={false}
          marketData={btcMarketData}
          onGoBack={() => navigate(RouteUrls.RpcSendTransfer)}
          recipients={recipients}
          utxos={utxos}
        >
          <RpcSendTransferProvider
            value={{
              ...sendTransferState,
              isLoadingBalance,
              utxos,
            }}
          >
            <Outlet />
          </RpcSendTransferProvider>
        </BitcoinFeeEditorProvider>
      )}
    </BitcoinUtxosLoader>
  );
}
