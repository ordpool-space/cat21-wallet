// HACK -- Cat21: `useEffect` for the held choice. Upstream:
// import { useState } from 'react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import type { MarketData, Money } from '@leather.io/models';

import { RouteUrls } from '@shared/route-urls';

import type { HasChildren } from '@app/common/has-children';

import {
  type Fee,
  feeEditorContext as FeeEditorContext,
  type FeeType,
  type Fees,
  type KeptFeeChoice,
} from './fee-editor.context';

interface FeeEditorProviderProps extends HasChildren {
  availableBalance: Money;
  fees: Fees;
  feeType: FeeType;
  getCustomFee(rate: number): Fee;
  isLoadingFees: boolean;
  isSponsored: boolean;
  // HACK -- Cat21: see the context.
  areFeesCurrent: boolean;
  // HACK -- Cat21: where the choice is held, null when it ends with this editor.
  kept: KeptFeeChoice | null;
  /* HACK -- Cat21: null when no price is known. Upstream:
  marketData: MarketData;
  */
  marketData: MarketData | null;
  onGoBack(): void;
}
export function FeeEditorProvider({
  availableBalance,
  children,
  fees,
  feeType,
  getCustomFee,
  isLoadingFees,
  isSponsored,
  areFeesCurrent,
  kept,
  marketData,
  onGoBack,
}: FeeEditorProviderProps) {
  const defaultFee = fees.standard;
  const defaultCustomFee = fees.custom.feeRate?.toString() || fees.custom.feeValue?.toString();

  const [loadedFee, setLoadedFee] = useState<Fee>(defaultFee);
  /* HACK -- Cat21: from the choice held before. Upstream:
  const [selectedFee, setSelectedFee] = useState<Fee>(defaultFee);
  const [customFee, setCustomFee] = useState<string>(defaultCustomFee ?? '');
  */
  const [selectedFee, setSelectedFee] = useState<Fee>(kept?.selectedFee ?? defaultFee);
  const [customFee, setCustomFee] = useState<string>(kept?.customFee ?? defaultCustomFee ?? '');
  useEffect(() => {
    if (kept) Object.assign(kept, { selectedFee, customFee });
  }, [kept, selectedFee, customFee]);
  const navigate = useNavigate();

  return (
    <FeeEditorContext.Provider
      value={{
        isLoadingFees,
        isSponsored,
        areFeesCurrent,
        availableBalance,
        marketData,
        fees,
        feeType,
        loadedFee,
        customFee,
        selectedFee,
        getCustomFee,
        onGoBack,
        onSetLoadedFee: (value: Fee) => setLoadedFee(value),
        onSetCustomFee: (value: string) => setCustomFee(value),
        onSetSelectedFee: (value: Fee) => setSelectedFee(value),
        onUserActivatesFeeEditor: () => navigate(RouteUrls.FeeEditor),
      }}
    >
      {children}
    </FeeEditorContext.Provider>
  );
}
