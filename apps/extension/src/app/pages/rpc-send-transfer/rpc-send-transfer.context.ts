import { createContext, useContext } from 'react';

import type { Money, OwnedUtxo } from '@leather.io/models';

import type { TransferRecipient } from '@shared/models/form.model';

// HACK -- Cat21: what the window holds.
import type { KeptFeeChoice } from '@app/features/fee-editor/fee-editor.context';

import type { ShownSend } from './shown-send';

/* HACK -- Cat21: carries the requesting document's documentId (upstream 2fd3af365 carries the
 * frameId) so the answer reaches only that document, not every frame of the tab. */
interface RpcTransactionRequestContext {
  documentId: string;
  origin: string;
  requestId: string;
  tabId: number;
}

interface RpcSendTransferContext extends RpcTransactionRequestContext {
  amount: Money;
  isLoadingBalance: boolean;
  recipients: TransferRecipient[];
  recipientAddresses: string[];
  utxos: OwnedUtxo[];
  // HACK -- Cat21: what the window holds while the coins are checked again.
  kept: KeptSendTransfer;
}

/* HACK -- Cat21: the fee choice and the transaction on the screen, held above the
   parts that leave the screen while the coins are read or checked. */
export interface KeptSendTransfer extends KeptFeeChoice {
  shown: ShownSend | null;
}

const rpcSendTransferContext = createContext<RpcSendTransferContext | null>(null);

export function useRpcSendTransferContext() {
  const context = useContext(rpcSendTransferContext);
  if (!context)
    throw new Error('`useRpcSendTransferContext` must be used within a `RpcSendTransferProvider`');
  return context;
}

export const RpcSendTransferProvider = rpcSendTransferContext.Provider;
