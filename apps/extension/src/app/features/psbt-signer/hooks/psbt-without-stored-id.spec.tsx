// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the signer of a site's PSBT, its gate, the check of the stored wallet, the keys
 * Faked:  chrome.storage, the lock manager, the bitcoin API, the scan of the addresses
 * Proves: a site gets no signature while the storage does not take the id of the wallet
 */
import '@tests/unit/jsdom-bytes';

import { bytesToHex } from '@noble/hashes/utils';
import { renderHook } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, expect, it, vi } from 'vitest';

import { getPsbtTxInputs } from '@leather.io/bitcoin';

import type { SigningRequest } from '../psbt-signing-plan';

vi.mock('@leather.io/services', async importOriginal => ({
  ...(await importOriginal<object>()),
  getAddressScanService: () => ({ highestUsedIndices: () => ({ receive: -1, change: -1 }) }),
}));
vi.mock('@app/common/initial-search-params', () => ({
  initialSearchParams: new URLSearchParams(),
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));

const txid = 'ab'.repeat(32);
const request: SigningRequest = { kind: 'own-inputs' };

afterEach(() => vi.unstubAllGlobals());

it('signs nothing for a site until the storage takes the id of the wallet', async () => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  // The window opens its wallet as it is loaded, so everything of it is loaded after the storage.
  const { fingerprint, ...account } = await import('@tests/unit/psbt-signing-wallet');
  const { psbtOf, segwitKey, segwitPayment, taprootKey, taprootPayment, walletWrapper } = account;
  const { script, address } = segwitPayment();
  const root = { ...storedRoot({ fingerprint }), _persist: { version: 3, rehydrated: true } };
  const browser = browserStorage({ local: { 'persist:root': root } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  const api = {
    [txid]: [{ scriptpubkey_address: address, value: 5_000, scriptpubkey: bytesToHex(script) }],
  };
  const { esploraTxFetch, txidNamed } = await import('@tests/unit/esplora-tx-fetch');
  vi.stubGlobal('fetch', esploraTxFetch({ 'https://api.ordpool.space/api': api }).fetch);
  browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  await openStoredWallet();
  const { usePsbtSigner } = await import('./use-psbt-signer');
  const { shownRequest } = await import('@tests/unit/shown-request');

  const tx = psbtOf([{ txid, index: 0, witnessUtxo: { script, amount: 5_000n } }]);
  const home = [address, taprootPayment().address].flatMap(own => own ?? []);
  const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
  const wallet = { own: new Set(home), keys: Object.values(keys), home };
  const approval = {
    coins: [{ outpoint: `${txidNamed(txid)}:0`, shown: 'found' as const }],
    shown: shownRequest({ tx, keys, wallet, request }).shown,
    isOpen: () => true,
  };
  const { result } = renderHook(() => usePsbtSigner(), { wrapper: walletWrapper() });
  await expect(result.current.signPsbt({ tx, approval, request })).rejects.toThrow(
    'The wallet could not save to its storage, so nothing was signed. Restart the browser and try again.'
  );
  expect(getPsbtTxInputs(tx)[0].partialSig).toBeUndefined();

  browser.local.before.delete('set');
  const signed = await result.current.signPsbt({ tx, approval, request });
  expect(getPsbtTxInputs(signed)[0].partialSig).toHaveLength(1);
});
