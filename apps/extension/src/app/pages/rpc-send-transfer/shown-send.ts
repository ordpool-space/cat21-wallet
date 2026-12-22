import type { useGenerateUnsignedBitcoinTx } from '@app/common/transactions/bitcoin/use-generate-bitcoin-tx';
import type { Fee } from '@app/features/fee-editor/fee-editor.context';
import type { FeeChoice } from '@app/features/shown-fee/fee-choice';
import type { BuiltTransaction, FeeChange } from '@app/features/shown-fee/shown-transaction';

type GeneratedTx = NonNullable<ReturnType<ReturnType<typeof useGenerateUnsignedBitcoinTx>>>;

/** The transaction on the screen of a site's send request, and what it was calculated from. */
export interface ShownSend {
  /** The person's choice; another one is another transaction. */
  choice: Fee;
  /** The fee rate the transaction is built at. */
  rate: number;
  /** The coins it was built over, by outpoint. */
  coins: string;
  transaction: BuiltTransaction<GeneratedTx>;
  /** From when the fee is valid, null when it has to be calculated at the next approval. */
  calculatedAt: number | null;
  /** Why it replaced the one before, and when; null for the first one. */
  replaced: { change: FeeChange; at: number } | null;
}

const optionOf = { slow: 'low', standard: 'standard', fast: 'high' } as const;

export function choiceOf({ priority, feeRate }: Fee): FeeChoice {
  return priority === 'custom' ? { typed: feeRate ?? 0 } : { option: optionOf[priority] };
}
