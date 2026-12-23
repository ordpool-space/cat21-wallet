// @vitest-environment jsdom
import { Link, MemoryRouter, Route, Routes } from 'react-router';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

import { SignOut } from './sign-out-confirm';

const signOut = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock('@app/common/hooks/use-key-actions', () => ({ useKeyActions: () => ({ signOut }) }));
vi.mock('./sign-out', () => ({
  SignOutSheet: ({ onUserDeleteWallet }: { onUserDeleteWallet(): void }) => (
    <button onClick={onUserDeleteWallet}>Sign out</button>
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
  fireEvent.click(screen.getByText('Use existing key'));
  fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: 'typed' } });

  await act(async () => {
    removal.dispatchEvent(new Event('end'));
    await signOut();
  });
  expect(screen.getByLabelText<HTMLInputElement>('Secret Key').value).toBe('typed');
});
