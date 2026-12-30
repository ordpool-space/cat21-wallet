import {
  BroadcastNotSentError,
  BroadcastOutcomeUnknownError,
  broadcastVia,
} from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { lateState, resultOfError } from './outcome-unknown';
import { SEND_REFUSALS, SendRefusedError } from './send-refusals';

/** A legacy transaction with one input, `11...11`:5, and one empty output. */
const rawTx = `0200000001${'11'.repeat(32)}0500000000ffffffff01${'00'.repeat(13)}`;

/** The error the wallet has of a node that answers so. */
function nodeSays(status: number, code: number, message: string) {
  const body = `sendrawtransaction RPC error: ${JSON.stringify({ code, message })}`;
  return broadcastVia(() => Promise.resolve(new Response(body, { status })))(rawTx).then(
    () => {
      throw new Error('the broadcast went through');
    },
    (error: unknown) => error
  );
}

describe('the result of a send that ended with an error', () => {
  it.each(SEND_REFUSALS)('is that it was not sent when the wallet did not send it: %s', reason => {
    expect(resultOfError(new SendRefusedError(reason))).toBe('failed');
  });

  it('is that it was not sent when the server forwarded nothing', () => {
    expect(resultOfError(new BroadcastNotSentError(3))).toBe('failed');
  });

  it.each([
    ['failed', -26, 'min relay fee not met, 11 < 14'],
    ['failed', -26, 'too-long-mempool-chain'],
    ['failed', -26, 'dust'],
    ['failed', -26, 'insufficient fee, rejecting replacement'],
    ['sent', -27, 'Transaction outputs already in utxo set'],
    ['sent', -26, 'txn-already-in-mempool'],
    ['unknown', -25, 'bad-txns-inputs-missingorspent'],
    ['unknown', -26, 'txn-mempool-conflict'],
    ['unknown', -26, 'a reason nobody has heard of'],
  ])('is "%s" when the node answers %i %s', async (result, code, message) => {
    expect(resultOfError(await nodeSays(400, code, message))).toBe(result);
  });

  it('is unknown when any other server answers, or none', async () => {
    expect(resultOfError(await nodeSays(403, -26, 'dust'))).toBe('unknown');
    expect(resultOfError(await nodeSays(502, -26, 'dust'))).toBe('unknown');
    expect(resultOfError(new BroadcastOutcomeUnknownError('no answer'))).toBe('unknown');
    expect(resultOfError(new Error('Failed to fetch'))).toBe('unknown');
    expect(resultOfError('no error at all')).toBe('unknown');
  });
});

it('is kept with its txid, but for a transaction that was not sent', () => {
  const late = { of: 'the wallet', txid: 'the txid' };
  expect(lateState({ result: 'sent', ...late })).toEqual({ late: 'sent', ...late });
  expect(lateState({ result: 'unknown', ...late })).toEqual({ isOutcomeUnknown: true, ...late });
  expect(lateState({ result: 'failed', ...late })).toEqual({ late: 'failed', of: late.of });
  expect(lateState({ result: 'unknown', of: late.of })).toEqual({
    isOutcomeUnknown: true,
    of: late.of,
  });
});
