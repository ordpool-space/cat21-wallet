// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { Approver } from '@leather.io/ui';

import { ConnectAccountLayout } from '../connect-account/connect-account.layout';
import { TransactionHeader } from './transaction-header';

vi.mock('@app/components/favicon-displayer/favicon-displayer', () => ({
  FaviconDisplayer: () => null,
}));

// jsdom has no layout, so nothing is ever resized.
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = () => undefined;
      disconnect = () => undefined;
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const site = 'https://site.example';

/** The only link of a request is the site itself. */
function expectOnlyTheSite() {
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([site]);
}

test('a connect request has no link but the site', () => {
  render(
    <ConnectAccountLayout
      requester={site}
      shown=""
      switchAccount={null}
      onUserApprovesGetAddresses={() => undefined}
      onClickRequestedByLink={() => undefined}
    />
  );
  expectOnlyTheSite();
});

test('a send request has no link but the site', () => {
  render(
    <Approver requester={site}>
      <TransactionHeader title="Send token" onPressRequestedByLink={() => undefined} />
    </Approver>
  );
  expectOnlyTheSite();
});
