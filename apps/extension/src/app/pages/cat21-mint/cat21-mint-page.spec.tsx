// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { cleanup, render, screen } from '@testing-library/react';
import { taprootPayment, walletWrapper } from '@tests/unit/psbt-signing-wallet';
import { afterEach, expect, it } from 'vitest';

import { Cat21MintPage } from './cat21-mint-page';

afterEach(cleanup);

it('mints to the main Taproot address of the account unless the person enters another', () => {
  render(<Cat21MintPage />, { wrapper: walletWrapper() });
  expect(screen.getByDisplayValue(String(taprootPayment().address))).toBeTruthy();
});
