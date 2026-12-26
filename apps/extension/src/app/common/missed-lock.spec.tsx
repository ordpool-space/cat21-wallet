// @vitest-environment jsdom
/**
 * @test-kind unit
 * Real:   the reason for the password, the password page around its field, what forgets the keys
 * Faked:  the store, which only notes its actions, the door of the wallet, the password field
 * Proves: a window that missed a lock forgets its keys by itself, says why until the wallet is open, and keeps
 *         a Secret Key that is stored nowhere
 */
import '@tests/unit/jsdom-bytes';

import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { inMemoryKeyActions } from '@app/store/in-memory-key/in-memory-key.actions';

import { Unlock } from '../pages/unlock';
import { forgetKeysAfterMissedLock, subscribeToLock } from './after-other-window';
import { endMissedLock, missedLockReason, noteMissedLock } from './missed-lock';
import { usePhraseOnScreen } from './phrase-on-screen';

const mocks = vi.hoisted(() => ({ dispatch: vi.fn<(action: unknown) => void>(), door: 'locked' }));
vi.mock('@app/store', () => ({ store: { dispatch: mocks.dispatch } }));
vi.mock('@app/routes/hooks/use-wallet-door', () => ({ useWalletDoor: () => mocks.door }));
vi.mock('@app/routes/to-unlock', () => ({ FromUnlock: () => <p>The page before</p> }));
vi.mock('@app/components/request-password', () => ({ RequestPassword: () => <p>Password</p> }));
vi.mock('@app/features/container/headers/unlock.header', () => ({ UnlockHeader: () => null }));
vi.mock('react-router', () => ({ Outlet: () => null }));

const reason = 'The wallet was locked, so nothing was signed.';
beforeAll(forgetKeysAfterMissedLock);
beforeEach(() => {
  mocks.dispatch.mockClear();
  mocks.door = 'locked';
});
afterEach(() => {
  cleanup();
  endMissedLock();
});

it('forgets the keys of this window, which no other window hears of', () => {
  const hidden = vi.fn();
  const stop = subscribeToLock(hidden);
  noteMissedLock(reason);
  stop();
  // `lockWallet` would go to the other windows, and the wallet may be open there.
  expect(mocks.dispatch.mock.calls).toEqual([[inMemoryKeyActions.forgetWalletKeys()]]);
  expect(hidden).toHaveBeenCalledTimes(1);
  expect(missedLockReason()).toBe(reason);
});

it('keeps words that are stored nowhere yet', () => {
  renderHook(() => usePhraseOnScreen('unsaved'));
  noteMissedLock(reason);
  expect(mocks.dispatch).not.toHaveBeenCalled();
  expect(missedLockReason()).toBeNull();
});

it('is told on the password page until the wallet is open', () => {
  noteMissedLock(reason);
  const { rerender } = render(<Unlock />);
  expect(screen.getByRole('alert').textContent).toContain(reason);
  mocks.door = 'open';
  rerender(<Unlock />);
  expect(screen.getByText('The page before')).toBeTruthy();
  expect(missedLockReason()).toBeNull();
});

it('goes when the person closes it, and the password is still asked', () => {
  noteMissedLock(reason);
  render(<Unlock />);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Password')).toBeTruthy();
});
