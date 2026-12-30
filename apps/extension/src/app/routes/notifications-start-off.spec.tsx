// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, the pages that make and restore a wallet, the
 *         switch in the settings, the store with redux-persist
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: the service worker hears no address to watch until a person turns notifications on,
 *         and a stored wallet keeps what was chosen in it
 * Not covered: what the service worker does with the addresses (transaction-monitor.spec.ts)
 */
import '@tests/unit/jsdom-bytes';

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import {
  type OpenApp,
  ROOT,
  browser,
  closeApp,
  ended,
  expectHomePage,
  messages,
  openApp,
  otherWords,
  password,
  paste,
  quiet,
  restoreOther,
  words,
} from '@tests/unit/app-window';
import { answerAtOnce } from '@tests/unit/password-worker';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { InternalMethods } from '@shared/message-types';
import { RouteUrls } from '@shared/route-urls';

const messageSchema = z.object({
  method: z.literal(InternalMethods.AddressMonitorUpdated),
  payload: z.object({ addresses: z.array(z.object({ address: z.string() })) }),
});
/** Each list of addresses the service worker was told to watch, in order. */
function watched() {
  return messages.flatMap(message => {
    const { data } = messageSchema.safeParse(JSON.parse(message));
    return data ? [data.payload.addresses.map(({ address }) => address)] : [];
  });
}
/** The payment address of the first account of these words. */
async function addressOf(secretKey: string) {
  const { getNativeSegwitMainnetAddressFromMnemonic } = await import(
    '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks'
  );
  return getNativeSegwitMainnetAddressFromMnemonic(secretKey)(0).address;
}

const rootSchema = z
  .object({ settings: z.record(z.string(), z.unknown()).optional() })
  .passthrough();
function storedRoot() {
  return rootSchema.parse(browser.local.all()[ROOT]);
}
/** What the store has and what the browser stores of the switch. */
function setting({ store }: OpenApp) {
  return [
    store.getState().settings.isNotificationsEnabled,
    storedRoot().settings?.isNotificationsEnabled,
  ];
}

/** The page for the password, up to the home page of the stored wallet. */
async function setPassword() {
  answerAtOnce();
  fireEvent.change(await screen.findByTestId(OnboardingSelectors.NewPasswordInput), {
    target: { value: password },
  });
  await screen.findByText('Strong');
  const button = screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.SetPasswordBtn);
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await expectHomePage();
  await quiet();
}
async function makeNew() {
  fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignUpBtn));
  fireEvent.click(await screen.findByTestId(SettingsSelectors.ShowSecretKeyBtn));
  const made = screen
    .getAllByTestId(OnboardingSelectors.SecretKey)
    .map(({ textContent }) => textContent?.trim())
    .join(' ');
  fireEvent.click(await screen.findByTestId(OnboardingSelectors.BackUpSecretKeyBtn));
  await setPassword();
  return made;
}
async function restore({ router }: OpenApp) {
  await act(() => router.navigate(RouteUrls.SignIn));
  await paste(words);
  await setPassword();
  return words;
}
/** The switch, as a person presses it. */
async function pressSwitch({ router }: OpenApp) {
  await act(() => router.navigate(RouteUrls.Settings));
  fireEvent.click(await screen.findByTestId(SettingsSelectors.ToggleNotifications));
  await ended();
  await quiet();
}
/** The window loaded again over what is stored, as `change` leaves it. */
async function openAgain(change: (root: ReturnType<typeof storedRoot>) => object = root => root) {
  await closeApp();
  await browser.local.put({ [ROOT]: change(storedRoot()) });
  messages.length = 0;
  const app = await openApp('/index.html#/');
  await expectHomePage();
  await quiet();
  return app;
}

describe('notifications of a wallet that was just stored', { timeout: 180_000 }, () => {
  it.each([
    ['a new', makeNew],
    ['a restored', restore],
  ])(
    'are off in %s one: no address to watch until the switch is turned on',
    async (_, storeWallet) => {
      const app = await openApp('/index.html#/');
      const address = await addressOf(await storeWallet(app));
      expect(watched()).toEqual([]);
      expect(setting(app)).toEqual([false, false]);

      await pressSwitch(app);
      expect(setting(app)).toEqual([true, true]);
      expect(watched()).toEqual([expect.arrayContaining([address])]);

      await pressSwitch(app);
      expect(setting(app)).toEqual([false, false]);
      expect(watched().slice(1)).toEqual([[]]);
    }
  );

  it('are off in one restored in place of a wallet that had them on', async () => {
    const app = await openApp('/index.html#/');
    await restore(app);
    await pressSwitch(app);
    expect(watched().flat()).toContain(await addressOf(words));
    messages.length = 0;

    await restoreOther(app);
    await setPassword();
    expect(setting(app)).toEqual([false, false]);
    expect(watched().flat()).toEqual([]);
    await pressSwitch(app);
    expect(watched().at(-1) ?? []).toContain(await addressOf(otherWords));
  });
});

describe('notifications of a stored wallet', { timeout: 180_000 }, () => {
  it('stay on: its addresses are watched', async () => {
    const app = await openApp('/index.html#/');
    await restore(app);
    await pressSwitch(app);
    const again = await openAgain();
    expect(setting(again)).toEqual([true, true]);
    expect(watched()).toEqual([expect.arrayContaining([await addressOf(words)])]);
  });

  // What is not stored is filled in from the settings a new wallet starts with.
  it.each([
    [
      'stay off',
      (root: ReturnType<typeof storedRoot>) => ({
        ...root,
        settings: { ...root.settings, isNotificationsEnabled: false },
      }),
    ],
    [
      'are off when the stored settings do not say',
      ({ settings, ...root }: ReturnType<typeof storedRoot>) => {
        const { isNotificationsEnabled: _, ...others } = settings ?? {};
        return { ...root, settings: others };
      },
    ],
    [
      'are off when no settings are stored',
      ({ settings: _, ...root }: ReturnType<typeof storedRoot>) => root,
    ],
  ])('%s: no address is watched', async (_, change) => {
    await restore(await openApp('/index.html#/'));
    const again = await openAgain(change);
    expect(again.store.getState().settings.isNotificationsEnabled).toBe(false);
    expect(watched()).toEqual([]);
  });

  it('stay on when its own Secret Key is restored over it', async () => {
    const app = await openApp('/index.html#/');
    await restore(app);
    await pressSwitch(app);
    await act(() => app.router.navigate(RouteUrls.ForgotPassword));
    await paste(words);
    await setPassword();
    expect(setting(app)).toEqual([true, true]);
    expect(watched().at(-1) ?? []).toContain(await addressOf(words));
  });
});
