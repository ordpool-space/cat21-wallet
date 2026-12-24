import { useState } from 'react';

import type { Money, OwnedUtxo } from '@leather.io/models';

import { logger } from '@shared/logger';

import { useCalculateMaxBitcoinSpend } from '@app/common/hooks/balance/use-calculate-max-spend';
import { whyNotSigned } from '@app/common/nothing-signed';
import { useGenerateUnsignedBitcoinTx } from '@app/common/transactions/bitcoin/use-generate-bitcoin-tx';
import { useSignBitcoinTx } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';

interface UseBtcSendTransactionArgs {
  recipient: string;
  /** The typed amount; "send max" has its own at every rate. */
  amount: Money;
  isSendingMax: boolean;
  utxos: OwnedUtxo[];
}

/** Builds and signs the transaction of a plain send, for the fee page and the review page. */
export function useBtcSendTransaction(args: UseBtcSendTransactionArgs) {
  const { recipient, isSendingMax, utxos } = args;
  const generateTx = useGenerateUnsignedBitcoinTx();
  const calcMaxSpend = useCalculateMaxBitcoinSpend();
  const signTx = useSignBitcoinTx();
  const [notSigned, setNotSigned] = useState<string | null>(null);

  /** What the transaction sends at a fee rate; without one, at the standard rate. */
  function amountAtRate(feeRate?: number) {
    return isSendingMax ? calcMaxSpend(recipient, utxos, feeRate).amount : args.amount;
  }
  function buildAt(feeRate: number) {
    const amount = amountAtRate(feeRate);
    return generateTx(
      { amount, recipients: [{ address: recipient, amount }] },
      feeRate,
      utxos,
      isSendingMax
    );
  }

  return {
    /** Why the last try signed nothing, for the page to show until the next one. */
    notSigned,
    closeNotSigned: () => setNotSigned(null),
    amountAtRate,
    buildAt,
    /** The signed transaction as hex, or `null` with the reason in `notSigned`. */
    async sign({ psbt, signingConfig }: NonNullable<ReturnType<typeof buildAt>>) {
      try {
        const signedTx = await signTx(psbt, signingConfig);
        signedTx.finalize();
        return signedTx.hex;
      } catch (error) {
        const { text, kind } = whyNotSigned(error);
        logger.error('The send was not signed', { kind });
        setNotSigned(text);
        return null;
      }
    },
  };
}
