import { AddressVersion } from '@stacks/transactions';
import axios from 'axios';

import { bitcoinClient, bnsV2Client, stacksClient } from '@leather.io/query';

import type { RootState } from '@app/store';

import { getNativeSegwitMainnetAddressFromMnemonic } from '../accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { getStacksAddressByIndex } from '../accounts/blockchain/stacks/stacks-keychain';
import { stxChainSlice } from '../chains/stx-chain.slice';
import { keyActions } from './software-key.actions';

/**
 * Stacks is switched off in the CAT-21 wallet: when a wallet is restored, how
 * many accounts it gets depends on Bitcoin alone. The restore lookup asks
 * only whether an account's native-segwit address has UTXOs; neither Hiro
 * (STX balance) nor BNS v2 (names) is asked, so no Stacks address leaves the
 * wallet and the result cannot change with what they answer.
 *
 * The Stacks and BNS v2 clients are the real ones, with axios mocked at the
 * IO boundary: Hiro reports a balance for the account at a HIGHER index than
 * the one Bitcoin knows, so a lookup that asked it would restore more
 * accounts. The BTC client's UTXO read is spied. The mnemonic encryption and
 * the session store are mocked; the address derivation and the account
 * recursion are the real ones.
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

const BTC_ACTIVE_INDEX = 7;
const STACKS_ONLY_ACTIVE_INDEX = 12;

// Captured from Hiro (`/extended/v2/addresses/<stx-address>/balances/stx`) and
// BNS v2 (`/names/address/<stx-address>/valid`) for an empty account, CI run
// 44324166558 (extension:cat21-chain-e2e), 2026-11-18.
const HIRO_EMPTY_STX_BALANCE = {
  balance: '0',
  total_miner_rewards_received: '0',
  lock_tx_id: '',
  locked: '0',
  lock_height: 0,
  burnchain_lock_height: 0,
  burnchain_unlock_height: 0,
};
const BNS_V2_NO_NAMES = { total: 0, current_burn_block: 976448, limit: 50, offset: 0, names: [] };

function answerStacksRequests() {
  const stacksOnlyActive = getStacksAddressByIndex(
    MNEMONIC,
    AddressVersion.MainnetSingleSig
  )(STACKS_ONLY_ACTIVE_INDEX);
  vi.mocked(axios.get).mockImplementation((url: string) => {
    if (url.endsWith(`/addresses/${stacksOnlyActive}/balances/stx`))
      return Promise.resolve({ data: { ...HIRO_EMPTY_STX_BALANCE, balance: '1000000' } });
    if (url.includes('/balances/stx')) return Promise.resolve({ data: HIRO_EMPTY_STX_BALANCE });
    if (url.includes('/names/address/')) return Promise.resolve({ data: BNS_V2_NO_NAMES });
    return Promise.reject(new Error(`no answer for ${url}`));
  });
}

function isPlainAction(value: unknown): value is { type: string; payload?: unknown } {
  return (
    typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
  );
}

async function restore() {
  answerStacksRequests();
  const activeAddress =
    getNativeSegwitMainnetAddressFromMnemonic(MNEMONIC)(BTC_ACTIVE_INDEX).address;
  const btcClient = bitcoinClient({
    networkName: 'mainnet',
    basePath: 'https://leather.mempool.space/api',
  });
  const queriedBtc: string[] = [];
  vi.spyOn(btcClient.addressApi, 'getUtxosByAddress').mockImplementation(address => {
    queriedBtc.push(address);
    return Promise.resolve(
      address === activeAddress
        ? [
            {
              txid: 'aa'.repeat(32),
              vout: 0,
              status: {
                confirmed: true,
                block_height: 1,
                block_hash: 'bb'.repeat(32),
                block_time: 1,
              },
              value: 1000,
            },
          ]
        : []
    );
  });
  const thunk = keyActions.setWalletEncryptionPassword({
    password: 'password',
    stxClient: stacksClient('https://api.hiro.so'),
    bnsV2Client: bnsV2Client(),
    btcClient,
  });
  const dispatch = vi.fn<Parameters<typeof thunk>[0]>();
  const getState = vi.fn<() => RootState>();
  await thunk(dispatch, getState, undefined);
  // The lookup runs after the thunk returns (the user is not kept waiting).
  const restoreType = stxChainSlice.actions.restoreAccountIndex.type;
  function dispatchedActions() {
    return dispatch.mock.calls.map(([action]): unknown => action).filter(isPlainAction);
  }
  await vi.waitFor(() =>
    expect(dispatchedActions().map(action => action.type)).toContain(restoreType)
  );
  const restored = dispatchedActions().find(action => action.type === restoreType);
  const requestedUrls = vi.mocked(axios.get).mock.calls.map(([url]) => url);
  return { restored, requestedUrls, queriedBtc };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('restore account lookup with Stacks switched off', () => {
  it('restores up to the highest account whose BTC address has UTXOs, not a Stacks one', async () => {
    const { restored } = await restore();
    expect(restored?.payload).toEqual({
      fingerprint: expect.any(String),
      accountIndex: BTC_ACTIVE_INDEX,
    });
  });

  it('sends no request to Hiro or BNS v2; every probe is a BTC UTXO read', async () => {
    const { requestedUrls, queriedBtc } = await restore();
    expect(requestedUrls).toEqual([]);
    // The recursion's first probe (index 2) and the account that has UTXOs.
    expect(queriedBtc).toContain(getNativeSegwitMainnetAddressFromMnemonic(MNEMONIC)(2).address);
    expect(queriedBtc).toContain(
      getNativeSegwitMainnetAddressFromMnemonic(MNEMONIC)(BTC_ACTIVE_INDEX).address
    );
  });
});
