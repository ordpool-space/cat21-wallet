// @vitest-environment jsdom
import { type ReactElement } from 'react';
import { Provider } from 'react-redux';

import { configureStore } from '@reduxjs/toolkit';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { Formik } from 'formik';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { blankPasswordValidation } from '@app/common/validation/validate-password';
import { RequestPassword } from '@app/components/request-password';
import { SecretKeyOfWindow } from '@app/features/container/secret-key-of-window';
import { Cat21FormField } from '@app/pages/cat21-shared/cat21-form-field';
import { PasswordField } from '@app/pages/onboarding/set-password/components/password-field';
import { AmountField } from '@app/pages/send/send-crypto-asset-form/components/amount-field';
import { MemoField } from '@app/pages/send/send-crypto-asset-form/components/memo-field';
import { RecipientAddressTypeField } from '@app/pages/send/send-crypto-asset-form/components/recipient-address-type-field';
import { MnemonicWordInput } from '@app/ui/components/secret-key/mnemonic-key/mnemonic-word-input';

/**
 * A field for a secret or for payment data keeps what the person typed: nothing
 * checks its spelling, corrects, capitalizes or completes it.
 */
vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@app/common/hooks/use-key-actions', () => ({ useKeyActions: () => ({}) }));
// The password field of an old window asks for a Secret Key and hears of a lock; neither happens here.
vi.mock('@shared/crypto/mnemonic-encryption', () => ({ decryptMnemonic: vi.fn() }));
vi.mock('@app/common/after-other-window', () => ({ subscribeToLock: () => () => undefined }));
vi.mock('@app/store/software-keys/software-key.selectors', async original => ({
  ...(await original<object>()),
  useActiveSoftwareKey: () => ({ type: 'software', encryptedSecretKey: 'ab' }),
  selectWalletSalt: () => 'cd',
  useHasTwoWallets: () => false,
}));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', async original => ({
  ...(await original<object>()),
  useActiveWalletSecretKey: () => null,
}));
vi.mock('@app/common/theme-provider', () => ({ useThemeSwitcher: () => ({ theme: 'light' }) }));

beforeEach(() => {
  // jsdom has none; the amount field measures its text with it.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function fieldIn(element: ReactElement, selector: string): Element {
  const initialValues = { password: '', 1: '', recipient: '', amount: '', memo: '' };
  const { container } = render(
    <Provider store={configureStore({ reducer: () => ({}) })}>
      <Formik initialValues={initialValues} onSubmit={vi.fn()}>
        {element}
      </Formik>
    </Provider>
  );
  const fields = container.querySelectorAll(selector);
  expect(fields).toHaveLength(1);
  return fields[0];
}

function byTestId(id: string) {
  return `input[data-testid="${id}"]`;
}

function howItIsKept(field: Element) {
  return ['spellcheck', 'autocorrect', 'autocapitalize', 'autocomplete'].map(name =>
    field.getAttribute(name)
  );
}
const asTyped = ['false', 'off', 'off', 'off'];

describe('keeps what is typed', () => {
  it('the field that sets the password, hidden and shown', () => {
    const field = fieldIn(
      <PasswordField isDisabled={false} strengthResult={blankPasswordValidation} />,
      byTestId(OnboardingSelectors.NewPasswordInput)
    );
    expect([field.getAttribute('type'), howItIsKept(field)]).toEqual(['password', asTyped]);
    const [show] = document.querySelectorAll('button');
    fireEvent.click(show);
    expect([field.getAttribute('type'), howItIsKept(field)]).toEqual(['text', asTyped]);
  });

  it('a word of the Secret Key, hidden and shown', () => {
    const field = fieldIn(
      <MnemonicWordInput
        fieldNumber={1}
        value=""
        onPasteEntireKey={vi.fn()}
        onUpdateWord={vi.fn()}
      />,
      byTestId('mnemonic-input-1')
    );
    expect([field.getAttribute('type'), howItIsKept(field)]).toEqual(['password', asTyped]);
    fireEvent.focus(field);
    expect([field.getAttribute('type'), howItIsKept(field)]).toEqual(['text', asTyped]);
  });

  it.each([
    [
      'the field that asks for the password',
      <RequestPassword key="1" onSuccess={vi.fn()} />,
      byTestId(SettingsSelectors.EnterPasswordInput),
    ],
    [
      'the field that asks for the password of the Secret Key in an old window',
      <SecretKeyOfWindow key="7" />,
      'input[type="password"]',
    ],
    [
      'the recipient',
      <RecipientAddressTypeField key="2" name="recipient" placeholder="Recipient" />,
      byTestId(SendCryptoAssetSelectors.RecipientFieldInput),
    ],
    [
      'the amount',
      <AmountField key="3" balance={createMoney(1, 'BTC')} />,
      byTestId(SendCryptoAssetSelectors.AmountFieldInput),
    ],
    ['the memo', <MemoField key="4" />, byTestId(SendCryptoAssetSelectors.MemoFieldInput)],
    [
      'the text field of a cat form',
      <Cat21FormField key="5" label="Recipient" name="recipient" value="" onChange={vi.fn()} />,
      'input[name="recipient"]',
    ],
    [
      'the text area of a cat form',
      <Cat21FormField
        key="6"
        as="textarea"
        label="Addresses"
        name="addresses"
        value=""
        onChange={vi.fn()}
      />,
      'textarea[name="addresses"]',
    ],
  ])('%s', (_field, element, selector) => {
    expect(howItIsKept(fieldIn(element, selector))).toEqual(asTyped);
  });
});
