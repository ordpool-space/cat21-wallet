import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearChromeStorage } from './goes-with-wallet';
import { SPEND_LEDGER_KEY } from './spend-ledger-key';
import { walletIdOf } from './wallet-of-window';

const root = {
  softwareKeys: { ids: ['a'], entities: { a: { encryptedSecretKey: 'one' } }, salt: 'salt' },
};

function stubLocalStorage(initial: Record<string, unknown>) {
  const store = new Map(Object.entries(initial));
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn((key: string | string[] | null) => {
          if (key === null) return Promise.resolve(Object.fromEntries(store));
          return Promise.resolve(
            Object.fromEntries(
              [key]
                .flat()
                .filter(name => store.has(name))
                .map(name => [name, store.get(name)])
            )
          );
        }),
        remove: vi.fn((keys: string[]) => {
          for (const k of keys) store.delete(k);
          return Promise.resolve();
        }),
        set: vi.fn(() => Promise.reject(new Error('sign-out never writes'))),
        clear: vi.fn(() => Promise.reject(new Error('sign-out never clears the ledger'))),
      },
      session: { remove: () => Promise.resolve() },
    },
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('clearChromeStorage (sign-out)', () => {
  it("clears the wallet's storage but keeps the agent's spend ledger", async () => {
    const ledger = {
      carriedOver: true,
      accounts: { 'e87a850b:0': { dayKey: '2026-12-12', sats: 900 } },
    };
    const store = stubLocalStorage({ 'persist:root': root, [SPEND_LEDGER_KEY]: ledger });
    await clearChromeStorage(walletIdOf(root));
    expect([...store.keys()]).toEqual([SPEND_LEDGER_KEY]);
    expect(store.get(SPEND_LEDGER_KEY)).toEqual(ledger);
  });

  it('leaves nothing when there is no ledger', async () => {
    const store = stubLocalStorage({ 'persist:root': root });
    await clearChromeStorage(walletIdOf(root));
    expect(store.size).toBe(0);
  });
});
