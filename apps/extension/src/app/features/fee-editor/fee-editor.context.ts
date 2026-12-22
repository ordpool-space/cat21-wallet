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

export type Fees = Record<FeePriority, Fee>;
export type FeeType = 'fee-rate' | 'fee-value';

/* HACK -- Cat21: what a person chose, held by a window that takes the editor
   off the screen for a while and shows it again. */
export interface KeptFeeChoice {
  selectedFee: Fee | null;
  customFee: string | null;
}

interface FeeEditorContext {
  availableBalance: Money;
  customFee: string;
  feeType: FeeType;
  loadedFee: Fee;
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
  onSetLoadedFee(value: Fee): void;
  onSetSelectedFee(value: Fee): void;
  onUserActivatesFeeEditor(): void;
}

export const feeEditorContext = createContext<FeeEditorContext | null>(null);

export function useFeeEditorContext() {
  const context = useContext(feeEditorContext);
  if (!context) throw new Error('`useFeeEditorContext` must be used within a `FeeEditorProvider`');
  return context;
}
