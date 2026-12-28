import { Suspense } from 'react';
import { Outlet, Route } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

import { FullPageWithHeaderLoadingSpinner } from '@app/components/loading-spinner';
import { ledgerBitcoinTxSigningRoutes } from '@app/features/ledger/flows/bitcoin-tx-signing/ledger-bitcoin-sign-tx-container';
import { SendBtcDisabled } from '@app/pages/send/choose-crypto-asset/send-btc-disabled';
import { AccountGate } from '@app/routes/account-gate';
import { NeedsContent } from '@app/routes/needs-content';

import { BroadcastError } from '../broadcast-error/broadcast-error';
import { ChooseCryptoAsset } from '../choose-crypto-asset/choose-crypto-asset';
import { BtcSentSummary } from '../sent-summary/btc-sent-summary';
import { RecipientAccountsSheet } from './components/recipient-accounts-dialog/recipient-accounts-dialog';
import { SendBitcoinAssetContainer } from './family/bitcoin/components/send-bitcoin-asset-container';
import { BtcChooseFee } from './form/btc/btc-choose-fee';
import { BtcSendForm } from './form/btc/btc-send-form';
import { BtcSendFormConfirmation } from './form/btc/btc-send-form-confirmation';

/* HACK -- Cat21: the sheet is told whether the Bitcoin form opens it. A token's
   own symbol cannot decide that: any token may call itself "BTC". Upstream:
const recipientAccountsSheetRoute = (
  <Route
    path={RouteUrls.SendCryptoAssetFormRecipientAccounts}
    element={<RecipientAccountsSheet />}
  />
);
*/
const bitcoinRecipientAccountsSheetRoute = (
  <Route
    path={RouteUrls.SendCryptoAssetFormRecipientAccounts}
    element={<RecipientAccountsSheet isBitcoinSend />}
  />
);
/* HACK -- Cat21: a send page asks for coins only of a wallet that this window stored or read
   at its start, and that is unlocked. A page that needs what it was opened with is shown only
   with it (`NeedsContent`). Upstream:
  <Route>
*/
export const sendCryptoAssetFormRoutes = (
  <Route
    element={
      <AccountGate>
        <Outlet />
      </AccountGate>
    }
  >
    <Route
      path={RouteUrls.SendCryptoAsset}
      element={
        <AccountGate>
          <Suspense fallback={<FullPageWithHeaderLoadingSpinner />}>
            <ChooseCryptoAsset />
          </Suspense>
        </AccountGate>
      }
    />

    <Route element={<SendBitcoinAssetContainer />}>
      <Route
        path={RouteUrls.SendCryptoAssetForm.replace(':symbol', 'btc')}
        element={<BtcSendForm />}
      >
        {ledgerBitcoinTxSigningRoutes}
        {bitcoinRecipientAccountsSheetRoute}
      </Route>
      <Route path={RouteUrls.SendBtcDisabled} element={<SendBtcDisabled />} />
      <Route
        path={RouteUrls.SendBtcError}
        element={
          <NeedsContent page={RouteUrls.SendBtcError}>
            <BroadcastError />
          </NeedsContent>
        }
      />

      <Route
        path={RouteUrls.SendBtcConfirmation}
        element={
          <NeedsContent page={RouteUrls.SendBtcConfirmation}>
            <BtcSendFormConfirmation />
          </NeedsContent>
        }
      />
      <Route
        path={RouteUrls.SendBtcChooseFee}
        element={
          <NeedsContent page={RouteUrls.SendBtcChooseFee}>
            <BtcChooseFee />
          </NeedsContent>
        }
      >
        {ledgerBitcoinTxSigningRoutes}
      </Route>
      <Route
        path={RouteUrls.SentBtcTxSummary}
        element={
          <NeedsContent page={RouteUrls.SentBtcTxSummary}>
            <BtcSentSummary />
          </NeedsContent>
        }
      />
    </Route>
  </Route>
);
