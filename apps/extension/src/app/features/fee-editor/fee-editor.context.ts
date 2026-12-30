import { createContext, useContext } from 'react';

import type { MarketData, Money } from '@leather.io/models';

export type FeePriority = 'slow' | 'standard' | 'fast' | 'custom';

export interface Fee {
  priority: FeePriority;
  feeRate?: number;
  feeValue?: number;
  txFee: Money;
  time: string;
}

/* HACK -- Cat21: a choice whose transaction is not built has no fee yet. */
export type SelectedFee = Omit<Fee, 'txFee'> & { txFee: Money | null };

export type Fees = Record<FeePriority, Fee>;
export type FeeType = 'fee-rate' | 'fee-value';

/* HACK -- Cat21: a saved choice with the text of the rate field beside it. */
export interface SavedFeeChoice {
  selectedFee: Fee;
  customFee: string;
}

/* HACK -- Cat21: what a person chose, held by a window that takes the editor
   off the screen for a while and shows it again. */
export interface KeptFeeChoice {
  selectedFee: Fee | null;
  customFee: string | null;
  /** The choice "Cancel" goes back to; null while the editor is closed. */
  beforeEdit: SavedFeeChoice | null;
}

interface FeeEditorContext {
  availableBalance: Money;
  customFee: string;
  feeType: FeeType;
  /* HACK -- Cat21: see `onCancelEdit`. Upstream:
  loadedFee: Fee;
  */
  isLoadingFees: boolean;
  isSponsored: boolean;
  /* HACK -- Cat21: false while the rates behind the fees are too old: what is
     chosen stays on the screen, and nothing new can be chosen. */
  areFeesCurrent: boolean;
  /* HACK -- Cat21: null when no price is known. Upstream:
  marketData: MarketData;
  */
  marketData: MarketData | null;
  fees: Fees;
  selectedFee: Fee;
  getCustomFee(rate: number): Fee;
  onGoBack(): void;
  onSetCustomFee(value: string | null): void;
  /* HACK -- Cat21: the editor starts from the saved choice and "Cancel" goes back
     to it, also when the editor left the screen in between. Upstream:
  onSetLoadedFee(value: Fee): void;
  */
  onStartEdit(): void;
  onCancelEdit(): void;
  onEndEdit(): void;
  onSetSelectedFee(value: Fee): void;
  onUserActivatesFeeEditor(): void;
}

export const feeEditorContext = createContext<FeeEditorContext | null>(null);

export function useFeeEditorContext() {
  const context = useContext(feeEditorContext);
  if (!context) throw new Error('`useFeeEditorContext` must be used within a `FeeEditorProvider`');
  return context;
}
