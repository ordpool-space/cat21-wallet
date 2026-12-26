import { type StacksTransactionWire } from '@stacks/transactions';

import type { MarketData, Money } from '@leather.io/models';

import type { HasChildren } from '@app/common/has-children';

import { FeeEditorProvider } from '../fee-editor.provider';
import { StacksFeesLoader } from './stacks-fees-loader';

interface StacksFeeEditorProviderProps extends HasChildren {
  availableBalance: Money;
  /* HACK -- Cat21: null when no price is known. Upstream:
  marketData: MarketData;
  */
  marketData: MarketData | null;
  onGoBack(): void;
  unsignedTx: StacksTransactionWire;
}
export function StacksFeeEditorProvider({
  availableBalance,
  children,
  marketData,
  onGoBack,
  unsignedTx,
}: StacksFeeEditorProviderProps) {
  return (
    <StacksFeesLoader unsignedTx={unsignedTx}>
      {({ fees, isLoading, isSponsored, getCustomFee }) => {
        return (
          <FeeEditorProvider
            availableBalance={availableBalance}
            fees={fees}
            feeType="fee-value"
            getCustomFee={getCustomFee}
            isLoadingFees={isLoading}
            isSponsored={isSponsored}
            // HACK -- Cat21: the age limit is for bitcoin fee rates.
            areFeesCurrent
            // HACK -- Cat21: these windows keep the editor on the screen.
            kept={null}
            marketData={marketData}
            onGoBack={onGoBack}
          >
            {children}
          </FeeEditorProvider>
        );
      }}
    </StacksFeesLoader>
  );
}
