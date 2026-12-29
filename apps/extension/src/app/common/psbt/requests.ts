import type { TransactionInput } from '@scure/btc-signer/psbt';

import type { Money } from '@leather.io/models';

import type { StandingAnswer } from '@shared/cat21/spent-outpoints';

import type {
  ApprovedCoin,
  ShownRequest,
  SigningWait,
} from '@app/features/psbt-signer/psbt-signing.types';
import type { SentAmounts } from '@app/features/psbt-signer/sent-amounts';

export interface SignPsbtArgs {
  /* HACK -- Cat21: what the page after sending names, `null` when it names no amount. Upstream:
   * the totals of the account's two addresses, `addressNativeSegwitTotal` and
   * `addressTaprootTotal`. */
  sent?: SentAmounts | null;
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
