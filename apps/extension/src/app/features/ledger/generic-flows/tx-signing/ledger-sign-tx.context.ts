import { createContext, useContext } from 'react';

import * as btc from '@scure/btc-signer';

import type { SupportedBlockchains } from '@leather.io/models';

import { BaseLedgerOperationContext } from '../../utils/generic-ledger-utils';

/* HACK -- Cat21: the context is that of a bitcoin transaction. */

interface BaseLedgerTxSigningContext extends BaseLedgerOperationContext {
  chain: SupportedBlockchains;
  signTransaction(): Promise<void> | void;
}

interface BitcoinLedgerSigningContext extends BaseLedgerTxSigningContext {
  chain: 'bitcoin';
  transaction: btc.Transaction | null;
}

export type LedgerTxSigningContext = BitcoinLedgerSigningContext;

const ledgerTxSigningContext = createContext<LedgerTxSigningContext | null>(null);

export function useLedgerTxSigningContext() {
  const context = useContext(ledgerTxSigningContext);
  if (!context) throw new Error('ledgerTxSigningContext is undefined');
  return context;
}

export const LedgerTxSigningProvider = ledgerTxSigningContext.Provider;
