// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the page of an old window, the window's record of its sends and signatures, the way it
 *         sends, the connection, the service worker's check of the order and its notes of coins
 * Faked:  chrome.storage, the lock manager, the keys, the account and the network of the window,
 *         the request to the bitcoin API, the reload and the closing
 * Proves: a window whose wallet is not the stored one tells what became of its transactions
 */
import '@tests/unit/jsdom-bytes';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { sendingWorker } from '@tests/unit/sending-worker';
import { storedRoot } from '@tests/unit/stored-root';
import { givePagesTime } from '@tests/unit/whole-page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SendOrder } from '@shared/cat21/send-order';
import { SendRefusedError } from '@shared/cat21/send-refusals';
import { walletIdOf } from '@shared/storage/wallet-of-window';

// Every window loads its modules anew.
givePagesTime();

const ROOT = 'persist:root';
const KEY = new Uint8Array(32).fill(1);
const PAYMENT = btc.p2wpkh(pubECDSA(KEY));

const params = vi.hoisted(() => ({ current: new URLSearchParams() }));
vi.mock('@app/common/initial-search-params', () => ({
  initialSearchParams: { has: (name: string) => params.current.has(name) },
}));
vi.mock('@app/common/reload-window', () => ({ reloadWindow: vi.fn() }));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({
  useActiveWalletSecretKey: () => null,
}));
vi.mock('@app/store/software-keys/software-key.selectors', () => ({
  useActiveSoftwareKey: () => ({ type: 'software' }),
}));
vi.mock('@app/store/ledger/ledger.selectors', () => ({ useHasLedgerKeys: () => false }));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'aabbccdd', accountIndex: 1 }),
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useAppRequestedNetworkId: () => undefined,
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetworkId: () => 'mainnet',
}));
vi.mock('@app/store/ui/ui.hooks', () => ({
  useHasSwitchedAccounts: () => ({ hasSwitched: false }),
}));
const copied = vi.hoisted(() => vi.fn<(value: string) => void>());
vi.mock('@app/common/hooks/use-copy-to-clipboard', () => ({
  useClipboard: (value: string) => ({ onCopy: () => copied(value) }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({ success: vi.fn() }) }));
vi.mock('@app/common/after-other-window', () => ({
  forgetKeys: vi.fn(),
  subscribeToLock: () => () => undefined,
}));
vi.mock('./secret-key-of-window', () => ({ SecretKeyOfWindow: () => null }));

const title = 'The transaction may have been sent';
const body =
  'Check your activity before you try again. If you send again now, you could pay twice.';

let browser: ReturnType<typeof browserStorage>;
let posted: number;
let answer: PromiseWithResolvers<Response>;

/** The order is refused once its wallet is not the stored one, as the service worker does. */
async function assertOwnWallet({ walletId }: SendOrder) {
  const { [ROOT]: stored } = await browser.chromeStorage.local.get(ROOT);
  if (walletIdOf(stored) !== walletId) throw new SendRefusedError('wallet-changed');
}

beforeEach(() => {
  vi.resetModules();
  params.current = new URLSearchParams();
  posted = 0;
  copied.mockClear();
  answer = Promise.withResolvers();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  browser = browserStorage({ local: { [ROOT]: storedRoot() } });
  const worker = sendingWorker(() => {
    posted++;
    return answer.promise.then(response => response.clone());
  }, assertOwnWallet);
  vi.stubGlobal('chrome', {
    ...chrome,
    storage: browser.chromeStorage,
    runtime: { ...chrome.runtime, connect: worker.connect },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function transaction(fee: bigint) {
  const tx = new btc.Transaction();
  const witnessUtxo = { script: PAYMENT.script, amount: 10_000n };
  tx.addInput({ txid: 'aa'.repeat(32), index: 1, witnessUtxo });
  tx.addOutput({ script: PAYMENT.script, amount: 10_000n - fee });
  return tx;
}

async function openWindow() {
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  const { noteSigning } = await import('@app/store/unlock-id');
  const { useSignedFor } = await import('@app/common/made-for');
  const { useSendTransaction } = await import(
    '@app/query/bitcoin/transaction/use-send-transaction'
  );
  const { OldWindow } = await import('./old-window');
  await openStoredWallet();
  render(
    <OldWindow>
      <p>The page</p>
    </OldWindow>
  );
  const send = renderHook(() => useSendTransaction()).result.current;
  const signedFor = renderHook(() => useSignedFor()).result.current;
  return {
    sign(fee = 1_000n) {
      const tx = transaction(fee);
      noteSigning(tx.toPSBT(), signedFor);
      tx.sign(KEY);
      tx.finalize();
      return { rawTx: hex.encode(tx.extract()), txid: tx.id };
    },
    /** What comes of it: the txid, or the name of the error. */
    send: (rawTx: string, replacedTxid?: string) =>
      send(rawTx, { replacedTxid }).catch((error: unknown) =>
        error instanceof Error ? error.name : 'no error'
      ),
  };
}

function storeAnother() {
  return act(() => browser.local.put({ [ROOT]: storedRoot({ wallet: 'two' }) }));
}
function sentences() {
  return [...screen.getByRole('alert').querySelectorAll('p')].map(({ textContent }) => textContent);
}
function answerWith([text, status]: readonly [string, number]) {
  return act(async () => {
    answer.resolve(new Response(text, { status }));
    await answer.promise;
  });
}
const own = expect.stringContaining('Another window changed the wallet in this browser.');

describe('an old window', () => {
  it('says nothing of a transaction that was refused before it left', async () => {
    const window = await openWindow();
    const { rawTx } = window.sign();
    await storeAnother();
    await act(async () => {
      await window.send(rawTx);
    });
    expect(posted).toBe(0);
    expect(sentences()).toEqual([own]);
  });

  it.each([
    ['it was sent', (txid: string) => [txid, 200] as const, (txid: string) => ['Sent', txid, own]],
    [
      'the network surely did not take it',
      () => ['sendrawtransaction RPC error: min relay fee not met', 400] as const,
      () => [own],
    ],
    [
      'nobody knows whether it was sent',
      () => ['oops', 502] as const,
      (txid: string) => [title, body, txid, own],
    ],
  ])('tells first that it may be out, and then that %s', async (_, reply, told) => {
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    const sending = window.send(rawTx);
    await vi.waitFor(() => expect(posted).toBe(1));
    await storeAnother();
    expect(sentences()).toEqual([title, body, txid, own]);
    await answerWith(reply(txid));
    await act(async () => {
      await sending;
    });
    expect(sentences()).toEqual(told(txid));
  });

  it('tells it when the answer came before the wallet changed', async () => {
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    await answerWith(['oops', 502]);
    expect(await window.send(rawTx)).toBe('BroadcastOutcomeUnknownError');
    expect(screen.queryByRole('alert')).toBeNull();
    await storeAnother();
    expect(sentences()).toEqual([title, body, txid, own]);
  });

  it('has the note before the service worker is asked, and keeps it over a later refusal', async () => {
    const { sendNoted, sendsOfWindow } = await import('@app/common/sends-of-window');
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    const unclear = [{ txid, replacedTxid: null, outcome: 'unclear' }];
    const order = { rawTx, replacedTxid: null };
    const whileSending = vi.fn<() => void>();
    await expect(
      sendNoted(order, () => {
        whileSending();
        expect(sendsOfWindow()).toEqual(unclear);
        return Promise.reject(new Error('not foreseen'));
      })
    ).rejects.toThrow('not foreseen');
    expect(whileSending).toHaveBeenCalledTimes(1);
    expect(sendsOfWindow()).toEqual(unclear);
    await expect(
      sendNoted(order, () => Promise.reject(new SendRefusedError('locked')))
    ).rejects.toMatchObject({ reason: 'locked' });
    expect(sendsOfWindow()).toEqual(unclear);
  });

  it.each([
    ['is refused first', ['first', 'second']],
    ['is refused last', ['second', 'first']],
  ])('keeps the note of a send whose twin %s', async (_label, ends) => {
    const { sendNoted, sendsOfWindow } = await import('@app/common/sends-of-window');
    // The one this window compares with.
    const { SendRefusedError } = await import('@shared/cat21/send-refusals');
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    const answers = {
      first: Promise.withResolvers<string>(),
      second: Promise.withResolvers<string>(),
    };
    const causes = { first: new SendRefusedError('locked'), second: new Error('not foreseen') };
    const sending = (['first', 'second'] as const).map(name =>
      sendNoted({ rawTx, replacedTxid: null }, () => answers[name].promise).catch(
        (error: unknown) => error
      )
    );
    for (const name of ends) {
      if (name === 'first') answers.first.reject(causes.first);
      else answers.second.reject(causes.second);
      await sending[name === 'first' ? 0 : 1];
      expect(sendsOfWindow()).toEqual([{ txid, replacedTxid: null, outcome: 'unclear' }]);
    }
    expect(await Promise.all(sending)).toEqual([causes.first, causes.second]);
  });

  it('forgets a transaction once each try of it was refused', async () => {
    const { sendNoted, sendsOfWindow } = await import('@app/common/sends-of-window');
    // The one this window compares with.
    const { SendRefusedError } = await import('@shared/cat21/send-refusals');
    const window = await openWindow();
    const { rawTx } = window.sign();
    const refused = Promise.withResolvers<string>();
    const sending = [1, 2].map(() =>
      sendNoted({ rawTx, replacedTxid: null }, () => refused.promise).catch(
        (error: unknown) => error
      )
    );
    expect(sendsOfWindow()).toHaveLength(1);
    refused.reject(new SendRefusedError('locked'));
    await Promise.all(sending);
    expect(sendsOfWindow()).toEqual([]);
  });

  it('tells of the one that took the place of the others', async () => {
    const { sendNoted, sendsOfWindow } = await import('@app/common/sends-of-window');
    const window = await openWindow();
    const [first, second, third] = [1_000n, 2_000n, 3_000n].map(fee => window.sign(fee));
    await sendNoted({ rawTx: first.rawTx, replacedTxid: null }, () => Promise.resolve(first.txid));
    await expect(
      sendNoted({ rawTx: second.rawTx, replacedTxid: first.txid }, () =>
        Promise.reject(new Error('not foreseen'))
      )
    ).rejects.toThrow('not foreseen');
    expect(sendsOfWindow().map(({ txid }) => txid)).toEqual([first.txid, second.txid]);
    await sendNoted({ rawTx: third.rawTx, replacedTxid: first.txid }, () =>
      Promise.resolve(third.txid)
    );
    expect(sendsOfWindow()).toEqual([
      { txid: third.txid, replacedTxid: first.txid, outcome: 'sent' },
    ]);
  });
});

it('the window of a request tells it first, and asks nobody to start again', async () => {
  params.current.set('requestKey', '7');
  const window = await openWindow();
  const { rawTx, txid } = window.sign();
  const sending = window.send(rawTx);
  await vi.waitFor(() => expect(posted).toBe(1));
  await storeAnother();
  const changed = 'Your wallet was changed in another window.';
  const notice = within(screen.getByRole('alert'));
  function buttons() {
    return notice.getAllByRole('button').map(({ textContent }) => textContent);
  }
  expect(sentences()).toEqual([title, body, txid, changed]);
  fireEvent.click(notice.getByRole('button', { name: 'Copy ID' }));
  expect(copied.mock.calls).toEqual([[txid]]);
  expect(buttons()).toEqual(['Copy ID', 'View Secret Key', 'Close']);
  await answerWith([txid, 200]);
  await act(async () => {
    await sending;
  });
  expect(sentences()).toEqual(['Sent', txid, changed]);
  expect(buttons()).toEqual(['Copy ID', 'View Secret Key', 'Close']);
  expect(screen.queryByText(/start again/u)).toBeNull();
});
