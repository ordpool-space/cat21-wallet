import { describe, expect, it, vi } from 'vitest';

import { AccountAddresses } from '@leather.io/models';

/* HACK -- Cat21: the history comes from the address scan of each descriptor;
   the scan is stubbed at the service's IO boundary. */
import type { DescriptorScan } from '../infrastructure/api/esplora/address-scan';
import { AddressScanService } from '../infrastructure/api/esplora/address-scan.service';
import { MempoolApiClient } from '../infrastructure/api/mempool/mempool-api.client';
import { mempoolTransactionSchema } from '../infrastructure/api/mempool/mempool-api.schema';
import { SettingsService } from '../infrastructure/settings/settings.service';
import { BitcoinTransactionsService } from './bitcoin-transactions.service';

function esploraTx(txid: string) {
  return mempoolTransactionSchema.parse({
    txid,
    status: { confirmed: true, block_height: 900_000 },
    vin: [],
    vout: [{ scriptpubkey_address: 'bc1qsomeone', value: 1000 }],
  });
}

function scanOf(address: string, txids: string[]): DescriptorScan {
  return {
    derivedPaths: new Map([[address, 'path']]),
    used: [{ address, path: 'path', chain: 0, index: 0, txs: txids.map(esploraTx), utxos: [] }],
    frontier: { receive: [0], change: [] },
  };
}

const settings: SettingsService = {
  getSettings: () => {
    throw new Error('not read: the address scan is stubbed');
  },
};

describe(BitcoinTransactionsService.name, () => {
  describe('getAccountTransactions', () => {
    it('deduplicates transactions with the same txid from different descriptors', async () => {
      const duplicateTx = 'abc123';
      const uniqueTx = 'def456';
      const nativeSegwitDescriptor = 'wpkh(...)';
      const taprootDescriptor = 'tr(...)';
      const mockAccount: AccountAddresses = {
        id: {
          fingerprint: 'asdf',
          accountIndex: 0,
        },
        bitcoin: {
          nativeSegwitDescriptor,
          taprootDescriptor,
        },
      };
      const addressScan = new AddressScanService(settings);
      vi.spyOn(addressScan, 'scan').mockImplementation(descriptor =>
        Promise.resolve(
          descriptor === nativeSegwitDescriptor
            ? scanOf('bc1qsegwit', [duplicateTx])
            : scanOf('bc1ptaproot', [duplicateTx, uniqueTx])
        )
      );

      const service = new BitcoinTransactionsService(
        addressScan,
        Object.create(MempoolApiClient.prototype),
        settings
      );
      const result = await service.getAccountTransactions(mockAccount);
      expect(result).toHaveLength(2);
      expect(result[0].txid).toEqual(duplicateTx);
      expect(result[1].txid).toEqual(uniqueTx);
    });

    it('should return empty array for accounts without bitcoin address info', async () => {
      const mockAccount: AccountAddresses = {
        id: {
          fingerprint: 'asdfsdf',
          accountIndex: 0,
        },
      };
      const service = new BitcoinTransactionsService(
        new AddressScanService(settings),
        Object.create(MempoolApiClient.prototype),
        settings
      );
      const result = await service.getAccountTransactions(mockAccount);
      expect(result).toEqual([]);
    });
  });
});
