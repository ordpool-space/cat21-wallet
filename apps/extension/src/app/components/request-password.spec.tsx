// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { bytesToHex } from '@stacks/common';
import { encryptMnemonic as encryptWith } from '@stacks/encryption';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import {
  answerAtOnce,
  derivationAt,
  keyFor,
  loadPasswordWorker,
} from '@tests/unit/password-worker';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

/**
 * @test-kind integration
 * Real:   both pages that ask for the password, the unlock action, the password worker, the
 *         encryption of the Secret Key
 * Faked:  argon2-browser, the browser's `Worker`, the entry of the unlocked session, the headers,
 *         and whether the wallet is open, so the password page stays
 * Proves: what a person reads when the wallet stays closed is what kept it closed
 */
const unlockWallet = vi.hoisted(() => vi.fn<(password: string) => Promise<void>>());
const openSession = vi.hoisted(() => vi.fn<(key: string) => Promise<void>>());
vi.mock('axios');
vi.mock('react-router', () => ({
  Outlet: () => null,
  useNavigate: () => vi.fn(),
}));
vi.mock('@app/common/hooks/use-key-actions', () => ({ useKeyActions: () => ({ unlockWallet }) }));
vi.mock('@app/features/container/headers/unlock.header', () => ({ UnlockHeader: () => null }));
vi.mock('@app/routes/hooks/use-wallet-door', () => ({ useWalletDoor: () => 'locked' }));
vi.mock('@app/routes/to-unlock', () => ({ FromUnlock: () => null }));
vi.mock('@app/pages/view-secret-key/unlocked-view-secret-key', () => ({
  UnlockedViewSecretKey: () => 'the Secret Key',
}));
vi.mock('@app/store/session-restore', () => ({ initalizeWalletSession: openSession }));

// A published test vector of BIP39: no wallet anyone uses.
const secretKey = `${'abandon '.repeat(11)}about`;
const fingerprint = '73c5da0a';
const password = 'the right password';
const salt = '00112233445566778899aabbccddeeff';

const texts = {
  invalid: 'The password you entered is invalid',
  damaged:
    'The wallet could not read your encrypted Secret Key. This is not about your password. Do not remove or reset the wallet.',
  restore:
    'Your wallet could not be read. We did not delete it. Close the browser completely and open it again. If this message stays, restore your wallet with your Secret Key.',
  notChecked: 'The wallet could not check your password. Try again.',
  noSalt:
    'The wallet could not open your Secret Key with this password. If you are sure the password is right, do not remove or reset the wallet.',
  unreadable:
    'The wallet could not read what is stored in this browser, so nothing was changed. Restart the browser and try again.',
  twoWallets:
    'Two wallets were saved in this browser at the same time, so your password may not open them. Do not remove or reset anything yet. First find the Secret Key you wrote down. If you wrote down two, keep both: only they can bring your wallets back.',
  changed: 'Your wallet was changed in another window.',
  notFinished:
    'The wallet could not finish this step. This is not about your password. Do not remove or reset the wallet. Try again.',
};

/** Encrypted with random bytes that are all this one, so the text begins with it. */
async function encryptFrom(byte: number, key: string) {
  function getRandomBytes(count: number) {
    return new Uint8Array(count).fill(byte);
  }
  return bytesToHex(await encryptWith(secretKey, key, { getRandomBytes }));
}

