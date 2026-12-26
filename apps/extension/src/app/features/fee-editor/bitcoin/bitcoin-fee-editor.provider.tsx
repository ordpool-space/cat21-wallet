import type { MarketData, Money, OwnedUtxo } from '@leather.io/models';
import type { AccountRequest } from '@leather.io/services';

import type { TransferRecipient } from '@shared/models/form.model';

import type { HasChildren } from '@app/common/has-children';

// HACK -- Cat21: the choice the window holds.
import type { KeptFeeChoice } from '../fee-editor.context';
import { FeeEditorProvider } from '../fee-editor.provider';
import { BitcoinFeesLoader } from './bitcoin-fees-loader';

interface BitcoinFeeEditorProviderProps extends HasChildren {
  account: AccountRequest;
  availableBalance: Money;
  isSendingMax?: boolean;
  // HACK -- Cat21: see `BitcoinFeesLoader`.
  keepsLastRates: boolean;
  // HACK -- Cat21: see `FeeEditorProvider`.
  kept: KeptFeeChoice;
  /* HACK -- Cat21: null when no price is known. Upstream:
  marketData: MarketData;
  */
  marketData: MarketData | null;
  onGoBack(): void;
  recipients: TransferRecipient[];
  utxos: OwnedUtxo[];
}
export function BitcoinFeeEditorProvider({
  account,
  availableBalance,
  children,
  isSendingMax,
  keepsLastRates,
  kept,
  marketData,
  onGoBack,
  recipients,
  utxos,
}: BitcoinFeeEditorProviderProps) {
  return (
    <BitcoinFeesLoader
      account={account}
      isSendingMax={isSendingMax}
      keepsLastRates={keepsLastRates}
      recipients={recipients}
      utxos={utxos}
    >
      {({ fees, isLoading, getCustomFee, areFeesCurrent }) => {
        return (
          <FeeEditorProvider
            availableBalance={availableBalance}
            fees={fees}
            feeType="fee-rate"
            getCustomFee={getCustomFee}
            isLoadingFees={isLoading}
            isSponsored={false}
            // HACK -- Cat21: see `BitcoinFeesLoader`.
            areFeesCurrent={areFeesCurrent}
            kept={kept}
            marketData={marketData}
            onGoBack={onGoBack}
          >
            {children}
          </FeeEditorProvider>
        );
      }}
    </BitcoinFeesLoader>
  );
}
