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
  type SavedFeeChoice,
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

  /* HACK -- Cat21: `beforeEdit` below. Upstream:
  const [loadedFee, setLoadedFee] = useState<Fee>(defaultFee);
  */
  /* HACK -- Cat21: from the choice held before. Upstream:
  const [selectedFee, setSelectedFee] = useState<Fee>(defaultFee);
  const [customFee, setCustomFee] = useState<string>(defaultCustomFee ?? '');
  */
  const [selectedFee, setSelectedFee] = useState<Fee>(kept?.selectedFee ?? defaultFee);
  const [customFee, setCustomFee] = useState<string>(kept?.customFee ?? defaultCustomFee ?? '');
  /* HACK -- Cat21: the saved choice while the editor is open. */
  const [beforeEdit, setBeforeEdit] = useState<SavedFeeChoice | null>(kept?.beforeEdit ?? null);
  useEffect(() => {
    if (kept) Object.assign(kept, { selectedFee, customFee, beforeEdit });
  }, [kept, selectedFee, customFee, beforeEdit]);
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
        customFee,
        selectedFee,
        getCustomFee,
        onGoBack,
        /* HACK -- Cat21: Upstream:
        onSetLoadedFee: (value: Fee) => setLoadedFee(value),
        */
        // An editor that is shown again goes on with the edit it was in.
        onStartEdit: () => setBeforeEdit(running => running ?? { selectedFee, customFee }),
        onCancelEdit() {
          if (!beforeEdit) return;
          setSelectedFee(beforeEdit.selectedFee);
          setCustomFee(beforeEdit.customFee);
          setBeforeEdit(null);
        },
        onEndEdit: () => setBeforeEdit(null),
        onSetCustomFee: (value: string) => setCustomFee(value),
        onSetSelectedFee: (value: Fee) => setSelectedFee(value),
        /* HACK -- Cat21: what the window shows now is the choice an edit starts from. Upstream:
        onUserActivatesFeeEditor: () => navigate(RouteUrls.FeeEditor),
        */
        onUserActivatesFeeEditor() {
          setBeforeEdit({ selectedFee, customFee });
          return navigate(RouteUrls.FeeEditor);
        },
      }}
    >
      {children}
    </FeeEditorContext.Provider>
  );
}