let encryptedSecretKey = '';
beforeEach(async () => {
  openSession.mockReset().mockResolvedValue();
  encryptedSecretKey = await encryptFrom(0x17, keyFor(password, salt));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The pages with modules of their own, over a new password worker. */
async function loadPages() {
  const { workers } = await loadPasswordWorker();
  return {
    workers,
    ...(await import('@app/store/software-keys/software-key.actions')),
    ...(await import('@app/store/software-keys/software-key.slice')),
    ...(await import('@app/pages/unlock')),
    ...(await import('@app/pages/view-secret-key/view-secret-key')),
    ...(await import('react-redux')),
    ...(await import('@reduxjs/toolkit')),
  };
}
// The first load compiles them all, which can take longer than a test may. Here no limit runs.
await loadPages();
vi.unstubAllGlobals();

interface Stored {
  salt?: string;
  encryptedSecretKey?: string;
  /** Without any entry. */
  isEmpty?: boolean;
  /** Another entry beside it, under the same salt. */
  secondEntry?: object;
}
async function openPage(name: string, stored: Stored) {
  const { workers, keyActions, keySlice, Unlock, ViewSecretKey, Provider, configureStore } =
    await loadPages();
  const { secondEntry } = stored;
  const storedIds = secondEntry ? [fingerprint, 'ffffffff'] : [fingerprint];
  // As it comes back from the storage.
  const softwareKeys = JSON.parse(
    JSON.stringify({
      ids: stored.isEmpty ? [] : storedIds,
      entities: {
        [fingerprint]: {
          type: 'software' as const,
          id: fingerprint,
          encryptedSecretKey: stored.encryptedSecretKey,
        },
        ffffffff: secondEntry,
      },
      salt: stored.salt,
    })
  );
  let keys = keySlice.reducer(softwareKeys, { type: 'opened' });
  const opened = vi.fn();
  unlockWallet.mockImplementation(async entered => {
    function dispatch<Action>(action: Action): Action {
      if (typeof action === 'object' && action !== null && 'type' in action) {
        keys = keySlice.reducer(keys, { ...action, type: String(action.type) });
        opened(action.type);
      }
      return action;
    }
    const getState = vi.fn().mockReturnValue({ softwareKeys: keys });
    await keyActions.unlockWalletAction(entered)(dispatch, getState, undefined);
  });
  const store = configureStore({ reducer: () => ({ softwareKeys }) });
  render(<Provider store={store}>{name === 'Unlock' ? <Unlock /> : <ViewSecretKey />}</Provider>);

  return {
    workers,
    opened,
    before: softwareKeys,
    stored: () => keys,
    enter(entered: string) {
      fireEvent.change(screen.getByTestId(SettingsSelectors.EnterPasswordInput), {
        target: { value: entered },
      });
      fireEvent.click(screen.getByTestId(SettingsSelectors.UnlockWalletBtn));
    },
  };
}

/** The one sentence of `texts` the page shows. */
async function sentence() {
  await waitFor(() => expect(shown()).toHaveLength(1));
  return shown()[0];
}
function shown() {
  return Object.values(texts).filter(text => document.body.textContent?.includes(text));
}

describe.each(['Unlock', 'View Secret Key'])('the page "%s"', name => {
  // Only the locked wallet has the way back. The other page belongs to a wallet that is open.
  const cannotBeRead = name === 'Unlock' ? texts.restore : texts.damaged;

  it.each([
    [12, secretKey],
    [24, `${'abandon '.repeat(23)}art`],
  ])('opens a Secret Key of %i words with the right password', async (_, words) => {
    const page = await openPage(name, {
      salt,
      encryptedSecretKey: bytesToHex(await encryptWith(words, keyFor(password, salt))),
    });
    page.enter(password);
    (await derivationAt(0)).end();
    await waitFor(() => expect(page.opened).toHaveBeenCalledTimes(1));
    // The password page goes on by itself once the wallet is open.
    if (name !== 'Unlock')
      await waitFor(() => expect(document.body.textContent).toBe('the Secret Key'));
    expect(openSession.mock.calls).toEqual([[keyFor(password, salt)]]);
    expect(shown()).toEqual([]);
  });

  it.each([
    [12, secretKey],
    [24, `${'abandon '.repeat(23)}art`],
  ])(
    'says that the password is invalid when its key does not open the %i words',
    async (_, words) => {
      const page = await openPage(name, {
        salt,
        encryptedSecretKey: bytesToHex(await encryptWith(words, keyFor(password, salt))),
      });
      page.enter('another password');
      (await derivationAt(0)).end();
      expect(await sentence()).toBe(texts.invalid);
    }
  );

  describe('with two wallets under one salt', () => {
    const secondEntry = { type: 'software', id: 'ffffffff', encryptedSecretKey: 'ab'.repeat(80) };

    it('names both when the key opens none, and nothing else does', async () => {
      const page = await openPage(name, { salt, encryptedSecretKey, secondEntry });
      page.enter('another password');
      (await derivationAt(0)).fail(new Error('no memory'));
      expect(await sentence()).toBe(texts.notChecked);
      // Sent once more as it is.
      fireEvent.click(screen.getByTestId(SettingsSelectors.UnlockWalletBtn));
      answerAtOnce();
      await waitFor(() => expect(shown()).toEqual([texts.twoWallets]));
    });

    it('says that this is not about the password when the entry is damaged', async () => {
      const damaged = encryptedSecretKey.slice(2);
      const page = await openPage(name, { salt, encryptedSecretKey: damaged, secondEntry });
      page.enter(password);
      (await derivationAt(0)).end();
      // Not to restore one: it would take the place of both.
      expect(await sentence()).toBe(texts.damaged);
    });
  });

  it('says that the password was not checked when no key could be derived', async () => {
    const page = await openPage(name, { salt, encryptedSecretKey });
    page.enter(password);
    (await derivationAt(0)).fail(new Error('no memory'));
    expect(await sentence()).toBe(texts.notChecked);
  });

  it('says that the password was not checked when the worker ends', async () => {
    const page = await openPage(name, { salt, encryptedSecretKey });
    page.enter(password);
    await derivationAt(0);
    page.workers[0].dispatchEvent(new Event('error'));
    expect(await sentence()).toBe(texts.notChecked);
  });

  it('says that the password was not checked when the worker gives no answer', async () => {
    const page = await openPage(name, { salt, encryptedSecretKey });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    page.enter(password);
    await derivationAt(0);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    vi.useRealTimers();
    expect(await sentence()).toBe(texts.notChecked);
  });

  it('claims nothing about the password without a stored salt, and changes nothing', async () => {
    const page = await openPage(name, { encryptedSecretKey });
    page.enter(password);
    expect(await sentence()).toBe(texts.noSalt);
    expect(page.stored()).toEqual(page.before);
    expect(page.opened.mock.calls).toEqual([]);
    expect(openSession.mock.calls).toEqual([]);
  });

  it.each([
    ['the first', 0],
    ['the second', 1],
  ])('keeps an entry without a salt when %s key for the new one fails', async (_, failing) => {
    const stored = { encryptedSecretKey: await encryptFrom(0x17, password) };
    const page = await openPage(name, stored);
    page.enter(password);
    if (failing === 1) (await derivationAt(0)).end();
    (await derivationAt(failing)).fail(new Error('no memory'));
    expect(await sentence()).toBe(texts.notFinished);
    expect(page.stored()).toEqual(page.before);
    expect(openSession.mock.calls).toEqual([]);
  });

  it.each([
    ['is there', false],
    ['has an entry', true],
  ])(
    'says that the storage could not be read when no encrypted Secret Key %s',
    async (_, isEmpty) => {
      const page = await openPage(name, { salt, isEmpty });
      page.enter(password);
      expect(await sentence()).toBe(texts.unreadable);
      expect(openSession.mock.calls).toEqual([]);
    }
  );

  it.each([
    ['is no hex', () => `zz${encryptedSecretKey.slice(2)}`],
    ['has lost three digits', () => encryptedSecretKey.slice(3)],
    ['is a byte too short', () => encryptedSecretKey.slice(2)],
    ['is a block too short', () => encryptedSecretKey.slice(32)],
    ['is a byte too long', () => `${encryptedSecretKey}00`],
    ['is a block longer than any', () => `${encryptedSecretKey}${'00'.repeat(32)}`],
  ])('says that this is not about the password when what is stored %s', async (_, damaged) => {
    const page = await openPage(name, { salt, encryptedSecretKey: damaged() });
    page.enter(password);
    (await derivationAt(0)).end();
    expect(await sentence()).toBe(cannotBeRead);
    expect(page.stored()).toEqual(page.before);
    expect(page.opened.mock.calls).toEqual([]);
    expect(openSession.mock.calls).toEqual([]);
  });

  it('says to restore the wallet only where "Forgot password?" stands', async () => {
    const page = await openPage(name, { salt, encryptedSecretKey: '' });
    page.enter(password);
    const isRestoreNamed = (await sentence()) === texts.restore;
    expect(isRestoreNamed).toBe(name === 'Unlock');
    expect(screen.queryByText('Forgot password?') !== null).toBe(isRestoreNamed);
  });

  it('says so without a stored salt too', async () => {
    const page = await openPage(name, { encryptedSecretKey: encryptedSecretKey.slice(2) });
    page.enter(password);
    expect(await sentence()).toBe(cannotBeRead);
    expect(page.stored()).toEqual(page.before);
  });

  it.each([
    ['with', salt],
    ['without', undefined],
  ])('needs no key to say so when what is stored is empty, %s a salt', async (_, storedSalt) => {
    const page = await openPage(name, { salt: storedSalt, encryptedSecretKey: '' });
    const asked = vi.spyOn(page.workers[0], 'postMessage');
    page.enter(password);
    expect(await sentence()).toBe(cannotBeRead);
    expect(asked.mock.calls).toEqual([]);
    expect(page.stored()).toEqual(page.before);
  });

  it('says that the password was not checked, whatever the form, when no key could be derived', async () => {
    const page = await openPage(name, { salt, encryptedSecretKey: encryptedSecretKey.slice(2) });
    page.enter(password);
    (await derivationAt(0)).fail(new Error('no memory'));
    expect(await sentence()).toBe(texts.notChecked);
  });

  it('cannot tell one lost digit from a wrong password', async () => {
    const page = await openPage(name, { salt, encryptedSecretKey: encryptedSecretKey.slice(1) });
    answerAtOnce();
    page.enter(password);
    expect(await sentence()).toBe(texts.invalid);
  });

  describe.each([
    ['with 0x in front', 0x17, (entry: string) => `0x${entry}`],
    ['that lost its leading zero', 0x07, (entry: string) => entry.slice(1)],
  ])('an entry %s', (_, byte, spell) => {
    it.each([
      ['with', salt],
      ['without', undefined],
    ])('opens with its password, %s a salt, and stays as it is stored', async (__, storedSalt) => {
      const key = storedSalt ? keyFor(password, storedSalt) : password;
      const page = await openPage(name, {
        salt: storedSalt,
        encryptedSecretKey: spell(await encryptFrom(byte, key)),
      });
      answerAtOnce();
      page.enter(password);
      await waitFor(() => expect(page.opened).toHaveBeenCalledTimes(1));
      expect(openSession).toHaveBeenCalledTimes(1);
      expect(shown()).toEqual([]);
      expect(page.stored()).toEqual(page.before);
    });

    it.each([
      ['with', salt, texts.invalid],
      ['without', undefined, texts.noSalt],
    ])('reads as any other with another password, %s a salt', async (__, storedSalt, text) => {
      const key = storedSalt ? keyFor(password, storedSalt) : password;
      const page = await openPage(name, {
        salt: storedSalt,
        encryptedSecretKey: spell(await encryptFrom(byte, key)),
      });
      answerAtOnce();
      page.enter('another password');
      expect(await sentence()).toBe(text);
      expect(page.stored()).toEqual(page.before);
    });
  });

  it('logs the reason and the kind of an error, and nothing that opens the wallet', async () => {
    const key = keyFor(password, salt);
    const told = `failed on ${password} ${secretKey} ${key}`;
    const page = await openPage(name, { salt, encryptedSecretKey });
    const { logger } = await import('@shared/logger');
    const lines = [
      ...(['debug', 'info', 'warn', 'error'] as const).map(level => vi.spyOn(logger, level)),
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map(level =>
        vi.spyOn(console, level)
      ),
    ];
    onTestFinished(() => lines.forEach(line => line.mockRestore()));
    function enterAnew(entered: string) {
      fireEvent.change(screen.getByTestId(SettingsSelectors.EnterPasswordInput), {
        target: { value: '' },
      });
      page.enter(entered);
    }

    enterAnew('another password');
    (await derivationAt(0)).end();
    expect(await sentence()).toBe(texts.invalid);
    enterAnew(password);
    (await derivationAt(1)).fail(new Error(told));
    expect(await sentence()).toBe(texts.notChecked);
    openSession.mockRejectedValue(new RangeError(told));
    enterAnew(password);
    (await derivationAt(2)).end();
    expect(await sentence()).toBe(texts.notFinished);

    expect(vi.mocked(logger.error).mock.calls).toEqual([
      ['The wallet was not unlocked', { reason: 'not-checked', error: 'SecretKeyNotOpenedError' }],
      ['The wallet was not unlocked', { reason: 'unknown', error: 'RangeError' }],
    ]);
    const all = inspect(
      lines.map(line => line.mock.calls),
      { depth: null, showHidden: true }
    );
    expect(
      [password, 'another password', secretKey, 'abandon', key].filter(secret =>
        all.includes(secret)
      )
    ).toEqual([]);
  });

  it.each([
    { whatFails: 'any step', refusal: null, text: texts.notFinished, isTriedAgain: true },
    { whatFails: 'no answer', refusal: 'silent', text: texts.notFinished, isTriedAgain: true },
    { whatFails: 'no end', refusal: 'unknown', text: texts.notFinished, isTriedAgain: true },
    { whatFails: 'a read', refusal: 'unreadable', text: texts.unreadable, isTriedAgain: true },
    { whatFails: 'its wallet', refusal: 'changed', text: texts.changed, isTriedAgain: false },
  ] as const)(
    'does not blame a password that opened the Secret Key: $whatFails',
    async ({ refusal, text, isTriedAgain }) => {
      const page = await openPage(name, { salt, encryptedSecretKey });
      const { StoredWalletError } = await import('@shared/storage/wallet-of-window');
      openSession.mockRejectedValueOnce(
        refusal === null ? new Error('no space') : new StoredWalletError(refusal)
      );
      answerAtOnce();
      page.enter(password);
      expect(await sentence()).toBe(text);
      expect(page.stored()).toEqual(page.before);
      const button = screen.getByTestId<HTMLButtonElement>(SettingsSelectors.UnlockWalletBtn);
      expect(button.disabled).toBe(!isTriedAgain);
      if (!isTriedAgain) return;
      fireEvent.click(button);
      await waitFor(() => expect(page.opened).toHaveBeenCalledTimes(1));
      expect(openSession).toHaveBeenCalledTimes(2);
      expect(shown()).toEqual([]);
    }
  );
});
