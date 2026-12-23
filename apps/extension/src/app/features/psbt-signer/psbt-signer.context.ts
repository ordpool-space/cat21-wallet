import { createContext, useContext } from 'react';

import type { Money } from '@leather.io/models';

import { PsbtInput } from './hooks/use-parsed-inputs';
import { PsbtOutput } from './hooks/use-parsed-outputs';
import type { SignedAmounts } from './signed-amounts';

export interface PsbtSignerContext {
  /** HACK -- Cat21: what the signatures give and bring back. Upstream: one total per address. */
  amounts: SignedAmounts;
  /** HACK -- Cat21: positions of the inputs whose amount only the request says. */
  unknownAmounts: number[];
  fee: Money;
  psbtInputs: PsbtInput[];
  psbtOutputs: PsbtOutput[];
  shouldDefaultToAdvancedView: boolean;
}

const psbtSignerContext = createContext<PsbtSignerContext | null>(null);

export function usePsbtSignerContext() {
  const context = useContext(psbtSignerContext);
  if (!context) throw new Error('No PsbtSignerContext found');
  return context;
}

export const PsbtSignerProvider = psbtSignerContext.Provider;
