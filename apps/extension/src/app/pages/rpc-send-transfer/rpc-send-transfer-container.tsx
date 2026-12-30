// HACK -- Cat21: whether the request was open already.
import { type ReactNode, useState } from 'react';
import { Outlet, useNavigate } from 'react-router';

import { Box } from 'leather-styles/jsx';

// HACK -- Cat21: the spendable coins' total as money.
import { createMoney } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';
// HACK -- Cat21: "Reject" answers the site the way closing the window does.
import { closeWindow } from '@shared/utils';

// HACK -- Cat21: the request opens by itself.
import { useReadAgainWhileHeld } from '@app/common/hooks/use-read-again-while-held';
/* HACK -- Cat21: the three-state balance; the request waits for a known one. Upstream:
import { useCurrentBtcBalanceWithFallback } from '@app/query/bitcoin/balance/btc-balance.hooks';
*/
import { BtcBalanceNotKnown } from '@app/components/balance/btc-balance-not-known';
// HACK -- Cat21: why no fee is offered.
import { feeRatesUnknown } from '@app/components/bitcoin-custom-fee/custom-fee-rate';
import { BitcoinUtxosLoader } from '@app/components/loaders/bitcoin-utxos-loader';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { WalletName } from '@app/components/wallet-name';
import { BitcoinFeeEditorProvider } from '@app/features/fee-editor/bitcoin/bitcoin-fee-editor.provider';
// HACK -- Cat21: the plain send's coins, held until they are settled and cover the send.
import { PlainSendHeld } from '@app/features/plain-send-coins/plain-send-coins-notice';
import { spendableSats } from '@app/features/plain-send-coins/plain-send-coins.model';
import {
  coversEveryOption,
  usePlainSendFeeQuotes,
  withHeldCoins,
} from '@app/features/plain-send-coins/plain-send-fees';
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
import { useCurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';
// HACK -- Cat21: the coin set the screen also waits on.
import { useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';
import { useAccountRequest } from '@app/services/accounts/use-account-request';

// HACK -- Cat21: with what the window holds.
import { type KeptSendTransfer, RpcSendTransferProvider } from './rpc-send-transfer.context';
import { useRpcSendTransfer } from './use-rpc-send-transfer';

/* HACK -- Cat21: the window says which wallet asks also before the request is shown. */
function WaitingRequest({ children }: { children: ReactNode }) {
  return (
    <>
      <Box m="space.05">
        <WalletName />
      </Box>
      {children}
    </>
  );
}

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
  /* HACK -- Cat21: the coins the request may spend, and whether they cover it
     at every offered fee rate. */
  const sendCoins = usePlainSendCoins();
  // Whether it would be covered with the coins a transaction of this wallet holds.
  const { lastQuotes: quotesWithHeld } = usePlainSendFeeQuotes({
    recipients,
    utxos: sendCoins.held ? withHeldCoins(sendCoins) : [],
    isSendingMax: false,
    enabled: Boolean(sendCoins.held),
  });
  const heldWouldCover = quotesWithHeld != null && coversEveryOption(quotesWithHeld);
  const {
    quotes,
    lastQuotes,
    error: pricingError,
    areRatesUnknown,
  } = usePlainSendFeeQuotes({
    recipients,
    utxos: sendCoins.spendable,
    isSendingMax: false,
    enabled: balance.state === 'known' && coinState.state === 'known',
  });

  /* HACK -- Cat21: the request opens with current fee rates only. Once open it
     stays when they become too old, with "Approve" off until new ones arrive. */
  const [hasOpened, setHasOpened] = useState(false);
  if (quotes != null && !hasOpened) setHasOpened(true);
  // HACK -- Cat21: the choice and the shown transaction outlive the waits below.
  const [kept] = useState<KeptSendTransfer>(() => ({
    selectedFee: null,
    customFee: null,
    beforeEdit: null,
    shown: null,
  }));
  const openQuotes = hasOpened ? lastQuotes : quotes;
  // HACK -- Cat21: the request opens by itself once the coins cover it.
  const fallsShort = openQuotes != null && !coversEveryOption(openQuotes);
  // The repeat runs while the window says so; its own scans do not change what it says.
  const isShortfall = fallsShort && (sendCoins.status === 'ready' || sendCoins.isReadAgain);
  useReadAgainWhileHeld(isShortfall, sendCoins.readAgain);

  /* HACK -- Cat21: a site's send request is shown only against a known
     balance and coin set, which set the send limit and the coins it pays
     from; until then the window says why it waits, and the user can reject
     the request. */
  if (balance.state !== 'known')
    return (
      <WaitingRequest>
        <BtcBalanceNotKnown balance={balance} subject="balance" onReject={closeWindow} />
      </WaitingRequest>
    );
  if (coinState.state !== 'known')
    return (
      <WaitingRequest>
        <BtcBalanceNotKnown balance={coinState} subject="coins" onReject={closeWindow} />
      </WaitingRequest>
    );
  /* HACK -- Cat21: the request waits while the coins are checked, and says the
     coins fall short, naming the coins it keeps out, when the spendable ones do
     not cover it. */
  if (sendCoins.status !== 'ready' && !isShortfall)
    return (
      <WaitingRequest>
        <PlainSendHeld coins={sendCoins} hold={{ kind: 'coins' }} onReject={closeWindow} />
      </WaitingRequest>
    );
  if (openQuotes == null && areRatesUnknown)
    return (
      <WaitingRequest>
        <PlainSendHeld
          coins={sendCoins}
          hold={{ kind: 'invalid', reason: feeRatesUnknown.options }}
          onReject={closeWindow}
        />
      </WaitingRequest>
    );
  if (pricingError != null)
    return (
      <WaitingRequest>
        <PlainSendHeld
          coins={sendCoins}
          hold={{ kind: 'invalid', reason: pricingError }}
          onReject={closeWindow}
        />
      </WaitingRequest>
    );
  if (fallsShort)
    return (
      <WaitingRequest>
        <PlainSendHeld
          coins={sendCoins}
          hold={{ kind: 'shortfall', held: heldWouldCover ? sendCoins.held : null }}
          onReject={closeWindow}
        />
      </WaitingRequest>
    );
  /* HACK -- Cat21: what the request can pay from is the spendable coins'
     total, not the balance, which counts the coins it keeps out. Upstream:
  const btcBalance = balance.btc;
  */
  const spendableBalance = createMoney(spendableSats(sendCoins), 'BTC');
  const isLoadingBalance = false;

  return (
    <BitcoinUtxosLoader>
      {utxos =>
        // HACK -- Cat21: the first fee rates are still loading.
        !hasOpened ? (
          <WaitingRequest>
            <LoadingSpinner />
          </WaitingRequest>
        ) : (
          <BitcoinFeeEditorProvider
            account={account}
            /* HACK -- Cat21: Upstream:
          availableBalance={btcBalance.availableBalance}
          */
            availableBalance={spendableBalance}
            isSendingMax={false}
            // HACK -- Cat21: see `hasOpened`.
            keepsLastRates={hasOpened}
            kept={kept}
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
                // HACK -- Cat21: see `kept`.
                kept,
              }}
            >
              <Outlet />
            </RpcSendTransferProvider>
          </BitcoinFeeEditorProvider>
        )
      }
    </BitcoinUtxosLoader>
  );
}
