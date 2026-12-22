import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

/** Whether a broadcast clearly went out, or may have: also while its answer is not in yet. */
export type SpendOutcome = 'sent' | 'unclear';

/**
 * One try to broadcast a transaction. The id tells it from another try with the
 * same coins, whose note a refusal of this one must not take away.
 */
export interface SpendAttempt {
  id: string;
  outpoints: string[];
}

/** `<txid>:<vout>`, the txid in lower-case hex. */
const OUTPOINT = /^[0-9a-f]{64}:(0|[1-9]\d{0,9})$/u;

export function isOutpoint(value: unknown): value is string {
  return typeof value === 'string' && OUTPOINT.test(value);
}

/** The outpoints a raw transaction spends; throws on bytes that are no transaction. */
export function outpointsSpentBy(rawHex: string): string[] {
  return btc.RawTx.decode(hex.decode(rawHex)).inputs.map(
    ({ txid, index }) => `${hex.encode(txid)}:${index}`
  );
}
