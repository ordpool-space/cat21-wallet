// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { ConnectLedgerErrorLayout } from './connect-ledger-error.layout';

vi.mock('@app/features/ledger/illustrations/ledger-illu-connect-ledger-error', () => ({
  ConnectLedgerErr: () => null,
}));

afterEach(cleanup);

it('says what never to send where it leads to the issues page', () => {
  render(<ConnectLedgerErrorLayout warningText={null} onTryAgain={vi.fn()} appName="Bitcoin" />);
  expect(screen.getByRole('link', { name: 'Support Page' }).getAttribute('href')).toBe(
    'https://github.com/ordpool-space/cat21-wallet/issues'
  );
  expect(screen.getByText('Never send anyone your Secret Key.')).toBeTruthy();
});
