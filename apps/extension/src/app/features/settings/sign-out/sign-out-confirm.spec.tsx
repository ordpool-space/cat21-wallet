// @vitest-environment jsdom
import { Link, MemoryRouter, Route, Routes } from 'react-router';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';
import { StoredWalletError } from '@shared/storage/wallet-of-window';

import { removalFailedText } from '@app/common/wallet-change-texts';

import { SignOut } from './sign-out-confirm';

const signOut = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock('@app/common/hooks/use-key-actions', () => ({ useKeyActions: () => ({ signOut }) }));
vi.mock('./sign-out', () => ({
  SignOutSheet: ({
    onUserDeleteWallet,
    isBusy,
    failure,
  }: {
    onUserDeleteWallet(): void;
    isBusy: boolean;
    failure: string | null;
  }) => (
    <>
      <button onClick={onUserDeleteWallet} disabled={isBusy}>
        Sign out
      </button>
      <Link to={RouteUrls.Onboarding}>Elsewhere</Link>
      <p role="alert">{failure}</p>
    </>
  ),
}));

afterEach(cleanup);

test('a person who went on while the removal still waits for a page stays there', async () => {
  const removal = new EventTarget();
  signOut.mockReturnValue(
    new Promise(resolve => removal.addEventListener('end', () => resolve(undefined)))
  );
  render(
    <MemoryRouter initialEntries={[RouteUrls.Home]}>
      <Routes>
        <Route path={RouteUrls.Home} element={<SignOut onClose={() => undefined} />} />
        <Route
          path={RouteUrls.Onboarding}
          element={<Link to={RouteUrls.SignIn}>Use existing key</Link>}
        />
        <Route path={RouteUrls.SignIn} element={<input aria-label="Secret Key" />} />
      </Routes>
    </MemoryRouter>
  );

  fireEvent.click(screen.getByText('Sign out'));
  expect(signOut).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Elsewhere'));
  fireEvent.click(screen.getByText('Use existing key'));
  fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: 'typed' } });

  await act(async () => {
    removal.dispatchEvent(new Event('end'));
    await signOut();
  });
  expect(screen.getByLabelText<HTMLInputElement>('Secret Key').value).toBe('typed');
});

function showSheet() {
  render(
    <MemoryRouter initialEntries={[RouteUrls.Home]}>
      <Routes>
        <Route path={RouteUrls.Home} element={<SignOut onClose={() => undefined} />} />
        <Route path={RouteUrls.Onboarding} element={<p>No wallet</p>} />
      </Routes>
    </MemoryRouter>
  );
}

test('the sheet stays until the wallet is removed', async () => {
  const removal = Promise.withResolvers<void>();
  signOut.mockReturnValue(removal.promise);
  showSheet();
  fireEvent.click(screen.getByText('Sign out'));
  expect(screen.getByText<HTMLButtonElement>('Sign out').disabled).toBe(true);
  expect(screen.queryByText('No wallet')).toBeNull();
  await act(async () => {
    removal.resolve();
    await removal.promise;
  });
  expect(screen.getByText('No wallet')).toBeTruthy();
});

test.each([
  [new StoredWalletError('changed')],
  [new StoredWalletError('unknown')],
  [new Error('Extension context invalidated.')],
])('a removal that failed is told, and the button works again: %s', async error => {
  signOut.mockRejectedValue(error);
  showSheet();
  await act(async () => {
    fireEvent.click(screen.getByText('Sign out'));
    await signOut().catch(() => undefined);
  });
  expect(screen.getByRole('alert').textContent).toBe(removalFailedText(error));
  expect(screen.getByText<HTMLButtonElement>('Sign out').disabled).toBe(false);
});
