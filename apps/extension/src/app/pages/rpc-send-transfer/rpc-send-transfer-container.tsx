import { Outlet, useNavigate } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

/* HACK -- Cat21: the three-state balance; the request waits for a known one. Upstream:
import { useCurrentBtcBalanceWithFallback } from '@app/query/bitcoin/balance/btc-balance.hooks';
*/
import { BtcBalanceNotKnown } from '@app/components/balance/btc-balance-not-known';
import { BitcoinUtxosLoader } from '@app/components/loaders/bitcoin-utxos-loader';
import { BitcoinFeeEditorProvider } from '@app/features/fee-editor/bitcoin/bitcoin-fee-editor.provider';
import { useCurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';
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
  const account = useAccountRequest();

  const navigate = useNavigate();

  const { recipients } = sendTransferState;

  /* HACK -- Cat21: a site's send request is shown only against a known
     balance, which sets the send limit; until then the window says why it
     waits. */
  if (balance.state !== 'known') return <BtcBalanceNotKnown balance={balance} />;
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
