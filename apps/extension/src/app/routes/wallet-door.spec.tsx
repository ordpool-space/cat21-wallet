// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   both gates, the password page, the way there and back, the router
 * Faked:  the three facts of the store the gates ask for; the fields of the password page
 * Proves: whatever the store says, a window comes to rest on one page after at most one step
 */
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

import { configureStore } from '@reduxjs/toolkit';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Unlock } from '@app/pages/unlock';

import { AccountGate } from './account-gate';
import { OnboardingGate } from './onboarding-gate';

const facts = vi.hoisted(() => ({ isStored: false, isKeyThere: false, isLedger: false }));
vi.mock('@app/store/software-keys/software-key.selectors', async original => ({
  ...(await original<object>()),
  useActiveSoftwareKey: () => (facts.isStored ? { type: 'software' } : undefined),
}));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', async original => ({
  ...(await original<object>()),
  useHasActiveInMemoryWalletSecretKey: () => facts.isKeyThere,
}));
vi.mock('@app/store/ledger/ledger.selectors', async original => ({
  ...(await original<object>()),
  useHasLedgerKeys: () => facts.isLedger,
}));
vi.mock('@app/components/request-password', () => ({ RequestPassword: () => 'the password' }));
vi.mock('@app/features/container/headers/unlock.header', () => ({ UnlockHeader: () => null }));

const isEither = [false, true];
const states = isEither.flatMap(isStored =>
  isEither.flatMap(isKeyThere =>
    isEither.map(isLedger => ({ facts: { isStored, isKeyThere, isLedger } }))
  )
);
function pageOf({ isStored, isKeyThere, isLedger }: typeof facts) {
  if (isLedger) return 'the wallet';
  if (!isStored) return 'the start';
  return isKeyThere ? 'the wallet' : 'the password';
}

afterEach(cleanup);

describe.each(states)('a window with $facts', ({ facts: given }) => {
  it.each(['/', '/unlock', '/get-started'])('that opens at %s rests on one page', async start => {
    Object.assign(facts, given);
    const visited = new Set<string>();
    function Address() {
      visited.add(useLocation().key);
      return null;
    }
    render(
      <Provider store={configureStore({ reducer: () => ({}) })}>
        <MemoryRouter initialEntries={[start]}>
          <Address />
          <Routes>
            <Route path="/" element={<AccountGate>the wallet</AccountGate>} />
            <Route path="/unlock" element={<Unlock />} />
            <Route path="/get-started" element={<OnboardingGate>the start</OnboardingGate>} />
          </Routes>
        </MemoryRouter>
      </Provider>
    );
    // Without a wallet the password page stays where it is: there is no other page to open.
    const isPasswordOfNone = start === '/unlock' && !given.isStored && !given.isLedger;
    await screen.findByText(isPasswordOfNone ? 'the password' : pageOf(given));
    expect(visited.size).toBeLessThanOrEqual(2);
  });
});
