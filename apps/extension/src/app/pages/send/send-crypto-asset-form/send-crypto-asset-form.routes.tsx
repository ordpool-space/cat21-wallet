import { Suspense } from 'react';
import { Outlet, Route } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

import { BroadcastErrorSheet } from '@app/components/broadcast-error-dialog/broadcast-error-dialog';
import { FullPageWithHeaderLoadingSpinner } from '@app/components/loading-spinner';
import { EditNonceSheet } from '@app/features/dialogs/edit-nonce-dialog/edit-nonce-dialog';
import { ledgerBitcoinTxSigningRoutes } from '@app/features/ledger/flows/bitcoin-tx-signing/ledger-bitcoin-sign-tx-container';
import { ledgerStacksTxSigningRoutes } from '@app/features/ledger/flows/stacks-tx-signing/ledger-sign-stacks-tx-container';
import { StacksHighFeeWarningContainer } from '@app/features/stacks-high-fee-warning/stacks-high-fee-warning-container';
import { SendBtcDisabled } from '@app/pages/send/choose-crypto-asset/send-btc-disabled';
import { AccountGate } from '@app/routes/account-gate';
import { NeedsContent } from '@app/routes/needs-content';

import { BroadcastError } from '../broadcast-error/broadcast-error';
import { ChooseCryptoAsset } from '../choose-crypto-asset/choose-crypto-asset';
import { BtcSentSummary } from '../sent-summary/btc-sent-summary';
import { StacksChainTxSummaryRoute } from '../sent-summary/stacks/stacks-chain-tx-summary.route';
import { RecipientAccountsSheet } from './components/recipient-accounts-dialog/recipient-accounts-dialog';
import { SendBitcoinAssetContainer } from './family/bitcoin/components/send-bitcoin-asset-container';
import { BtcChooseFee } from './form/btc/btc-choose-fee';
import { BtcSendForm } from './form/btc/btc-send-form';
import { BtcSendFormConfirmation } from './form/btc/btc-send-form-confirmation';
import { Sip10TokenSendForm } from './form/sip10/sip10-token-send-form';
import { StacksSendFormConfirmation } from './form/stacks/stacks-send-form-confirmation';
import { StxSendForm } from './form/stx/stx-send-form';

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
const stacksRecipientAccountsSheetRoute = (
  <Route
    path={RouteUrls.SendCryptoAssetFormRecipientAccounts}
    element={<RecipientAccountsSheet isBitcoinSend={false} />}
  />
);

const editNonceSheetRoute = <Route path={RouteUrls.EditNonce} element={<EditNonceSheet />} />;
const broadcastErrorSheetRoute = (
  <Route path="confirm/broadcast-error" element={<BroadcastErrorSheet />} />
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

    <Route
      path={RouteUrls.SendCryptoAssetForm.replace(':symbol', 'stx')}
      element={
        <StacksHighFeeWarningContainer>
          <StxSendForm />
        </StacksHighFeeWarningContainer>
      }
    >
      {broadcastErrorSheetRoute}
      {editNonceSheetRoute}
      {stacksRecipientAccountsSheetRoute}
    </Route>
    <Route
      path={`${RouteUrls.SendCryptoAssetForm.replace(':symbol', 'stx')}/confirm`}
      element={<StacksSendFormConfirmation />}
    >
      {ledgerStacksTxSigningRoutes}
    </Route>

    <Route
      path={RouteUrls.SendSip10Form}
      element={
        <StacksHighFeeWarningContainer>
          <Sip10TokenSendForm />
        </StacksHighFeeWarningContainer>
      }
    >
      {broadcastErrorSheetRoute}
      {editNonceSheetRoute}
      {stacksRecipientAccountsSheetRoute}
    </Route>
    <Route path="/send/:symbol/:contractId/confirm" element={<StacksSendFormConfirmation />}>
      {ledgerStacksTxSigningRoutes}
    </Route>
    <Route path={RouteUrls.SentStxTxSummary} element={<StacksChainTxSummaryRoute />} />
  </Route>
);
