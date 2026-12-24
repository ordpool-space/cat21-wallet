import { Route, createHashRouter, createRoutesFromElements } from 'react-router';
import { RouterProvider } from 'react-router/dom';

import * as Sentry from '@sentry/react';

import { RouteUrls } from '@shared/route-urls';

import { Content } from '@app/components/layout/layouts/content.layout';
import { SwitchAccountLayout } from '@app/components/layout/layouts/switch-account.layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { Container } from '@app/features/container/container';
import { HomeHeader } from '@app/features/container/headers/home.header';
/* HACK -- Cat21: Stacks + Ledger imports hidden per ADR-1 + ADR-7.
 * Stacks routes are non-BTC-L1. Ledger routes are hidden because CAT-21 wallet is a
 * hot wallet by design — hardware wallet flows are incompatible with agent-mode
 * auto-confirm. Original imports preserved here for upstream-merge sanity:
 * import { CancelStacksTransactionSheet } from '@app/features/dialogs/transaction-action-dialog/cancel-stacks-transaction-sheet';
 * import { IncreaseStacksTransactionFeeSheet } from '@app/features/dialogs/transaction-action-dialog/increase-stacks-fee-sheet';
 * import { ledgerBitcoinTxSigningRoutes } from '@app/features/ledger/flows/bitcoin-tx-signing/ledger-bitcoin-sign-tx-container';
 * import { ledgerJwtSigningRoutes } from '@app/features/ledger/flows/jwt-signing/ledger-sign-jwt.routes';
 * import { requestBitcoinKeysRoutes } from '@app/features/ledger/flows/request-bitcoin-keys/ledger-request-bitcoin-keys';
 * import { requestStacksKeysRoutes } from '@app/features/ledger/flows/request-stacks-keys/ledger-request-stacks-keys';
 * import { ledgerStacksTxSigningRoutes } from '@app/features/ledger/flows/stacks-tx-signing/ledger-sign-stacks-tx-container';
 * import { UnsupportedBrowserLayout } from '@app/features/ledger/generic-steps';
 * import { ConnectLedgerStart } from '@app/features/ledger/generic-steps/connect-device/connect-ledger-start';
 */
import { IncreaseBtcFeeSheet } from '@app/features/dialogs/transaction-action-dialog/increase-btc-fee-dialog';
import { RouterErrorBoundary } from '@app/features/errors/app-error-boundary';
import { useFlags } from '@app/features/feature-flags';
import { TokenDetails } from '@app/features/token/token-details';
import { Cat21AgentPolicyWizard } from '@app/pages/cat21-agent-policy-wizard/cat21-agent-policy-wizard';
import { Cat21BuyPage } from '@app/pages/cat21-buy/cat21-buy-page';
import { Cat21ConfirmDialogRoute } from '@app/pages/cat21-confirm/cat21-confirm-route';
import { Cat21CreateAskPage } from '@app/pages/cat21-create-ask/cat21-create-ask-page';
import { Cat21ListPage } from '@app/pages/cat21-list/cat21-list-page';
import { Cat21MintPage } from '@app/pages/cat21-mint/cat21-mint-page';
import { Cat21TransferPage } from '@app/pages/cat21-transfer/cat21-transfer-page';
import { FundPage } from '@app/pages/fund/fund';
import { Home } from '@app/pages/home/home';
import { LegacyAccountAuth } from '@app/pages/legacy-account-auth/legacy-account-auth';
import { ManageTokensPage } from '@app/pages/manage-tokens/manage-tokens';
/* HACK -- Cat21: Network management imports hidden per ADR-7. CAT-21 wallet is
 * mainnet-only; users do not add or switch networks. Originals:
 * import { AddNetwork as CurrentAddNetwork } from '@app/pages/network/add-network';
 * import { EditNetwork as CurrentEditNetwork } from '@app/pages/network/edit-network';
 * import { SelectNetwork } from '@app/pages/network/select-network';
 */
import { NotFoundPage } from '@app/pages/not-found/not-found';
import { BackUpSecretKeyPage } from '@app/pages/onboarding/back-up-secret-key/back-up-secret-key';
import { SetPasswordPage } from '@app/pages/onboarding/set-password/set-password';
import { ForgotPassword } from '@app/pages/onboarding/sign-in/forgot-password';
import { SignIn } from '@app/pages/onboarding/sign-in/sign-in';
import { WelcomePage } from '@app/pages/onboarding/welcome/welcome';
import { RequestError } from '@app/pages/request-error/request-error';
import { SellPage } from '@app/pages/sell/sell';
/* HACK -- Cat21: BroadcastError import hidden — only consumer was the Stacks
 * increase-fee broadcast-error route, which is gone per ADR-1. Original:
 * import { BroadcastError } from '@app/pages/send/broadcast-error/broadcast-error';
 */
