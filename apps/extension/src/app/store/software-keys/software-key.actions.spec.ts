import { browserStorage } from '@tests/unit/browser-storage';
import axios from 'axios';
import { onTestFinished } from 'vitest';

import { bitcoinClient, bnsV2Client, stacksClient } from '@leather.io/query';

import { clearChromeStorage } from '@shared/storage/goes-with-wallet';
import { openStoredWallet, removeOwnWallet } from '@shared/storage/wallet-of-window';

import { queryClient } from '@app/common/persistence';
import { type RootState, store } from '@app/store';
import { initalizeWalletSession } from '@app/store/session-restore';

import { getNativeSegwitMainnetAddressFromMnemonic } from '../accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { getTaprootMainnetAddressFromMnemonic } from '../accounts/blockchain/bitcoin/taproot-account.hooks';
import { stxChainSlice } from '../chains/stx-chain.slice';
import { keyActions } from './software-key.actions';

/**
 * The restore lookup decides how many accounts a restored wallet gets. An
 * account counts as used when its native-segwit OR its Taproot address has
 * ever had a transaction (esplora `/address/<a>`: `chain_stats.tx_count` +
 * `mempool_stats.tx_count`), BIP44's gap rule: an account that only ever held
 * cats or inscriptions on Taproot is found, and so is one whose coins moved
 * on. Stacks is switched off, so neither Hiro nor BNS v2 is asked and their
 * answers cannot change the count.
 *
 * The Stacks and BNS v2 clients are the real ones with axios mocked at the IO
 * boundary; the Bitcoin client is real with its transaction-count read spied.
 * The mnemonic encryption and the session store are mocked; the address
 * derivation and the account recursion are the real ones.
 */

// Automocked from the real module, so `@leather.io/query`'s import-time axios
// interceptor registration still finds `interceptors`.
vi.mock('axios');
vi.mock('@shared/crypto/mnemonic-encryption', () => ({
  encryptMnemonic: vi.fn(() =>
    Promise.resolve({ encryptedSecretKey: 'encrypted', encryptionKey: 'key', salt: 'salt' })
  ),
  decryptMnemonic: vi.fn(),
}));
vi.mock('@app/store/session-restore', () => ({
  initalizeWalletSession: vi.fn(() => Promise.resolve()),
}));
vi.mock('../in-memory-key/in-memory-key.selectors', async importOriginal => ({
  ...(await importOriginal<typeof import('../in-memory-key/in-memory-key.selectors')>()),
  selectActiveWalletKey: () => MNEMONIC,
}));

// BIP-39 reference mnemonic (the all-"abandon" test vector).
const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const BITCOIN_API = 'https://api.ordpool.space/api';

function nativeSegwitAddress(index: number) {
  return getNativeSegwitMainnetAddressFromMnemonic(MNEMONIC)(index).address ?? '';
}
function taprootAddress(index: number) {
  return getTaprootMainnetAddressFromMnemonic(MNEMONIC)(index).address ?? '';
}

function isPlainAction(value: unknown): value is { type: string; payload?: unknown } {
  return (
    typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
  );
}

/** The step after the write that fails. */
const failing = vi.hoisted(() => ({ at: '' }));
vi.mock('../accounts/blockchain/bitcoin/taproot-account.hooks', async importOriginal => {
  const original =
    await importOriginal<typeof import('../accounts/blockchain/bitcoin/taproot-account.hooks')>();
  return {
    ...original,
    getTaprootMainnetAddressFromMnemonic(secretKey: string) {
      if (failing.at === 'addresses') throw new Error('no address');
      return original.getTaprootMainnetAddressFromMnemonic(secretKey);
    },
  };
});

async function restore(addressesWithHistory: string[]) {
  const btcClient = bitcoinClient({ networkName: 'mainnet', basePath: BITCOIN_API });
  // The IO port the lookup reads (its esplora request is pinned in
  // packages/query's bitcoin-client.spec.ts); spied so the bitcoin rate
  // limiter (30 requests per 5 s) does not pace a restore's probes.
  const probedAddresses: string[] = [];
  vi.spyOn(btcClient.addressApi, 'getAddressTransactionCount').mockImplementation(address => {
    probedAddresses.push(address);
    return Promise.resolve(addressesWithHistory.includes(address) ? 2 : 0);
  });
  const thunk = keyActions.setWalletEncryptionPassword({
    password: 'password',
    stxClient: stacksClient('https://api.hiro.so'),
    bnsV2Client: bnsV2Client(),
    btcClient,
    shown: { secretKey: MNEMONIC, isShown: () => true },
    restored: null,
  });
  const dispatch = vi.fn<Parameters<typeof thunk>[0]>();
  const getState = vi.fn<() => RootState>(() => store.getState());
  await thunk(dispatch, getState, undefined);
  // The lookup runs after the thunk returns (the user is not kept waiting).
  const restoreType = stxChainSlice.actions.restoreAccountIndex.type;
  function dispatchedActions() {
    return dispatch.mock.calls.map(([action]): unknown => action).filter(isPlainAction);
  }
  await vi.waitFor(
    () => expect(dispatchedActions().map(action => action.type)).toContain(restoreType),
    { timeout: 25_000 }
  );
  const restored = dispatchedActions().find(action => action.type === restoreType);
  // Hiro and BNS v2 go through axios; it has no answer configured, so any
  // request to them would also fail the lookup.
  const requestedUrls = vi.mocked(axios.get).mock.calls.map(([url]) => url);
  return { restored, requestedUrls, probedAddresses };
}

