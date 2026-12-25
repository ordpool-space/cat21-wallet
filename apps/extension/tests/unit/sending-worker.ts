import { vi } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

import type { SendOrder } from '@shared/cat21/send-order';

import { createOneAtATime } from '@background/cat21/one-at-a-time';
import type { CoinSpend, CoinSpender, Whereabouts } from '@background/cat21/outspend-read';
import { createOwnSends } from '@background/cat21/own-sends';
import { answerSendPort } from '@background/cat21/send-port';
import { createNoteTransaction, createSendTransaction } from '@background/cat21/send-transaction';
import { createSpentCoins } from '@background/cat21/spent-coins';

type Listener<T> = (value: T) => void;

/** One end of a connection: what is posted on the other end reaches its listeners. */
function end(sender?: unknown) {
  const messages: Listener<unknown>[] = [];
  const disconnects: Listener<void>[] = [];
  return {
    sender,
    hear: (message: unknown) => messages.forEach(listener => listener(structuredClone(message))),
    hearEnd: () => disconnects.forEach(listener => listener()),
    onMessage: { addListener: (listener: Listener<unknown>) => messages.push(listener) },
    onDisconnect: { addListener: (listener: Listener<void>) => disconnects.push(listener) },
  };
}

/**
 * The service worker's sending behind a connection, for specs that run a window's side
 * together with it: real port, notes and answers, with `post` in place of the bitcoin API.
 */
export function sendingWorker(
  post: (rawTx: string, bitcoinUrl: string) => Promise<Response>,
  condition: (order: SendOrder) => Promise<void> = () => Promise.resolve(),
  readSpend: () => Promise<CoinSpend> = () =>
    Promise.reject(new Error('the network is not asked here')),
  /** Who spends the coins of a request: nobody, unless a spec says so. */
  readSpenders: (
    bitcoinUrl: string,
    outpoints: readonly string[]
  ) => Promise<Map<string, CoinSpender | null>> = (_, outpoints) =>
    Promise.resolve(new Map(outpoints.map(outpoint => [outpoint, null]))),
  readWhereabouts: () => Promise<Whereabouts> = () =>
    Promise.reject(new Error('the network is not asked here'))
) {
  function networkOf(id: string) {
    return Promise.resolve(
      Object.values(defaultNetworksKeyedById).find(network => network.id === id)
    );
  }
  let isStorageFull = false;
  const session = new Map<string, unknown>();
  const area = {
    get: (key: string) => Promise.resolve(session.has(key) ? { [key]: session.get(key) } : {}),
    set(entries: Record<string, unknown>) {
      if (isStorageFull) return Promise.reject(new Error('Session storage quota exceeded'));
      for (const [key, value] of Object.entries(entries)) {
        session.set(key, structuredClone(value));
      }
      return Promise.resolve();
    },
  };
  const inTurn = createOneAtATime();
  const coins = createSpentCoins({
    area,
    inTurn,
    now: () => Date.now(),
    readSpend,
    readSpenders,
    networkOf,
  });
  const ownSends = createOwnSends({
    area,
    inTurn,
    now: () => Date.now(),
    coins,
    readWhereabouts,
    readPaidScripts: () => Promise.reject(new Error('the network is not asked here')),
    readUnlockId: () => Promise.resolve(null),
  });
  const conditions = [vi.fn(condition)];
  const deps = {
    coins,
    networkOf,
    conditions,
  };
  const sendTransaction = createSendTransaction({
    ...deps,
    ownSends,
    post: (bitcoinUrl, rawTx) => post(rawTx, bitcoinUrl),
    // No spec asks for the bytes of what was sent.
    keepSent: () => Promise.resolve(),
  });
  const noteTransaction = createNoteTransaction(deps);
  return {
    session,
    /** The storage takes nothing from here on. */
    fillStorage() {
      isStorageFull = true;
    },
    /** The orders that got as far as the check of the wallet, which asks twice for each. */
    orders: () => [...new Set(conditions[0].mock.calls.map(([order]) => order))],
    /** `chrome.runtime.connect` of a window. */
    connect(info: { name: string }) {
      const window = end();
      const worker = end({ page: info.name });
      answerSendPort(
        {
          sender: worker.sender,
          onMessage: worker.onMessage,
          postMessage: window.hear,
          disconnect: window.hearEnd,
        },
        {
          isOwnPage: () => true,
          sendTransaction,
          noteTransaction,
          coins,
          sent: { bytesOf: () => Promise.resolve(null) },
          ownSends,
          networkOf: deps.networkOf,
        }
      );
      return {
        onMessage: window.onMessage,
        onDisconnect: window.onDisconnect,
        postMessage: worker.hear,
        disconnect: worker.hearEnd,
      };
    },
  };
}
