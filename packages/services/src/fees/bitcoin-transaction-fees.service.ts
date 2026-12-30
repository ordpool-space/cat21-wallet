import { injectable } from 'inversify';

import { CoinSelectionRecipient } from '@leather.io/bitcoin';
import { type BitcoinTransactionFees } from '@leather.io/models';

import { BitcoinCoinSelectionService } from '../coin-selection/bitcoin-coin-selection.service';
/* HACK -- Cat21: the fee rates come from `OrdpoolFeeRatesClient` (ordpool on mainnet,
 * the public test APIs elsewhere); no request goes to the Leather API. */
import { OrdpoolFeeRatesClient } from '../infrastructure/api/ordpool/ordpool-fee-rates.client';
import type { PreciseFeeRates } from '../infrastructure/api/ordpool/precise-fee-rates';
import { AccountRequest } from '../types';
import { createBitcoinTransactionFeeQuote } from './bitcoin-transaction-fees.utils';

@injectable()
export class BitcoinTransactionFeesService {
  constructor(
    private readonly feeRatesClient: OrdpoolFeeRatesClient,
    private readonly coinSelectionService: BitcoinCoinSelectionService
  ) {}

  /* HACK -- Cat21: the rate of each tier alone, for a caller that has no transaction yet. */
  async getBitcoinFeeRates(signal?: AbortSignal): Promise<PreciseFeeRates> {
    return this.feeRatesClient.fetchBitcoinFeeRates({ signal });
  }

  async getBitcoinTransactionFees(
    account: AccountRequest,
    recipients: CoinSelectionRecipient[],
    isMaxSpend = false,
    signal?: AbortSignal
  ): Promise<BitcoinTransactionFees> {
    const feeRates = await this.feeRatesClient.fetchBitcoinFeeRates({ signal });

    const [
      { fee: lowFee, estimatedTxSize: lowTxVBytes },
      { fee: standardFee, estimatedTxSize: standardTxVBytes },
      { fee: highFee, estimatedTxSize: highTxVBytes },
    ] = await Promise.all([
      this.coinSelectionService.performCoinSelection({
        account,
        recipients,
        isMaxSpend,
        feeRate: feeRates.low.rate,
      }),
      this.coinSelectionService.performCoinSelection({
        account,
        recipients,
        isMaxSpend,
        feeRate: feeRates.standard.rate,
      }),
      this.coinSelectionService.performCoinSelection({
        account,
        recipients,
        isMaxSpend,
        feeRate: feeRates.high.rate,
      }),
    ]);
    return await Promise.resolve({
      chain: 'bitcoin',
      options: {
        low: createBitcoinTransactionFeeQuote(lowFee, feeRates.low.rate, lowTxVBytes),
        standard: createBitcoinTransactionFeeQuote(
          standardFee,
          feeRates.standard.rate,
          standardTxVBytes
        ),
        high: createBitcoinTransactionFeeQuote(highFee, feeRates.high.rate, highTxVBytes),
      },
    });
  }
}
