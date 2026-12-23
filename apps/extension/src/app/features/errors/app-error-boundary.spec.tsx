// @vitest-environment jsdom
import { RouterProvider, createMemoryRouter } from 'react-router';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { RouterErrorBoundary } from './app-error-boundary';

vi.mock('@app/query/common/compliance-checker/compliance-checker.query', () => ({
  compliantErrorBody: 'Unable to handle request, errorCode: 1398',
}));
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
