import { onBuiltIn } from '@tests/unit/sent-on';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  WalletDefaultNetworkConfigurationIds as NetworkIds,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import type { SpendAttempt } from '@shared/cat21/spent-outpoints';
import { logger } from '@shared/logger';
import { SENT_TRANSACTIONS_KEY } from '@shared/storage/sent-transactions-key';

import { createOneAtATime } from './one-at-a-time';
import { MAX_KEPT_HEX, createSentTransactions } from './sent-transactions';

const TX_A = 'b1'.repeat(32);
const TX_B = 'b2'.repeat(32);
const TX_C = 'b3'.repeat(32);

function rootWith(...fingerprints: string[]) {
  const wallets = fingerprints.map(fingerprint => [fingerprint, { fingerprint, type: 'software' }]);
  return { wallets: { entities: Object.fromEntries(wallets) } };
}

function attemptOf(
  txid: string,
  { accountId = 'aabbccdd:0', network = NetworkIds.mainnet }: Partial<SpendAttempt> = {}
): SpendAttempt {
  const outpoints = [`${'a1'.repeat(32)}:0`];
  return { id: `try of ${txid}`, txid, accountId, ...onBuiltIn(network), outpoints };
}

/** One browser session: its storage outlives the workers started on it. */
function browserSession() {
  const items = new Map<string, unknown>();
  const local: { walletId: string | null; root: unknown; afterName(): void } = {
    walletId: 'the wallet',
    root: rootWith('aabbccdd'),
    afterName: () => undefined,
  };
  const fails = { set: false };
  return {
    items,
    local,
    fails,
    startWorker: () =>
      createSentTransactions({
        area: {
          get: key =>
            Promise.resolve(items.has(key) ? { [key]: structuredClone(items.get(key)) } : {}),
          set: entries => {
            if (fails.set) return Promise.reject(new Error('QUOTA_BYTES'));
            Object.entries(entries).forEach(([key, value]) =>
              items.set(key, structuredClone(value))
            );
            return Promise.resolve();
          },
        },
        inTurn: createOneAtATime(),
        readWalletId() {
          const { walletId } = local;
          local.afterName();
          return Promise.resolve(walletId);
        },
        readRoot: () => Promise.resolve(local.root),
        networkOf: id =>
          Promise.resolve(
            Object.values(defaultNetworksKeyedById).find(network => network.id === id)
          ),
      }),
  };
}

beforeEach(() => {
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the transactions this wallet sent', () => {
  it('are there for the next worker, by network and txid', async () => {
    const { startWorker } = browserSession();
    const worker = startWorker();
    await worker.keep(attemptOf(TX_A), '0a');
    await worker.keep(attemptOf(TX_A, { network: NetworkIds.testnet4 }), '0b');
    const next = startWorker();
    expect(await next.bytesOf(NetworkIds.mainnet, TX_A)).toBe('0a');
    expect(await next.bytesOf(NetworkIds.testnet4, TX_A)).toBe('0b');
    expect(await next.bytesOf(NetworkIds.signet, TX_A)).toBeNull();
    expect(await next.bytesOf(NetworkIds.mainnet, TX_B)).toBeNull();
  });

  it('are kept once each, as sent last', async () => {
    const { items, startWorker } = browserSession();
    const worker = startWorker();
    await worker.keep(attemptOf(TX_A), '0a');
    await worker.keep(attemptOf(TX_B), '0b');
    await worker.keep(attemptOf(TX_A), '0c');
    expect(items.get(SENT_TRANSACTIONS_KEY)).toEqual({
      walletId: 'the wallet',
      sent: [
        { network: NetworkIds.mainnet, txid: TX_A, rawTx: '0c' },
        { network: NetworkIds.mainnet, txid: TX_B, rawTx: '0b' },
      ],
    });
  });

  it('give way from the oldest on once they are too much together', async () => {
    const { startWorker } = browserSession();
    const worker = startWorker();
    const half = 'ab'.repeat(MAX_KEPT_HEX / 4);
    await worker.keep(attemptOf(TX_A), half);
    await worker.keep(attemptOf(TX_B), half);
    expect(await worker.bytesOf(NetworkIds.mainnet, TX_A)).toBe(half);
    await worker.keep(attemptOf(TX_C), '0c');
    expect(await worker.bytesOf(NetworkIds.mainnet, TX_A)).toBeNull();
    expect(await worker.bytesOf(NetworkIds.mainnet, TX_B)).toBe(half);
    expect(await worker.bytesOf(NetworkIds.mainnet, TX_C)).toBe('0c');
  });

  it('do not hold up the send when one cannot be kept', async () => {
    const { fails, startWorker } = browserSession();
    const worker = startWorker();
    fails.set = true;
    await expect(worker.keep(attemptOf(TX_A), '0a')).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(await worker.bytesOf(NetworkIds.mainnet, TX_A)).toBeNull();
  });

  it('answer nothing for a network the wallet does not have, nor from records nobody can read', async () => {
    const { items, startWorker } = browserSession();
    const worker = startWorker();
    await expect(worker.bytesOf('no-such-network', TX_A)).rejects.toThrow('not one of the wallet');
    items.set(SENT_TRANSACTIONS_KEY, { walletId: 'the wallet', sent: [{ txid: TX_A }] });
    await expect(worker.bytesOf(NetworkIds.mainnet, TX_A)).rejects.toThrow('cannot be read');
    await worker.keep(attemptOf(TX_B), '0b');
    expect(await worker.bytesOf(NetworkIds.mainnet, TX_B)).toBe('0b');
  });
});

describe('another wallet than the one that sent them', () => {
  it('gets none of them, and its own take their place', async () => {
    const { items, local, startWorker } = browserSession();
    const worker = startWorker();
    await worker.keep(attemptOf(TX_A), '0a');
    expect(await worker.bytesOf(NetworkIds.mainnet, TX_A)).toBe('0a');
    for (const walletId of ['another wallet', null]) {
      local.walletId = walletId;
      expect(await worker.bytesOf(NetworkIds.mainnet, TX_A)).toBeNull();
    }
    Object.assign(local, { walletId: 'another wallet', root: rootWith('11223344') });
    await worker.keep(attemptOf(TX_B, { accountId: '11223344:2' }), '0b');
    expect(items.get(SENT_TRANSACTIONS_KEY)).toEqual({
      walletId: 'another wallet',
      sent: [{ network: NetworkIds.mainnet, txid: TX_B, rawTx: '0b' }],
    });
  });

  it.each([
    ['another one is stored', 'another wallet', rootWith('11223344')],
    ['none is stored', null, rootWith()],
    ['there is no store at all', null, undefined],
  ])('a send that ends only afterwards leaves nothing: %s', async (_label, walletId, root) => {
    const { items, local, startWorker } = browserSession();
    const worker = startWorker();
    Object.assign(local, { walletId, root });
    await worker.keep(attemptOf(TX_A), '0a');
    expect(items.has(SENT_TRANSACTIONS_KEY)).toBe(false);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('is not named as the sender when it is stored while the bytes are kept', async () => {
    const { items, local, startWorker } = browserSession();
    // The wallet changes right after its name was read.
    local.afterName = () => Object.assign(local, { walletId: 'another wallet' });
    await startWorker().keep(attemptOf(TX_A), '0a');
    expect(items.get(SENT_TRANSACTIONS_KEY)).toMatchObject({ walletId: 'the wallet' });
  });
});
