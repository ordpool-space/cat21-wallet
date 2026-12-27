import { describe, expect, it, vi } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

import outputWithCat from '../infrastructure/api/cat21-ord/__fixtures__/output-with-cat.json';
import outputWithoutCat from '../infrastructure/api/cat21-ord/__fixtures__/output-without-cat.json';
import { Cat21OrdApiClient } from '../infrastructure/api/cat21-ord/cat21-ord-api.client';
import type { DescriptorScan } from '../infrastructure/api/esplora/address-scan';
import { AddressScanService } from '../infrastructure/api/esplora/address-scan.service';
import { mempoolUtxoSchema } from '../infrastructure/api/mempool/mempool-api.schema';
import type { SettingsService } from '../infrastructure/settings/settings.service';
import { UtxosService } from './utxos.service';

/**
 * The caller half of WAL HARD RULE #2 (a cat-bearing UTXO is never spent by the
 * BTC send flow): on mainnet `getDescriptorUtxos` must hand the UTXOs cat21-ord
 * reports as holding a cat to `getUtxoTotals`, which routes them into
 * `protected`. A 546-sat cat is above the dust threshold, so without this
 * hand-over it would sit in `available`.
 *
 * The collaborators are stubbed at the service's IO boundary. cat21-ord answers
 * with the captured `/output` responses in `__fixtures__` (a real 546-sat cat,
 * and a coin without one); the address scan answers with the coins of one used
 * address, in the shape of Esplora's `/address/<a>/utxo`.
 */

// The cat UTXO is the captured cat's own outpoint.
const CAT = { txid: outputWithCat.transaction, vout: 0, value: 546 };
const PLAIN = { txid: 'a'.repeat(64), vout: 1, value: 50_000 };

function esploraUtxo(u: typeof CAT) {
  return mempoolUtxoSchema.parse({ ...u, status: { confirmed: true, block_height: 840_000 } });
}

function scanWith(utxos: (typeof CAT)[]): DescriptorScan {
  return {
    derivedPaths: new Map([['bc1qtest', 'm/84/0/0/0/0']]),
    used: [
      {
        address: 'bc1qtest',
        path: 'm/84/0/0/0/0',
        chain: 0,
        index: 0,
        txs: [],
        utxos: utxos.map(esploraUtxo),
      },
    ],
    frontier: { receive: [0], change: [] },
  };
}

function service(networkId: 'mainnet' | 'regtest' | 'testnet4') {
  const settings: SettingsService = {
    getSettings: () => ({
      network: defaultNetworksKeyedById[networkId],
      quoteCurrency: 'USD',
      assetVisibility: {},
    }),
  };
  const addressScan = new AddressScanService(settings);
  vi.spyOn(addressScan, 'scan').mockResolvedValue(scanWith([CAT, PLAIN]));
  const cat21OrdClient: Cat21OrdApiClient = Object.create(Cat21OrdApiClient.prototype);
  const fetchOutput = vi
    .spyOn(cat21OrdClient, 'fetchOutput')
    .mockImplementation(outpoint =>
      Promise.resolve(outpoint === `${CAT.txid}:${CAT.vout}` ? outputWithCat : outputWithoutCat)
    );
  const utxos = new UtxosService(addressScan, settings, cat21OrdClient);
  return { utxos, fetchOutput };
}

describe('UtxosService.getDescriptorUtxos', () => {
  it.each(['mainnet', 'regtest'] as const)(
    'on %s routes the UTXO cat21-ord reports as holding a cat into protected, never available',
    async networkId => {
      const { utxos } = service(networkId);
      const totals = await utxos.getDescriptorUtxos('f', 'wpkh(xpub)');
      expect(totals.protected.map(u => u.txid)).toEqual([CAT.txid]);
      expect(totals.available.map(u => u.txid)).toEqual([PLAIN.txid]);
    }
  );

  it('INTENDED BOUNDARY: without a cat21-ord no probe runs and the protected bucket is empty', async () => {
    // WAL HARD RULE #2 applies where the table of servers has a cat21-ord: testnet and signet have no
    // cat21-ord, and probing anyway would (fail closed) lock every UTXO and
    // block every send there. This pins that boundary as a decision.
    const { utxos, fetchOutput } = service('testnet4');
    const totals = await utxos.getDescriptorUtxos('f', 'tr(xpub)');
    expect(totals.protected).toEqual([]);
    expect(fetchOutput).toHaveBeenCalledTimes(0);
  });

  it('maps an Esplora coin to an owned UTXO with the address, path and key origin it was read for', async () => {
    const { utxos } = service('testnet4');
    const totals = await utxos.getDescriptorUtxos('deadbeef', 'wpkh(xpub)');
    expect(totals.confirmed[0]).toMatchObject({
      txid: CAT.txid,
      vout: CAT.vout,
      value: CAT.value,
      height: 840_000,
      address: 'bc1qtest',
      path: 'm/84/0/0/0/0',
      keyOrigin: 'deadbeef/84/0/0/0/0',
    });
  });
});
