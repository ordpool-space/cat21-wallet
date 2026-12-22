import type { TransactionInput } from '@scure/btc-signer/psbt';
import { PsbtPayload } from '@stacks/connect-jwt';
import { decodeToken } from 'jsontokens';

import type { Money } from '@leather.io/models';
import { isString } from '@leather.io/utils';

import type { ApprovedCoin } from '@app/features/psbt-signer/psbt-signing.types';

export interface SignPsbtArgs {
  addressNativeSegwitTotal?: Money;
  addressTaprootTotal?: Money;
  fee?: Money;
  inputs: TransactionInput[];
  /** HACK -- Cat21: the coins the dialog named; the signer signs no other. */
  approvedCoins?: ApprovedCoin[];
}

export function getPsbtPayloadFromToken(requestToken: string): PsbtPayload {
  const token = decodeToken(requestToken);
  if (isString(token.payload)) throw new Error('Error decoding json token');
  return token.payload as unknown as PsbtPayload;
}
