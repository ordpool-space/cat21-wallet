import { hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';

import { RpcErrorCode, createRpcErrorResponse } from '@leather.io/rpc';

import { logger } from '@shared/logger';
import {
  type AnswerOnClose,
  clearAnswerOnClose,
  setAnswerOnClose,
} from '@shared/messaging/answer-on-window-close';
import {
  type OriginatingFrame,
  sendMessageToOriginatingFrame,
} from '@shared/messaging/send-message-to-originating-frame';
import { RpcErrorMessage } from '@shared/rpc/methods/validation.utils';

/** JSON-RPC client code of a transaction that was not sent. */
const notSentCode = 4002;

interface SiteRequest {
  method: 'signPsbt' | 'sendTransfer';
  requestId: string;
  frame: OriginatingFrame;
}

/** The txid of a complete transaction, known before anything is sent. */
function txidOf(rawTx: string) {
  return btc.Transaction.fromRaw(hexToBytes(rawTx), {
    allowUnknownInputs: true,
    allowUnknownOutputs: true,
    disableScriptCheck: true,
  }).id;
}

/**
 * What the site of a request hears besides its result, and what it hears when
 * the window closes first. A refusal is the wallet's own answer, never the
 * person's rejection, and says nothing about the coins of the request.
 */
export function requestAnswers({ method, requestId, frame }: SiteRequest) {
  function error(code: number, message: string, data?: Record<string, string>) {
    return createRpcErrorResponse(method, { id: requestId, error: { code, message, data } });
  }
  const refusal = error(RpcErrorCode.INVALID_REQUEST, RpcErrorMessage.RefusedByWallet);

  /** Gives the site its one answer: closing the window afterwards adds none. */
  function answer(response: unknown) {
    void sendMessageToOriginatingFrame(frame, response);
    setAnswerOnClose(frame, { kind: 'answered' }).catch(e =>
      logger.error('The answer of the request was not recorded', e)
    );
  }
  function keepForClose(kept: AnswerOnClose) {
    return setAnswerOnClose(frame, kept);
  }

  return {
    answer,
    /** The wallet does not sign the request. */
    refuse() {
      answer(refusal);
    },
    /** The dialog shows a refusal that reading again may lift, or shows none any more. */
    showRefusal(isRefused: boolean) {
      const kept = isRefused
        ? keepForClose({ kind: 'answer', response: refusal })
        : clearAnswerOnClose();
      kept.catch(e => logger.error('The refusal of the request was not recorded', e));
    },
    /** The signature exists, and nothing was sent yet. */
    signedNotSent() {
      return keepForClose({
        kind: 'answer',
        response: error(notSentCode, RpcErrorMessage.ClosedBeforeSending),
      });
    },
    /** The transaction leaves next; `successOf` is the site's result once the network has it. */
    sending(rawTx: string, bitcoinUrl: string, successOf: (txid: string) => unknown) {
      const txid = txidOf(rawTx);
      return keepForClose({
        kind: 'look-up',
        bitcoinUrl,
        txid,
        found: successOf(txid),
        unknown: error(RpcErrorCode.INTERNAL_ERROR, RpcErrorMessage.ClosedWhileSending, { txid }),
      });
    },
    /** Sending failed; `data` goes along when it is certain that nothing was sent. */
    sendingFailed(rawTx: string, cause: unknown, data?: Record<string, string>) {
      if (cause instanceof BroadcastOutcomeUnknownError) {
        const txid = txidOf(rawTx);
        const { SendingOutcomeUnknown } = RpcErrorMessage;
        return answer(error(RpcErrorCode.INTERNAL_ERROR, SendingOutcomeUnknown, { txid }));
      }
      answer(error(notSentCode, 'Failed to broadcast transaction', data));
    },
  };
}
