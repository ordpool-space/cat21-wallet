import { useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { StacksTransactionWire } from '@stacks/transactions';
import { AxiosError } from 'axios';

import type { OwnedUtxo } from '@leather.io/models';

// HACK -- Cat21: what the page after a send is opened with.
import { errorPageState } from '@shared/cat21/outcome-unknown';
import { BitcoinSendFormValues } from '@shared/models/form.model';
import { RouteUrls } from '@shared/route-urls';

// HACK -- Cat21: what the review page needs to calculate a fee again.
import type { FeeChoice } from '@app/features/shown-fee/fee-choice';
import type { FeeChange } from '@app/features/shown-fee/shown-transaction';

interface ConfirmationRouteState {
  decimals?: number;
  token?: string;
  tx: string;
}

interface ConfirmationRouteStacksSip10Args {
  decimals?: number;
  name?: string;
  tx: StacksTransactionWire;
}

/* HACK -- Cat21: the review page shows what the transaction pays and calculates
   it again when it is too old. Upstream:
interface ConfirmationRouteBtcArgs {
  tx: string;
  recipient: string;
  fee: number;
  feeRowValue: string;
  time: string;
}
*/
export interface ConfirmationRouteBtcArgs {
  tx: string;
  /** The transaction before signing: the same coins, outputs and fee give the same one. */
  unsignedTx: string;
  values: BitcoinSendFormValues;
  isSendingMax: boolean;
  /** What the transaction pays, in sats, and the part of it that is change. */
  fee: number;
  droppedChange: number;
  feeRate: number;
  choice: FeeChoice;
  /** From when the fee is valid. */
  calculatedAt: number;
  /** Why it replaced the transaction shown before, null for the first one. */
  change: FeeChange | null;
  time: string;
}

export function useSendFormNavigate() {
  const navigate = useNavigate();
  const location = useLocation();

  return useMemo(
    () => ({
      toChooseTransactionFee(
        isSendingMax: boolean,
        utxos: OwnedUtxo[],
        values: BitcoinSendFormValues,
        // HACK -- Cat21: takes the place of a review page whose fee is too old.
        replace = false
      ) {
        return navigate(RouteUrls.SendBtcChooseFee, {
          // HACK -- Cat21: see `replace`.
          replace,
          state: {
            isSendingMax,
            utxos,
            values,
          },
        });
      },
      /* HACK -- Cat21: `replace` for a transaction that takes the place of the
         one on the review page. Upstream:
      toConfirmAndSignBtcTransaction({
        tx,
        recipient,
        fee,
        feeRowValue,
        time,
      }: ConfirmationRouteBtcArgs) {
        return navigate(RouteUrls.SendBtcConfirmation, {
          state: {
            tx,
            recipient,
            fee,
            feeRowValue,
            time,
          } as ConfirmationRouteState,
        });
      },
      */
      toConfirmAndSignBtcTransaction(state: ConfirmationRouteBtcArgs) {
        return navigate(RouteUrls.SendBtcConfirmation, { replace: state.change != null, state });
      },
      toConfirmAndSignStxTransaction(tx: StacksTransactionWire, showFeeChangeWarning: boolean) {
        return navigate(RouteUrls.SendStxConfirmation, {
          state: {
            tx: tx.serialize(),
            showFeeChangeWarning,
          } as ConfirmationRouteState,
        });
      },
      toConfirmAndSignStacksSip10Transaction({
        decimals,
        name,
        tx,
      }: ConfirmationRouteStacksSip10Args) {
        return navigate(`${location.pathname}/confirm`, {
          state: {
            decimals,
            token: name,
            tx: tx.serialize(),
          } as ConfirmationRouteState,
        });
      },
      // HACK -- Cat21: with the wallet, account and network of the send. Upstream:
      // toErrorPage(error: unknown) {
      toErrorPage(error: unknown, sentFrom: string) {
        // without this processing, navigate does not work
        const processedError = error instanceof AxiosError ? new Error(error.message) : error;

        // HACK -- Cat21: the whole address, since another page may be open by then. Upstream:
        // return navigate('../error', { relative: 'path', …
        return navigate(RouteUrls.SendBtcError, {
          replace: true,
          // HACK -- Cat21: with whether the outcome is unknown. Upstream:
          // state: { error: processedError },
          state: errorPageState(processedError, sentFrom),
        });
      },
    }),
    [navigate, location]
  );
}
