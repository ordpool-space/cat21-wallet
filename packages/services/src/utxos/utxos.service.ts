import { inject, injectable } from 'inversify';
/* HACK -- Cat21: one coin per outpoint, from the SDK's shared helper. */
import { dedupeUtxosByOutpoint } from 'ordpool-sdk/core';

import { OwnedUtxo } from '@leather.io/models';
import { hasBitcoinAddress } from '@leather.io/utils';

/* HACK -- Cat21: Cat21OrdApiClient + fetchCatBearingUtxoIds imports per
 * Phase 3.0 safety. Without these, BtcBalancesService cannot route cat-bearing
 * UTXOs out of the `available` bucket. */
import {
  Cat21OrdApiClient,
  fetchCatBearingUtxoIds,
} from '../infrastructure/api/cat21-ord/cat21-ord-api.client';
import type { CatProbeOutcome } from '../infrastructure/api/cat21-ord/fetch-cat-bearing-utxo-ids';
/* HACK -- Cat21: the account's coins and history come from the network's own
 * Esplora API, address by address (`AddressScanService`), on every network. */
import type { DescriptorScan } from '../infrastructure/api/esplora/address-scan';
import { AddressScanService } from '../infrastructure/api/esplora/address-scan.service';
import { selectBitcoinNetworkMode } from '../infrastructure/settings/settings.selectors';
import type { SettingsService } from '../infrastructure/settings/settings.service';
import { Types } from '../inversify.types';
import { accountTransactionsOf } from '../transactions/bitcoin-transactions.service';
import { AccountRequest } from '../types/request.types';
import { createOwnedUtxoFromMempool, getUtxoTotals } from './utxos.utils';

/* HACK -- Cat21: a coin the cat probe could not check, with the probe's cause.
 * It sits in `protected` (held back), and is listed here because it would
 * count as available had the probe answered. */
export interface UncheckedUtxo {
  utxo: OwnedUtxo;
  cause: string;
}

export interface UtxoTotals {
  confirmed: OwnedUtxo[];
  inbound: OwnedUtxo[];
  outbound: OwnedUtxo[];
  /* HACK -- Cat21: `protected` bucket re-added per ADR-12. Holds cat-bearing
   * UTXOs and UTXOs the cat probe could not check, none of which the BTC send
   * flow may spend. On mainnet `getDescriptorUtxos` probes every UTXO on
   * cat21-ord and `getUtxoTotals` routes both kinds here, into `unspendable`,
   * and out of `available`; on other networks the bucket is empty. */
  protected: OwnedUtxo[];
  dust: OwnedUtxo[];
  unspendable: OwnedUtxo[];
  available: OwnedUtxo[];
  /* HACK -- Cat21: the protected UTXOs the cat probe could not check and that
   * would otherwise be available, with the probe's cause. The available
   * balance is not known while this list is not empty. */
  unchecked: UncheckedUtxo[];
}

export const emptyUtxos: UtxoTotals = {
  confirmed: [],
  inbound: [],
  outbound: [],
  protected: [],
  dust: [],
  unspendable: [],
  available: [],
  unchecked: [],
};

@injectable()
export class UtxosService {
  constructor(
    /* HACK -- Cat21: the address scan is the one source of the account's coins
     * and history. */
    private readonly addressScanService: AddressScanService,
    @inject(Types.SettingsService) private readonly settings: SettingsService,
    /* HACK -- Cat21: Cat21OrdApiClient injected for per-UTXO cat probing per
     * Phase 3.0 safety. Used on mainnet only; on every other network no probe runs. */
    private readonly cat21OrdClient: Cat21OrdApiClient
  ) {}
  /**
   * Retrieve categorized UTXO lists for given Bitcoin account.
   */
  public async getAccountUtxos(
    { account, exclusions }: AccountRequest,
    signal?: AbortSignal
  ): Promise<UtxoTotals> {
    if (!hasBitcoinAddress(account)) return emptyUtxos;

    /* HACK -- Cat21: one set for the account, so a transaction that spends
     * from both of its descriptors is read once and its owned inputs are
     * marked against all of the account's addresses. */
    const descriptors = [
      ...(!exclusions?.nativeSegwitAddresses ? [account.bitcoin.nativeSegwitDescriptor] : []),
      ...(!exclusions?.taprootAddresses ? [account.bitcoin.taprootDescriptor] : []),
    ];
    return this.getUtxoTotalsOf(account.id.fingerprint, descriptors, signal);
  }

