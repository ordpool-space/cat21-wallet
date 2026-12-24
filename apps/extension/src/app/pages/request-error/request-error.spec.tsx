// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { FeeKnownError, failedToSign } from '@app/features/psbt-signer/failed-to-sign';

import { RequestError } from './request-error';

afterEach(cleanup);

const report = 'Please report issue to requesting app';

it.each([
  [
    'a request that failed to sign',
    failedToSign(new Error('Not signed.')),
    'Not signed.',
    [report],
  ],
  ['a request that cannot be read', { message: 'No PSBT.', title: 'Failed' }, 'No PSBT.', [report]],
  ['a fee known by now', failedToSign(new FeeKnownError('Known now.')), 'Known now.', []],
])('the error page of %s', (_, state, message, items) => {
  render(
    <MemoryRouter initialEntries={[{ pathname: '/', state }]}>
      <RequestError />
    </MemoryRouter>
  );
  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(message);
  expect(screen.queryAllByRole('listitem').map(item => item.textContent)).toEqual(items);
  expect(screen.queryAllByRole('list')).toHaveLength(items.length);
  expect(screen.getByText('Close window')).toBeTruthy();
});