import { sendCryptoAssetFormRoutes } from '@app/pages/send/send-crypto-asset-form/send-crypto-asset-form.routes';
import { SettingsPage } from '@app/pages/settings/settings';
import { SelectTheme } from '@app/pages/theme/select-theme';
import { UnauthorizedRequest } from '@app/pages/unauthorized-request/unauthorized-request';
import { Unlock } from '@app/pages/unlock';
import { ViewSecretKey } from '@app/pages/view-secret-key/view-secret-key';
import { AccountGate } from '@app/routes/account-gate';
import { ReceiveModalWrapper } from '@app/routes/components/receive-modal-wrapper';
import { NeedsContent } from '@app/routes/needs-content';
import { receiveRoutes } from '@app/routes/receive-routes';
import { legacyRequestRoutes } from '@app/routes/request-routes';
import { rpcRequestRoutes } from '@app/routes/rpc-routes';

import { OnboardingGate } from './onboarding-gate';

export function SuspenseLoadingSpinner() {
  return <LoadingSpinner height="600px" />;
}

export function AppRoutes() {
  const routes = useAppRoutes();
  return <RouterProvider router={routes} />;
}

const sentryCreateBrowserRouter = Sentry.wrapCreateBrowserRouterV7(createHashRouter);

export const homePageModalRoutes = (
  <>
    {/* HACK -- Cat21: ledger + stacks modal routes hidden per ADR-7. Originals:
        {ledgerStacksTxSigningRoutes}
        {ledgerBitcoinTxSigningRoutes}
        {requestBitcoinKeysRoutes}
        {requestStacksKeysRoutes} */}
  </>
);

