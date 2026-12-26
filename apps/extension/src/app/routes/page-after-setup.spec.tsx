// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, with every route of its route table, the store with redux-persist, the
 *         queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: a page that a person opens right after the wallet was set up stays open, whichever step
 *         of the setup still runs, and the way back from it leads to the home page
 */
import '@tests/unit/jsdom-bytes';

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import {
  type OpenApp,
  ended,
  expectAsked,
  expectHomePage,
  loseKey,
  openApp,
  password,
  passwordField,
  paste,
  pathOfWindow,
  quiet,
  words,
} from '@tests/unit/app-window';
import { answerAtOnce } from '@tests/unit/password-worker';
import { describe, expect, it } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

/** The window with the words entered and a password typed, one press before the wallet is stored. */
async function beforeLastPress() {
  const app = await openApp('/index.html#/');
  await act(() => app.router.navigate(RouteUrls.SignIn));
  await paste(words);
  answerAtOnce();
  fireEvent.change(await screen.findByTestId(OnboardingSelectors.NewPasswordInput), {
    target: { value: password },
  });
  await screen.findByText('Strong');
  const button = screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.SetPasswordBtn);
  await waitFor(() => expect(button.disabled).toBe(false));
  return { app, finish: () => fireEvent.click(button) };
}

/** Each step that leads to the home page after the wallet is stored, by its state in the history. */
const steps = {
  'the page for the password is left': null,
  'the setup has ended': { fromOnboarding: true },
  'the home page has ended the setup': { fromOnboarding: false },
};
type Step = keyof typeof steps;

/** Opens the page as an address of the window, in the moment the router reaches the step. */
function openAt({ router }: OpenApp, step: Step) {
  let isReached = false;
  const seen = Promise.withResolvers<unknown>();
  function open() {
    seen.resolve(router.state.location.state);
    window.location.hash = `#${RouteUrls.ViewSecretKey}`;
  }
  router.subscribe(({ location }) => {
    if (isReached || location.pathname !== RouteUrls.Home) return;
    if (JSON.stringify(location.state) !== JSON.stringify(steps[step])) return;
    isReached = true;
    // The next step of the setup follows at once here. The home page is drawn in a later task.
    if (steps[step] === null) open();
    else setTimeout(open, 0);
  });
  return seen.promise;
}

function expectOpen({ router }: OpenApp) {
  expect(pathOfWindow()).toBe(RouteUrls.ViewSecretKey);
  expect(router.state.location.pathname).toBe(RouteUrls.ViewSecretKey);
  expect(passwordField()).not.toBeNull();
}

describe('a page opened right after the setup', { timeout: 180_000 }, () => {
  it.each(Object.keys(steps).filter((step): step is Step => step in steps))(
    'stays open and leads back to the home page: once %s',
    async step => {
      const { app, finish } = await beforeLastPress();
      const opening = openAt(app, step);
      finish();
      expect(await opening).toEqual(steps[step]);
      await waitFor(() => expectOpen(app));
      await quiet();
      expectOpen(app);

      act(() => window.history.back());
      await waitFor(() => expect(pathOfWindow()).toBe(RouteUrls.Home));
      await expectHomePage();
      await quiet();
      expect(pathOfWindow()).toBe(RouteUrls.Home);
      expect(app.router.state.location.state).toEqual(
        steps[step] === null ? null : { fromOnboarding: false }
      );
      expect(screen.queryByTestId(OnboardingSelectors.NewPasswordInput)).toBeNull();
      expect(screen.queryByTestId(OnboardingSelectors.SecretKey)).toBeNull();
    }
  );

  it('asks for the password once the wallet is locked', async () => {
    const { app, finish } = await beforeLastPress();
    const opening = openAt(app, 'the setup has ended');
    finish();
    await opening;
    await waitFor(() => expectOpen(app));
    await quiet();
    await loseKey(app);
    await expectAsked(app);
    act(() => window.history.back());
    await ended();
    await expectAsked(app);
  });
});

it('the setup ends on the home page when no other page is opened', async () => {
  const { app, finish } = await beforeLastPress();
  finish();
  await waitFor(() => expect(app.router.state.location.state).toEqual({ fromOnboarding: false }));
  await expectHomePage();
  await quiet();
  expect(pathOfWindow()).toBe(RouteUrls.Home);
  expect(app.router.state.location.state).toEqual({ fromOnboarding: false });
}, 180_000);
