// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { RouterProvider, createMemoryRouter } from 'react-router';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SendRefusedError } from '@shared/cat21/send-refusals';

import { RouterErrorBoundary } from './app-error-boundary';

const KEY = new Uint8Array(32).fill(1);

vi.mock('@app/query/common/compliance-checker/compliance-checker.query', () => ({
  compliantErrorBody: 'Unable to handle request, errorCode: 1398',
}));
const reload = vi.hoisted(() => vi.fn());
vi.mock('@app/common/reload-window', () => ({ reloadWindow: reload }));
const view = vi.hoisted(() => ({ hasFailed: false }));
vi.mock('@app/store/software-keys/software-key.selectors', () => ({
  useActiveSoftwareKey: () => {
    if (view.hasFailed) throw new Error('No store');
    return { type: 'software', encryptedSecretKey: '00' };
  },
  selectWalletSalt: () => '00',
  useHasTwoWallets: () => false,
}));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({
  useActiveWalletSecretKey: () => null,
}));
vi.mock('@shared/crypto/mnemonic-encryption', () => ({ decryptMnemonic: vi.fn() }));
vi.mock('@app/common/after-other-window', () => ({ subscribeToLock: () => () => undefined }));
vi.mock('react-redux', () => ({ useSelector: (select: () => unknown) => select() }));
vi.mock('../toasts/use-toast', () => ({ useToast: () => ({ success: () => undefined }) }));

const copied = vi.hoisted(() => vi.fn());
vi.mock('@app/common/hooks/use-copy-to-clipboard', () => ({
  useClipboard: (value: string) => ({ onCopy: () => copied(value) }),
}));

beforeEach(() => vi.stubGlobal('VERSION', '6.103.0'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Crash(): null {
  throw new TypeError('No coins for legal winner thank year');
}

test('the crash page names this wallet, its issues page and what never to send', async () => {
  // React writes the caught error to the console as well.
  const written = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const router = createMemoryRouter([
    { path: '/', element: <Crash />, errorElement: <RouterErrorBoundary /> },
  ]);
  render(<RouterProvider router={router} />);

  const link = await screen.findByRole('link', { name: 'issues page.' });
  expect(link.getAttribute('href')).toBe('https://github.com/ordpool-space/cat21-wallet/issues');
  expect(link.parentElement?.textContent).toBe(
    'The CAT-21 wallet has crashed. If this problem persists, tell us on our issues page. Never send anyone your Secret Key.'
  );
  expect(document.body.textContent).not.toContain('Leather');

  fireEvent.click(screen.getByRole('button', { name: /Copy error/u }));
  const text = 'TypeError\nWallet 6.103.0\nBrowser unknown';
  expect(copied.mock.calls).toEqual([[text]]);
  // Each line is an element of its own, so the text of the block has no breaks.
  const block = document.querySelector('[style*="white-space: pre"]');
  expect(block?.textContent).toBe(text.replaceAll('\n', ''));
  expect(document.body.textContent).not.toMatch(/legal|No coins/u);
  expect(written).toHaveBeenCalled();
  written.mockRestore();
});

test('the crash page tells of a transaction that may be out, before the reload', async () => {
  const written = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { sendNoted } = await import('@app/common/sends-of-window');
  const tx = new btc.Transaction();
  const { script } = btc.p2wpkh(pubECDSA(KEY));
  tx.addInput({ txid: 'aa'.repeat(32), index: 1, witnessUtxo: { script, amount: 10_000n } });
  tx.addOutput({ script, amount: 9_000n });
  tx.sign(KEY);
  tx.finalize();
  const answer = Promise.withResolvers<string>();
  const sending = sendNoted(
    { rawTx: hex.encode(tx.extract()), replacedTxid: null },
    () => answer.promise
  );
  const router = createMemoryRouter([
    { path: '/', element: <Crash />, errorElement: <RouterErrorBoundary /> },
  ]);
  render(<RouterProvider router={router} />);
  const title = await screen.findByText('The transaction may have been sent');
  expect(screen.getByText(tx.id)).toBeTruthy();
  const reloading = screen.getByRole('button', { name: 'Reload extension' });
  expect(title.compareDocumentPosition(reloading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  // It goes once the transaction surely did not leave.
  answer.reject(new SendRefusedError('locked'));
  await expect(sending).rejects.toMatchObject({ reason: 'locked' });
  await waitFor(() => expect(screen.queryByText(tx.id)).toBeNull());
  expect(reload).not.toHaveBeenCalled();
  written.mockRestore();
});

test.each([
  ['asks for the password', false],
  ['says that it cannot be shown', true],
])('the crash page leads to the Secret Key before the reload, and %s', async (_, hasFailed) => {
  view.hasFailed = hasFailed;
  const written = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const router = createMemoryRouter([
    { path: '/', element: <Crash />, errorElement: <RouterErrorBoundary /> },
  ]);
  render(<RouterProvider router={router} />);
  const before = await screen.findByText(
    'Before you reload, make sure you have your Secret Key written down.'
  );
  const names = screen.getAllByRole('button').map(({ textContent }) => textContent?.trim());
  expect(names).toEqual(['View Secret Key', 'Copy error', 'Reload extension']);
  const button = screen.getByRole('button', { name: 'View Secret Key' });
  expect(before.compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  fireEvent.click(button);
  expect(screen.queryByLabelText('Enter your password') === null).toBe(hasFailed);
  const notShown = "The Secret Key can't be shown here right now.";
  expect(screen.queryByText(notShown) !== null).toBe(hasFailed);
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Reload extension' }));
  expect(reload).toHaveBeenCalledTimes(1);
  reload.mockClear();
  written.mockRestore();
});
