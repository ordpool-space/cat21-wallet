import { hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';

import { RpcErrorCode, createRpcErrorResponse } from '@leather.io/rpc';

import { logger } from '@shared/logger';
import {
  type AnswerOnClose,
  answerDelivered,
  keepAnswerOnClose,
  takeAnswer,
  takeApproval,
  withdrawRefusalOnClose,
} from '@shared/messaging/answer-on-window-close';
import {
  type OriginatingFrame,
  sendMessageToOriginatingFrame,
} from '@shared/messaging/send-message-to-originating-frame';
import { RpcErrorMessage } from '@shared/rpc/methods/validation.utils';

import { RequestEndedError } from './request-ended-error';

/** JSON-RPC client code of a request that ended without a transaction being sent. */
const notSentCode = 4002;

/** The way on for a request whose approval was taken. */
export interface ApprovedRequest {
  signedNotSent(): Promise<void>;
  sending(rawTx: string, bitcoinUrl: string, successOf: (txid: string) => unknown): Promise<void>;
  sendingFailed(rawTx: string, cause: unknown, data?: Record<string, string>): Promise<void>;
  succeed(response: unknown): Promise<void>;
}

interface SiteRequest {
  method: 'signPsbt' | 'sendTransfer';
  requestId: string;
  /** What the request is kept under. */
  requestKey: string;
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
export function requestAnswers({ method, requestId, requestKey, frame }: SiteRequest) {
  function error(code: number, message: string, data?: Record<string, string>) {
    return createRpcErrorResponse(method, { id: requestId, error: { code, message, data } });
  }
  const refusal = error(RpcErrorCode.INVALID_REQUEST, RpcErrorMessage.RefusedByWallet);

  async function deliver(response: unknown) {
    try {
      await sendMessageToOriginatingFrame(frame, response);
      await answerDelivered(requestKey);
    } catch (e) {
      logger.error('The answer is not known to be delivered, so it stays kept', e);
    }
  }
  /**
   * Gives the site its one answer. The request is over before the answer
   * leaves, so nothing is signed or sent for it any more, and a request that
   * was over already gets none. When neither can be stored, nothing is
   * answered here: the site hears the kept answer once the window is closed.
   * So it does when this page ends before the answer is delivered.
   */
  async function answer(response: unknown, { isOutcomeUnknown = false } = {}) {
    try {
      if (!(await takeAnswer(requestKey, response, { isOutcomeUnknown }))) return;
    } catch (e) {
      return logger.error('The request could not be ended, so it is not answered yet', e);
    }
    void deliver(response);
  }
  /** Keeps what the site hears from the next step on; a request that is over takes no step. */
  async function keep(stage: 'signed' | 'sending', kept: AnswerOnClose) {
    if (!(await keepAnswerOnClose(requestKey, stage, kept))) throw new RequestEndedError('gone');
  }
  function errorOnClose(code: number, message: string): AnswerOnClose {
    return { kind: 'answer', response: error(code, message) };
  }

  /** What only an approved request can do. */
  const approvedRequest: ApprovedRequest = {
    /**
     * The signature exists, and nothing was sent yet. When that cannot be
     * recorded the site hears at once that nothing was sent, and this rejects,
     * so nothing is.
     */
    async signedNotSent() {
      try {
        await keep('signed', errorOnClose(notSentCode, RpcErrorMessage.ClosedBeforeSending));
      } catch (e) {
        await answer(error(notSentCode, RpcErrorMessage.NotSent));
        throw e;
      }
    },
    /** The transaction leaves next; `successOf` is the site's result once the network has it. */
    sending(rawTx: string, bitcoinUrl: string, successOf: (txid: string) => unknown) {
      const txid = txidOf(rawTx);
      return keep('sending', {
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
        return answer(error(RpcErrorCode.INTERNAL_ERROR, SendingOutcomeUnknown, { txid }), {
          isOutcomeUnknown: true,
        });
      }
      return answer(error(notSentCode, 'Failed to broadcast transaction', data));
    },
    /** The site gets what it asked for. */
    succeed: response => answer(response),
  };

  return {
    /** The wallet does not sign the request. */
    refuse() {
      return answer(refusal);
    },
    /** The person rejects the request. */
    reject(message: string) {
      return answer(error(RpcErrorCode.USER_REJECTION, message));
    },
    /** The dialog shows a refusal that reading again may lift, or shows none any more. */
    showRefusal(isRefused: boolean) {
      const kept = isRefused
        ? keepAnswerOnClose(requestKey, 'refused', { kind: 'answer', response: refusal })
        : withdrawRefusalOnClose(requestKey);
      kept.catch(e => logger.error('The refusal of the request was not recorded', e));
    },
    /**
     * The person approved the request, and nothing is signed yet. Signing and
     * sending go on with the result only. A request is approved once: one that
     * was approved or answered before gives a `RequestEndedError` instead.
     */
    async approve(): Promise<ApprovedRequest> {
      const end = await takeApproval(
        requestKey,
        errorOnClose(notSentCode, RpcErrorMessage.ClosedBeforeSigning)
      );
      if (end !== null) throw new RequestEndedError(end);
      return approvedRequest;
    },
  };
}