// The wallet is stored before it is shown, so the browser has to keep it.
let browser: ReturnType<typeof browserStorage>;
beforeEach(async () => {
  browser = browserStorage();
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  await openStoredWallet();
});
afterEach(async () => {
  failing.at = '';
  vi.clearAllMocks();
  await removeOwnWallet(clearChromeStorage);
  vi.unstubAllGlobals();
});

// Real key derivation: the native-segwit address of every probed account is a
// PBKDF2 stretch of the mnemonic (upstream's helper), slow under coverage.
describe('restore account lookup', { timeout: 30_000 }, () => {
  it('derives the BIP84 and BIP86 reference addresses for account 0', () => {
    // BIP84 and BIP86 test vectors for this mnemonic, m/84'/0'/0'/0/0 and m/86'/0'/0'/0/0.
    expect(nativeSegwitAddress(0)).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
    expect(taprootAddress(0)).toBe(
      'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr'
    );
  });

  it('restores account 3 when only its Taproot address has history', async () => {
    const { restored } = await restore([taprootAddress(3)]);
    expect(restored?.payload).toEqual({ fingerprint: expect.any(String), accountIndex: 3 });
  });

  it('restores an account whose native-segwit address has history', async () => {
    // A count of transactions, spent or not: bitcoin-client.spec.ts pins it on
    // an address with 180 transactions and no coin left.
    const { restored } = await restore([nativeSegwitAddress(5)]);
    expect(restored?.payload).toEqual({ fingerprint: expect.any(String), accountIndex: 5 });
  });

  it('probes both addresses of every checked account and asks neither Hiro nor BNS v2', async () => {
    const { requestedUrls, probedAddresses } = await restore([taprootAddress(3)]);
    expect(requestedUrls).toEqual([]);
    expect(probedAddresses).toContain(nativeSegwitAddress(3));
    expect(probedAddresses).toContain(taprootAddress(3));
    const nativeSegwitProbes = probedAddresses.filter(a => a.startsWith('bc1q')).length;
    const taprootProbes = probedAddresses.filter(a => a.startsWith('bc1p')).length;
    expect(taprootProbes).toBe(nativeSegwitProbes);
  });
});

describe('a wallet that was stored', () => {
  const locks = 'inMemoryKey/lockWallet';
  it.each([
    ['the state', 'state'],
    ['the queries', 'queries'],
    ['the session', 'session'],
    ['the lock after the session', 'lock'],
    ['the addresses of the account lookup', 'addresses'],
  ])('is told as stored when the step after it fails: %s', async (_, step) => {
    failing.at = step;
    const clear = vi.spyOn(queryClient, 'clear').mockImplementation(() => {
      if (step === 'queries') throw new Error('no queries');
    });
    onTestFinished(() => clear.mockRestore());
    if (step === 'session' || step === 'lock') {
      vi.mocked(initalizeWalletSession).mockRejectedValueOnce(new Error('no session'));
    }
    const btcClient = bitcoinClient({ networkName: 'mainnet', basePath: BITCOIN_API });
    vi.spyOn(btcClient.addressApi, 'getAddressTransactionCount').mockResolvedValue(0);
    const thunk = keyActions.setWalletEncryptionPassword({
      password: 'password',
      stxClient: stacksClient('https://api.hiro.so'),
      bnsV2Client: bnsV2Client(),
      btcClient,
      shown: { secretKey: MNEMONIC, isShown: () => true },
      restored: null,
    });
    const dispatched: string[] = [];
    const dispatch = vi.fn<Parameters<typeof thunk>[0]>().mockImplementation((action: unknown) => {
      if (!isPlainAction(action)) return;
      dispatched.push(action.type);
      if (step === 'state' || (step === 'lock' && action.type === locks))
        throw new Error('no state');
    });
    await expect(thunk(dispatch, () => store.getState(), undefined)).resolves.toBeUndefined();
    expect(JSON.stringify(browser.local.all()['persist:root'])).toContain('encrypted');
    expect(clear).toHaveBeenCalledTimes(1);
    // Each step of the state runs, also after one that fails.
    expect(dispatched).toContain('softwareKeys/createSoftwareWalletComplete');
    expect(dispatched.includes(locks)).toBe(step === 'session' || step === 'lock');
    expect(initalizeWalletSession).toHaveBeenCalledTimes(1);
  });
});