  /**
   * Retrieve categorized UTXO lists for given Bitcoin xpub descriptor.
   */
  public async getDescriptorUtxos(
    fingerprint: string,
    descriptor: string,
    signal?: AbortSignal
  ): Promise<UtxoTotals> {
    return this.getUtxoTotalsOf(fingerprint, [descriptor], signal);
  }

  /* HACK -- Cat21: the coins and history of the given descriptors, from one
   * address scan each. A failed scan rejects: there is no partial and no empty
   * set. The first failure also stops this call's wait for the other scans,
   * which ends a scan nobody else waits for (`AddressScanService.scan`). */
  private async getUtxoTotalsOf(
    fingerprint: string,
    descriptors: string[],
    signal?: AbortSignal
  ): Promise<UtxoTotals> {
    const scans = await scanAllOrNone(descriptors, signal, (descriptor, scanSignal) =>
      this.addressScanService.scan(descriptor, scanSignal)
    );
    const totalUtxos = ownedUtxosOf(scans, fingerprint);
    const btcTxs = accountTransactionsOf(scans);
    /* HACK -- Cat21: cat-bearing UTXO probe per Phase 3.0 safety. Per-output
     * /output query on cat21-ord, rate-limited. A coin the probe names a cat on
     * and a coin it could not check (see fetchCatBearingUtxoIds doc) both land
     * in the `protected` bucket and never reach `available`. */
    const networkMode = selectBitcoinNetworkMode(this.settings.getSettings());
    const catProbe: CatProbeOutcome =
      networkMode === 'mainnet'
        ? await fetchCatBearingUtxoIds(this.cat21OrdClient, totalUtxos, { signal })
        : { catBearing: [], unchecked: [] };
    return getUtxoTotals(fingerprint, totalUtxos, btcTxs, catProbe);
  }
}

/* HACK -- Cat21: every descriptor's scan, or the first failure. On that
 * failure the wait for the others ends at once (their scans see an abort), so
 * no request is spent on an account read that has already failed. */
async function scanAllOrNone(
  descriptors: string[],
  signal: AbortSignal | undefined,
  scan: (descriptor: string, signal: AbortSignal) => Promise<DescriptorScan>
): Promise<DescriptorScan[]> {
  const siblings = new AbortController();
  function forwardAbort() {
    siblings.abort(signal?.reason);
  }
  if (signal?.aborted) siblings.abort(signal.reason);
  signal?.addEventListener('abort', forwardAbort, { once: true });
  try {
    return await Promise.all(
      descriptors.map(descriptor =>
        scan(descriptor, siblings.signal).catch((error: unknown) => {
          siblings.abort();
          throw error;
        })
      )
    );
  } finally {
    signal?.removeEventListener('abort', forwardAbort);
  }
}

/* HACK -- Cat21: the coins of every used address the scans found, with the
 * address and derivation path they were read for, one per outpoint. Around a
 * confirmation electrs lists the same outpoint twice on `/address/<a>/utxo`,
 * once confirmed and once not; `dedupeUtxosByOutpoint` keeps the confirmed
 * copy, so the cat probe asks each outpoint once and `getUtxoTotals` counts it
 * once. */
function ownedUtxosOf(scans: DescriptorScan[], fingerprint: string): OwnedUtxo[] {
  const coins = dedupeUtxosByOutpoint(
    scans.flatMap(scan =>
      scan.used.flatMap(found =>
        found.utxos.map(utxo => ({ ...utxo, address: found.address, path: found.path }))
      )
    )
  );
  return coins.map(coin => createOwnedUtxoFromMempool(coin, fingerprint));
}
