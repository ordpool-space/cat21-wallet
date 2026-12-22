import { deriveAddressAt } from '@leather.io/bitcoin';
import type { BitcoinNetworkModes } from '@leather.io/models';

import type { MempoolTransaction, MempoolUtxo } from '../mempool/mempool-api.schema';
import type { EsploraAddressClient } from './esplora-address.client';

/**
 * The addresses of one account descriptor, derived locally and asked one per
 * request on the network's own Esplora API.
 *
 * A full scan walks the receive chain (0) and the change chain (1) from index
 * 0 and stops after `ADDRESS_GAP_LIMIT` unused addresses in a row. An address
 * is used when `/address/<a>/txs` lists at least one transaction; that answer
 * is also the first page of its history. Only used addresses are asked for
 * further pages and for their coins.
 *
 * A refresh asks receive index 0, the addresses the last scan found used, and
 * the first address past the highest used one per chain; when that one has
 * become used, it goes on to the next until one is unused, so the window moves
 * with the wallet. Index 0 is the address the wallet shows and pays from, so
 * what arrives there is seen even when only a higher index was used before, as
 * by another wallet with the same seed. Funds sent to an address further out,
 * or to another unused address below the highest used one, are seen at the next
 * full scan (unlock, account switch, "Try again"). A security decision sets
 * this refresh.
 *
 * Any failed request rejects the whole scan, and the other requests of the
 * scan are aborted: there is no partial set.
 */

/**
 * BIP44, "Address gap limit": "Address gap limit is currently set to 20."
 * Applied per chain, receive and change, because the same seed can have used
 * change addresses in another wallet.
 */
export const ADDRESS_GAP_LIMIT = 20;

/**
 * A full page of `/address/<a>/txs`: electrs answers at most `max_txs`
 * transactions, which defaults to `rest_default_max_mempool_txs`, 50
 * (ordpool-electrs `src/rest.rs` address txs route, `src/config.rs`). A
 * shorter page is the last one.
 */
const TXS_PAGE_SIZE = 50;

/**
 * The most transactions read per descriptor: 5 pages of 150, the cap of
 * `getDescriptorTransactions` in `bitcoin-transactions.service.ts` of
 * leather-io/mono a6460b4d, the source this wallet is cloned from. Past it
 * the history of a descriptor is cut off; the newest transactions come
 * first on every page, so the pending ones the outbound check reads are
 * inside it.
 */
const MAX_TXS_PER_DESCRIPTOR = 5 * 150;

type AddressChain = 0 | 1;

interface ScannedAddress {
  address: string;
  path: string;
  chain: AddressChain;
  index: number;
  txs: MempoolTransaction[];
  utxos: MempoolUtxo[];
}

/** The used indices per chain, the memory a refresh starts from. */
export interface ScanFrontier {
  receive: number[];
  change: number[];
}

export interface DescriptorScan {
  /** Every address of the descriptor this scan asked, used or not, to its derivation path. */
  derivedPaths: ReadonlyMap<string, string>;
  /** The used addresses, receive chain first, by index. */
  used: ScannedAddress[];
  frontier: ScanFrontier;
}

interface ScanDescriptorArgs {
  descriptor: string;
  network: BitcoinNetworkModes;
  client: EsploraAddressClient;
  /** Absent: a full gap scan. Present: a refresh (receive index 0, the used ones, the next). */
  previous: ScanFrontier | undefined;
  signal: AbortSignal | undefined;
}

interface Discovered {
  address: string;
  path: string;
  chain: AddressChain;
  index: number;
  firstPage: MempoolTransaction[];
}

function linkedController(signal: AbortSignal | undefined): AbortController {
  const controller = new AbortController();
  if (signal?.aborted) controller.abort(signal.reason);
  signal?.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  return controller;
}

/** Runs every task; on the first failure aborts the rest and rejects with that failure. */
async function allOrAbort<T>(controller: AbortController, tasks: (() => Promise<T>)[]) {
  return Promise.all(
    tasks.map(task =>
      task().catch((error: unknown) => {
        controller.abort();
        throw error;
      })
    )
  );
}

export async function scanDescriptor({
  descriptor,
  network,
  client,
  previous,
  signal,
}: ScanDescriptorArgs): Promise<DescriptorScan> {
  const controller = linkedController(signal);
  const scanSignal = controller.signal;
  const derivedPaths = new Map<string, string>();

  function derive(chain: AddressChain, index: number) {
    const derived = deriveAddressAt({
      accountDescriptor: descriptor,
      network,
      changeIndex: chain,
      addressIndex: index,
    });
    derivedPaths.set(derived.address, derived.path);
    return derived;
  }

  async function ask(chain: AddressChain, index: number): Promise<Discovered> {
    const { address, path } = derive(chain, index);
    const firstPage = await client.fetchTxsPage(address, undefined, scanSignal);
    return { address, path, chain, index, firstPage };
  }

  /** Asks from `from` on until `stopAfterUnused` unused addresses in a row. */
  async function walk(chain: AddressChain, from: number, stopAfterUnused: number) {
    const found: Discovered[] = [];
    let unusedInRow = 0;
    for (let index = from; unusedInRow < stopAfterUnused; index += 1) {
      const asked = await ask(chain, index);
      if (asked.firstPage.length > 0) {
        found.push(asked);
        unusedInRow = 0;
      } else {
        unusedInRow += 1;
      }
    }
    return found;
  }

  async function discoverChain(chain: AddressChain, usedBefore: number[] | undefined) {
    if (!usedBefore) return walk(chain, 0, ADDRESS_GAP_LIMIT);
    const next = usedBefore.length > 0 ? Math.max(...usedBefore) + 1 : 0;
    // The chain with index 0 unused and a higher one used: `walk` starts past it.
    const isFirstSkipped = chain === 0 && next > 0 && !usedBefore.includes(0);
    const known: Discovered[] = [];
    for (const index of isFirstSkipped ? [0, ...usedBefore] : usedBefore) {
      const asked = await ask(chain, index);
      if (asked.firstPage.length > 0) known.push(asked);
    }
    return [...known, ...(await walk(chain, next, 1))];
  }

  const [receive, change] = await allOrAbort(controller, [
    () => discoverChain(0, previous?.receive),
    () => discoverChain(1, previous?.change),
  ]);
  const discovered = [...receive, ...change];

  let txsRead = discovered.reduce((sum, d) => sum + d.firstPage.length, 0);
  async function readHistory(found: Discovered): Promise<MempoolTransaction[]> {
    const txs = [...found.firstPage];
    let page = found.firstPage;
    while (page.length >= TXS_PAGE_SIZE && txsRead < MAX_TXS_PER_DESCRIPTOR) {
      const last = page[page.length - 1];
      page = await client.fetchTxsPage(found.address, last.txid, scanSignal);
      txsRead += page.length;
      txs.push(...page);
    }
    return txs;
  }

  const used = await allOrAbort(
    controller,
    discovered.map(found => async (): Promise<ScannedAddress> => {
      const [txs, utxos] = await Promise.all([
        readHistory(found),
        client.fetchUtxos(found.address, scanSignal),
      ]);
      return {
        address: found.address,
        path: found.path,
        chain: found.chain,
        index: found.index,
        txs,
        utxos,
      };
    })
  );

  return {
    derivedPaths,
    used,
    frontier: {
      receive: used.filter(a => a.chain === 0).map(a => a.index),
      change: used.filter(a => a.chain === 1).map(a => a.index),
    },
  };
}
