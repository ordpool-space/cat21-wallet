// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { cleanup, render, screen } from '@testing-library/react';
import { walletWrapper } from '@tests/unit/psbt-signing-wallet';
import { afterEach, expect, it } from 'vitest';

import { FeeKnownError, noSignatureState } from '@app/features/psbt-signer/signature-not-given';

import { RequestError } from './request-error';

afterEach(cleanup);

const report = 'Please report issue to requesting app';

it.each([
  [
    'a request that failed to sign',
    noSignatureState(new Error('Not signed.'), { hasSignature: false }),
    'Not signed.',
    [report],
  ],
  ['a request that cannot be read', { message: 'No PSBT.', title: 'Failed' }, 'No PSBT.', [report]],
  [
    'a fee known by now',
    noSignatureState(new FeeKnownError('Known now.'), { hasSignature: false }),
    'Known now.',
    [],
  ],
])('the error page of %s', (_, state, message, items) => {
  const Wrapper = walletWrapper({ initialEntries: [{ pathname: '/', state }] });
  render(
    <Wrapper>
      <RequestError />
    </Wrapper>
  );
  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(message);
  expect(screen.queryAllByRole('listitem').map(item => item.textContent)).toEqual(items);
  expect(screen.queryAllByRole('list')).toHaveLength(items.length);
  expect(screen.getByText('Close window')).toBeTruthy();
});
