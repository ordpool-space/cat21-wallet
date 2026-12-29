import type { TransactionInput } from '@scure/btc-signer/psbt';

import type { Money } from '@leather.io/models';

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
  /** HACK -- Cat21: null when the outputs take more than the inputs hold. Upstream: fee?: Money; */
  fee?: Money | null;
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