function useAppRoutes() {
  const { releaseOnramperBuy, releaseOnramperSell } = useFlags();

  return sentryCreateBrowserRouter(
    createRoutesFromElements(
      <Route element={<Container />}>
        <Route key="error" errorElement={<RouterErrorBoundary />}>
          <Route element={<ReceiveModalWrapper />}>{receiveRoutes}</Route>
          {/* HACK -- Cat21: the header reads the account too, so it is behind the gate. Upstream:
          <Route
            element={
              <>
                <HomeHeader />
                <Content>
                  <SwitchAccountLayout />
                </Content>
              </>
            }
          >
          */}
          <Route
            element={
              <AccountGate>
                <HomeHeader />
                <Content>
                  <SwitchAccountLayout />
                </Content>
              </AccountGate>
            }
          >
            <Route
              path="/*"
              element={
                <AccountGate>
                  <Home />
                </AccountGate>
              }
            >
              {homePageModalRoutes}
            </Route>

            {/* HACK -- Cat21: Stacks fee/cancel routes + ledger inner routes hidden per ADR-1 + ADR-7. Originals:
                <Route path={RouteUrls.IncreaseStacksFee} element={<IncreaseStacksTransactionFeeSheet />}>
                  {ledgerStacksTxSigningRoutes}
                </Route>
                <Route path={RouteUrls.CancelStacksTransaction} element={<CancelStacksTransactionSheet />}>
                  {ledgerStacksTxSigningRoutes}
                </Route>
                <Route path={`${RouteUrls.IncreaseStacksFee}/${RouteUrls.BroadcastError}`} element={<BroadcastError />} />
            */}
            {/* HACK -- Cat21: behind the gate like the other pages of an account. Upstream:
            <Route path={RouteUrls.IncreaseBtcFee} element={<IncreaseBtcFeeSheet />}>
            */}
            <Route
              path={RouteUrls.IncreaseBtcFee}
              element={
                <AccountGate>
                  <NeedsContent page={RouteUrls.IncreaseBtcFee}>
                    <IncreaseBtcFeeSheet />
                  </NeedsContent>
                </AccountGate>
              }
            >
              {/* HACK -- Cat21: ledger-tx-signing child routes hidden per ADR-7. Originals: {ledgerBitcoinTxSigningRoutes} */}
            </Route>

            {/* HACK -- Cat21: trailing ledgerStacksTxSigningRoutes hidden per ADR-7. */}
          </Route>
          {/* Page Routes */}

          {/* HACK -- Cat21: duplicate IncreaseStacksFee/BroadcastError + ledger pages hidden per ADR-1 + ADR-7. Originals:
              <Route path={`${RouteUrls.IncreaseStacksFee}/${RouteUrls.BroadcastError}`} element={<BroadcastError />} />
              <Route path={RouteUrls.IncreaseBtcFee} element={<IncreaseBtcFeeSheet />}>{ledgerBitcoinTxSigningRoutes}</Route>
              {ledgerStacksTxSigningRoutes}
          */}

          {/* HACK -- Cat21: AddNetwork + EditNetwork hidden per ADR-7 (mainnet only). Originals:
              <Route path={RouteUrls.AddNetwork} element={<AccountGate><CurrentAddNetwork /></AccountGate>} />
              <Route path={RouteUrls.EditNetwork} element={<AccountGate><CurrentEditNetwork /></AccountGate>} />
          */}

          {releaseOnramperBuy && (
            <Route
              path={RouteUrls.Fund}
              element={
                <AccountGate>
                  <FundPage />
                </AccountGate>
              }
            />
          )}

          {releaseOnramperSell && (
            <Route
              path={RouteUrls.Sell}
              element={
                <AccountGate>
                  <SellPage />
                </AccountGate>
              }
            />
          )}

          {sendCryptoAssetFormRoutes}

          <Route
            path={RouteUrls.TokenDetails}
            element={
              <AccountGate>
                <TokenDetails />
              </AccountGate>
            }
          />

          <Route path={RouteUrls.Unlock} element={<Unlock />} />
          <Route path={RouteUrls.UnauthorizedRequest} element={<UnauthorizedRequest />} />
          <Route
            path={RouteUrls.RequestError}
            element={
              <AccountGate>
                <RequestError />
              </AccountGate>
            }
          />

          {/* OnBoarding Routes */}
          <Route
            path={RouteUrls.Onboarding}
            element={
              <OnboardingGate>
                <WelcomePage />
              </OnboardingGate>
            }
          >
            {/* HACK -- Cat21: Onboarding ledger child routes hidden per ADR-7. Originals:
                <Route path={RouteUrls.ConnectLedgerStart} element={<ConnectLedgerStart />} />
                <Route path={RouteUrls.LedgerUnsupportedBrowser} element={<UnsupportedBrowserLayout />} />
                {requestBitcoinKeysRoutes}
                {requestStacksKeysRoutes}
            */}
          </Route>

          <Route
            path={RouteUrls.BackUpSecretKey}
            element={
              <OnboardingGate>
                <BackUpSecretKeyPage />
              </OnboardingGate>
            }
          />
          <Route
            path={RouteUrls.SetPassword}
            element={
              // HACK -- Cat21: also for the wallet that takes the place of the stored one.
              <OnboardingGate isForRestored>
                <SetPasswordPage />
              </OnboardingGate>
            }
          />

          <Route
            path={RouteUrls.SignIn}
            element={
              <OnboardingGate>
                <SignIn />
              </OnboardingGate>
            }
          />
          <Route path={RouteUrls.ForgotPassword} element={<ForgotPassword />} />

          <Route
            path={RouteUrls.ViewSecretKey}
            element={
              <AccountGate>
                <ViewSecretKey />
              </AccountGate>
            }
          />

          <Route
            path={RouteUrls.Settings}
            element={
              <AccountGate>
                <SettingsPage />
              </AccountGate>
            }
          />

          {/* Cat21 agent-policy wizard — iter 10c. AccountGated so the
              hooks can resolve the current account. */}
          <Route
            path={RouteUrls.Cat21AgentPolicy}
            element={
              <AccountGate>
                <Cat21AgentPolicyWizard />
              </AccountGate>
            }
          />

          {/* Cat21 manual-flow Mint form — iter 13c. Form-only, no
              keychain. AccountGated for paymentAddress derivation
              that the SDK gate uses on the confirm step. */}
          <Route
            path={RouteUrls.Cat21Mint}
            element={
              <AccountGate>
                <Cat21MintPage />
              </AccountGate>
            }
          />

          {/* Cat21 manual-flow Transfer form — iter 13d. Per-cat
              action buttons (iter 13f) deep-link with prefilledCatId
              in location.state. */}
          <Route
            path={RouteUrls.Cat21Transfer}
            element={
              <AccountGate>
                <Cat21TransferPage />
              </AccountGate>
            }
          />

          {/* Cat21 manual-flow Create-Ask form — iter 13e. Same
              per-cat-action deep-link model as Transfer. */}
          <Route
            path={RouteUrls.Cat21CreateAsk}
            element={
              <AccountGate>
                <Cat21CreateAskPage />
              </AccountGate>
            }
          />

          {/* Cat21 manual-flow Buy form — the BUYER side of the orderbook.
              Discover a cat by pasted ask-link or by number, set a bid,
              land on Cat21BuyConfirm with the intent in location.state. */}
          <Route
            path={RouteUrls.Cat21Buy}
            element={
              <AccountGate>
                <Cat21BuyPage />
              </AccountGate>
            }
          />

          {/* Cat21 my-cats list — iter 13f. Queries cat21-ord for the
              active account's cats and surfaces per-row Transfer /
              Sell action buttons that deep-link the forms with
              prefilledCatId. */}
          <Route
            path={RouteUrls.Cat21List}
            element={
              <AccountGate>
                <Cat21ListPage />
              </AccountGate>
            }
          />

          {/* Cat21 confirmation popups. All five point at the same
              Cat21ConfirmRoute container; each route declares its action
              (cat21ActionForRoute) and the intent must have that shape. */}
          <Route
            path={RouteUrls.Cat21MintConfirm}
            element={
              <AccountGate>
                <NeedsContent page={RouteUrls.Cat21MintConfirm}>
                  <Cat21ConfirmDialogRoute />
                </NeedsContent>
              </AccountGate>
            }
          />
          <Route
            path={RouteUrls.Cat21TransferConfirm}
            element={
              <AccountGate>
                <NeedsContent page={RouteUrls.Cat21TransferConfirm}>
                  <Cat21ConfirmDialogRoute />
                </NeedsContent>
              </AccountGate>
            }
          />
          <Route
            path={RouteUrls.Cat21CreateAskConfirm}
            element={
              <AccountGate>
                <NeedsContent page={RouteUrls.Cat21CreateAskConfirm}>
                  <Cat21ConfirmDialogRoute />
                </NeedsContent>
              </AccountGate>
            }
          />
          <Route
            path={RouteUrls.Cat21AcceptBidConfirm}
            element={
              <AccountGate>
                <NeedsContent page={RouteUrls.Cat21AcceptBidConfirm}>
                  <Cat21ConfirmDialogRoute />
                </NeedsContent>
              </AccountGate>
            }
          />
          <Route
            path={RouteUrls.Cat21BuyConfirm}
            element={
              <AccountGate>
                <NeedsContent page={RouteUrls.Cat21BuyConfirm}>
                  <Cat21ConfirmDialogRoute />
                </NeedsContent>
              </AccountGate>
            }
          />

          <Route
            path={RouteUrls.ManageTokens}
            element={
              <AccountGate>
                <ManageTokensPage />
              </AccountGate>
            }
          />

          {/* HACK -- Cat21: SelectNetwork route hidden per ADR-7 (mainnet only). Original:
              <Route path={RouteUrls.SelectNetwork} element={<AccountGate><SelectNetwork /></AccountGate>} />
          */}
          <Route
            path={RouteUrls.SelectTheme}
            element={
              <AccountGate>
                <SelectTheme />
              </AccountGate>
            }
          />

          {/* Popup Routes */}
          {/* ChooseAccount is a popup as shown only in popup when decodedAuthRequest in set-password  */}
          <Route
            path={RouteUrls.ChooseAccount}
            element={
              <AccountGate>
                <LegacyAccountAuth />
              </AccountGate>
            }
          >
            {/* HACK -- Cat21: ledgerJwtSigningRoutes hidden per ADR-7. */}
          </Route>
          {legacyRequestRoutes}
          {rpcRequestRoutes}
        </Route>

        <Route
          path="*"
          element={
            <AccountGate>
              <NotFoundPage />
            </AccountGate>
          }
        />
      </Route>
    ),
    {
      future: {
        v7_relativeSplatPath: true,
        v7_startTransition: true,
        v7_fetcherPersist: true,
        v7_normalizeFormMethod: true,
        v7_partialHydration: true,
      },
    }
  );
}
