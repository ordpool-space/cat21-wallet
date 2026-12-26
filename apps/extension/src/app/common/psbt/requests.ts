import type { TransactionInput } from '@scure/btc-signer/psbt';
import { PsbtPayload } from '@stacks/connect-jwt';
import { decodeToken } from 'jsontokens';

import type { Money } from '@leather.io/models';
import { isString } from '@leather.io/utils';

import type { StandingAnswer } from '@shared/cat21/spent-outpoints';

import type {
  ApprovedCoin,
  ShownRequest,
  SigningWait,
} from '@app/features/psbt-signer/psbt-signing.types';

export interface SignPsbtArgs {
  /* HACK -- Cat21: what the person gives, net of what comes back. Upstream: the totals
   * of the account's two addresses, `addressNativeSegwitTotal` and `addressTaprootTotal`. */
  amountSent?: Money;
  fee?: Money;
  inputs: TransactionInput[];
  /** HACK -- Cat21: the coins the dialog named; the signer signs no other. */
  approvedCoins?: ApprovedCoin[];
  /** HACK -- Cat21: what it said about other transactions over them, as far as the person agreed. */
  standing?: StandingAnswer;
  /** HACK -- Cat21: what the dialog showed; no other signature is handed out. */
  shown?: ShownRequest;
  /** HACK -- Cat21: the limit of the reads before the signature, for a fee that could not be checked. */
  wait?: SigningWait;
}

export function getPsbtPayloadFromToken(requestToken: string): PsbtPayload {
  const token = decodeToken(requestToken);
  if (isString(token.payload)) throw new Error('Error decoding json token');
  return token.payload as unknown as PsbtPayload;
}
