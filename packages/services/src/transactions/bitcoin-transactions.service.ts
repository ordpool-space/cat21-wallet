import { inject, injectable } from 'inversify';

import { AccountAddresses, BitcoinTransaction } from '@leather.io/models';
import { hasBitcoinAddress } from '@leather.io/utils';

/* HACK -- Cat21: history comes from the network's own Esplora API, address by
 * address (`AddressScanService`), on every network; a single transaction by
 * txid from the same API (`/tx/<txid>`). */
import type { DescriptorScan } from '../infrastructure/api/esplora/address-scan';
import { AddressScanService } from '../infrastructure/api/esplora/address-scan.service';
import { MempoolApiClient } from '../infrastructure/api/mempool/mempool-api.client';
import { selectBitcoinApiUrl } from '../infrastructure/settings/settings.selectors';
import type { SettingsService } from '../infrastructure/settings/settings.service';
import { Types } from '../inversify.types';
import {
  createBitcoinTransactionFromEsplora,
  createBitcoinTransactionFromMempool,
} from './bitcoin-transactions.utils';

/* HACK -- Cat21: the transactions of the given scans, each once, with every
 * input and output owned whose address any of the scans derived. */
export function accountTransactionsOf(scans: DescriptorScan[]): BitcoinTransaction[] {
  const ownedPaths = new Map<string, string>();
  for (const scan of scans) {
    for (const [address, path] of scan.derivedPaths) ownedPaths.set(address, path);
  }
  const byTxid = new Map<string, BitcoinTransaction>();
  for (const scan of scans) {
    for (const found of scan.used) {
      for (const tx of found.txs) {
        if (!byTxid.has(tx.txid)) {
          byTxid.set(tx.txid, createBitcoinTransactionFromEsplora(tx, ownedPaths));
        }
      }
    }
  }
  return Array.from(byTxid.values());
}

@injectable()
export class BitcoinTransactionsService {
  constructor(
    private readonly addressScanService: AddressScanService,
    private readonly mempoolApiClient: MempoolApiClient,
    @inject(Types.SettingsService) private readonly settings: SettingsService
  ) {}

  public async getTransactionByTxId(
    txid: string,
    signal?: AbortSignal
  ): Promise<BitcoinTransaction | null> {
    const mempoolTx = await this.mempoolApiClient.fetchTransactionByTxId(
      txid,
      selectBitcoinApiUrl(this.settings.getSettings()),
      { signal }
    );
    return mempoolTx ? createBitcoinTransactionFromMempool(mempoolTx) : null;
  }

  /* 
    Gets bitcoin transactions for an account
  */
  public async getAccountTransactions(
    account: AccountAddresses,
    signal?: AbortSignal
  ): Promise<BitcoinTransaction[]> {
    if (!hasBitcoinAddress(account)) return [];

    const scans = await Promise.all([
      this.addressScanService.scan(account.bitcoin.nativeSegwitDescriptor, signal),
      this.addressScanService.scan(account.bitcoin.taprootDescriptor, signal),
    ]);
    return accountTransactionsOf(scans);
  }

  /* 
    Gets bitcoin transactions for a descriptor
  */
  public async getDescriptorTransactions(
    descriptor: string,
    signal?: AbortSignal
  ): Promise<BitcoinTransaction[]> {
    return accountTransactionsOf([await this.addressScanService.scan(descriptor, signal)]);
  }
}
