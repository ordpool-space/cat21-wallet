import { useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { StacksTransactionWire } from '@stacks/transactions';
import { AxiosError } from 'axios';

import type { OwnedUtxo } from '@leather.io/models';

import { BitcoinSendFormValues } from '@shared/models/form.model';
import { RouteUrls } from '@shared/route-urls';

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

interface ConfirmationRouteBtcArgs {
  tx: string;
  recipient: string;
  fee: number;
  feeRowValue: string;
  // HACK -- Cat21: the chosen rate and the change that is part of the fee, in sats.
  feeRate: number;
  droppedChange: number;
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
        values: BitcoinSendFormValues
      ) {
        return navigate(RouteUrls.SendBtcChooseFee, {
          state: {
            isSendingMax,
            utxos,
            values,
          },
        });
      },
      toConfirmAndSignBtcTransaction({
        tx,
        recipient,
        fee,
        feeRowValue,
        // HACK -- Cat21: for the fee row of the review page.
        feeRate,
        droppedChange,
        time,
      }: ConfirmationRouteBtcArgs) {
        return navigate(RouteUrls.SendBtcConfirmation, {
          state: {
            tx,
            recipient,
            fee,
            feeRowValue,
            // HACK -- Cat21: for the fee row of the review page.
            feeRate,
            droppedChange,
            time,
          } as ConfirmationRouteState,
        });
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
      toErrorPage(error: unknown) {
        // without this processing, navigate does not work
        const processedError = error instanceof AxiosError ? new Error(error.message) : error;

        return navigate('../error', {
          relative: 'path',
          replace: true,
          state: { error: processedError },
        });
      },
    }),
    [navigate, location]
  );
}
