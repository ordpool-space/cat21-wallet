// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the page around every route, the window's id of its wallet
 * Faked:  chrome.storage with its events, the lock manager, `window.close` and the reload,
 *         the address of the page, the keys of the window, the place that shows a Secret Key
 * Proves: what a person sees in a window whose wallet is not the stored one any more
 */
import type { ReactNode } from 'react';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { givePagesTime } from '@tests/unit/whole-page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every window loads its modules anew.
givePagesTime();

const ROOT = 'persist:root';

const mocks = vi.hoisted(() => ({
  closeWindow: vi.fn<() => void>(),
  closeAsAsked: vi.fn<() => void>(),
  reload: vi.fn<() => void>(),
  params: new URLSearchParams(),
  hasSigned: false,
  holds: 'wallet' as 'wallet' | 'unsaved' | 'ledger' | 'nothing',
}));
vi.mock('@shared/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  closeWindow: mocks.closeWindow,
  closeWindowAsAsked: mocks.closeAsAsked,
}));
vi.mock('@app/common/reload-window', () => ({ reloadWindow: mocks.reload }));
vi.mock('@app/common/initial-search-params', () => ({ initialSearchParams: mocks.params }));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({
  useActiveWalletSecretKey: () => (mocks.holds === 'unsaved' ? 'legal winner' : null),
}));
vi.mock('@app/store/software-keys/software-key.selectors', () => ({
  useActiveSoftwareKey: () => (mocks.holds === 'wallet' ? { type: 'software' } : undefined),
}));
vi.mock('@app/store/ledger/ledger.selectors', () => ({
  useHasLedgerKeys: () => mocks.holds === 'ledger',
}));
vi.mock('@app/store/unlock-id', () => ({ hasSignedHere: () => mocks.hasSigned }));
vi.mock('@app/common/after-other-window', () => ({
  forgetKeys: vi.fn(),
  subscribeToLock: () => () => undefined,
}));
vi.mock('./secret-key-of-window', () => ({
  SecretKeyOfWindow: () => <input aria-label="asked" />,
}));

let browser: ReturnType<typeof browserStorage>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.holds = 'wallet';
  mocks.hasSigned = false;
  for (const name of [...mocks.params.keys()]) mocks.params.delete(name);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  browser = browserStorage({ local: { [ROOT]: storedRoot() } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type PhraseShown = 'unsaved' | 'stored' | 'typed';
async function openWindow(phrase?: PhraseShown, inSheet?: ReactNode) {
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  const { usePhraseOnScreen, useTypedPhrase } = await import('@app/common/phrase-on-screen');
  const { OldWindow } = await import('./old-window');
  // Of the same modules as the page around it.
  const { Sheet } = await import('@leather.io/ui');
  await openStoredWallet();
  function Phrase({ is }: { is: PhraseShown }) {
    usePhraseOnScreen(is === 'stored' ? is : 'unsaved');
    useTypedPhrase(is === 'typed');
    return <p>abandon abandon about</p>;
  }
  function page(shown?: PhraseShown) {
    return (
      <OldWindow>
        {shown && <Phrase key={shown} is={shown} />}
        <input aria-label="typed" />
        <button>Confirm</button>
        <Sheet isShowing={inSheet !== undefined}>{inSheet}</Sheet>
      </OldWindow>
    );
  }
  const { rerender } = render(page(phrase));
  return { showPhrase: (shown?: PhraseShown) => rerender(page(shown)) };
}

function storeAnother() {
  return act(() => browser.local.put({ [ROOT]: storedRoot({ wallet: 'two' }) }));
}
function removeWallet() {
  return act(() => browser.chromeStorage.local.remove(ROOT));
}

const text =
  'Another window changed the wallet in this browser. First write down the Secret Key of the wallet you see here, if you do not have it yet. Then reload: after that, this window may not be able to show it again.';

const requestText =
  'Another window changed the wallet in this browser. First write down the Secret Key of the wallet you see here, if you do not have it yet. Then close this window and start again on the site: after that, this wallet may not be shown again.';

function namesOfButtons() {
  return within(screen.getByRole('alert'))
    .getAllByRole('button')
    .map(({ textContent }) => textContent);
}
function expectNothingByItself() {
  expect(mocks.reload).not.toHaveBeenCalled();
  expect(mocks.closeWindow).not.toHaveBeenCalled();
  expect(mocks.closeAsAsked).not.toHaveBeenCalled();
}

describe('a window whose wallet changed in another one', () => {
  it.each([
    ['another one is stored', storeAnother],
    ['it was removed', removeWallet],
  ])('shows the way to its Secret Key, then the reload, when %s', async (_, change) => {
    vi.useFakeTimers();
    await openWindow();
    await change();
    act(() => void vi.advanceTimersByTime(60_000));
    expectNothingByItself();
    expect(screen.getByRole('alert').textContent).toContain(text);
    expect(namesOfButtons()).toEqual(['View Secret Key', 'Reload']);
    expect(document.activeElement).toBe(document.body);
    expect(screen.queryByText('Confirm')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it('asks for the password anew with each click', async () => {
    await openWindow();
    await storeAnother();
    const view = screen.getByRole('button', { name: 'View Secret Key' });
    expect(screen.queryByLabelText('asked')).toBeNull();
    fireEvent.click(view);
    fireEvent.change(screen.getByLabelText('asked'), { target: { value: 'typed' } });
    fireEvent.click(view);
    expect(screen.getByLabelText<HTMLInputElement>('asked').value).toBe('');
    expectNothingByItself();
  });

  it.each([
    [
      'unsaved' as const,
      'Your wallet was changed in another window. This Secret Key was not saved in this browser. Write it down now, this window may be the only place that shows it.',
      ['Show Secret Key'],
    ],
    ['ledger' as const, 'Your wallet was changed in another window.', ['Reload']],
    ['nothing' as const, 'A wallet is already stored in this browser.', ['Open it']],
  ])('says what fits what it holds: %s', async (holds, sentence, buttons) => {
    mocks.holds = holds;
    await openWindow();
    await storeAnother();
    expect(screen.getAllByRole('alert')[0].textContent).toContain(sentence);
    expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toEqual(buttons);
    expectNothingByItself();
  });

  it('is left alone while its own wallet is the stored one', async () => {
    await openWindow();
    await act(() => browser.local.put({ [ROOT]: storedRoot({ accountIndex: 1 }) }));
    expectNothingByItself();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Confirm').closest('[inert]')).toBeNull();
  });
});

describe('a Secret Key on the screen', () => {
  it.each([
    ['unsaved' as const, 'Your wallet was changed in another window.', ['View Secret Key']],
    ['stored' as const, text, ['View Secret Key', 'Reload']],
  ])(
    'stays, and only one that is stored can be left with a reload: %s',
    async (phrase, sentence, names) => {
      for (const change of [storeAnother, removeWallet]) {
        await browser.local.put({ [ROOT]: storedRoot() });
        vi.resetModules();
        vi.clearAllMocks();
        await openWindow(phrase);
        fireEvent.change(screen.getByLabelText('typed'), { target: { value: 'a word' } });
        await change();
        expect(screen.getByText('abandon abandon about').closest('[inert]')).toBeNull();
        expect(screen.getByLabelText<HTMLInputElement>('typed').value).toBe('a word');
        expect(within(screen.getByRole('alert')).getByText(sentence)).toBeTruthy();
        expect(namesOfButtons()).toEqual(names);
        expectNothingByItself();
        const reload = screen.queryByRole('button', { name: 'Reload' });
        if (reload) fireEvent.click(reload);
        expect(mocks.reload).toHaveBeenCalledTimes(phrase === 'stored' ? 1 : 0);
        cleanup();
      }
    }
  );

  it('that the person typed is told of too, without a wallet in the window', async () => {
    mocks.holds = 'nothing';
    await openWindow('unsaved');
    await storeAnother();
    expect(screen.getByRole('alert').textContent).toBe(
      'Your wallet was changed in another window.'
    );
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
  });

  it.each(['wallet' as const, 'nothing' as const])(
    'that is being typed is not saved here, and no button leads away: %s',
    async holds => {
      mocks.holds = holds;
      await openWindow('typed');
      await storeAnother();
      const notice = within(screen.getByRole('alert'));
      expect(notice.getByText('Your wallet was changed in another window.')).toBeTruthy();
      expect(
        notice.getByText(
          'This window will not save the Secret Key you type here. Make sure you have it written down, then open the wallet in a new window.'
        )
      ).toBeTruthy();
      expect(notice.queryAllByRole('button')).toEqual([]);
      expectNothingByItself();
    }
  );

  it('that was entered in place of its wallet can be written down, and no button leads away', async () => {
    const { showPhrase } = await openWindow('typed');
    const { forgetPhraseToRestore, keepPhraseToRestore } = await import(
      '@app/common/phrase-to-restore'
    );
    await storeAnother();
    keepPhraseToRestore({ secretKey: 'letter advice', replacedId: 'one', isSameWallet: false });
    act(() => showPhrase('unsaved'));
    const notice = within(screen.getByRole('alert'));
    expect(
      notice.getByText(
        'Your wallet was changed in another window. This Secret Key was not saved in this browser. Write it down now, this window may be the only place that shows it.'
      )
    ).toBeTruthy();
    expect(namesOfButtons()).toEqual(['Show Secret Key']);
    fireEvent.click(notice.getByRole('button', { name: 'Show Secret Key' }));
    expect(notice.getByText('letter')).toBeTruthy();
    expect(notice.getByText('advice')).toBeTruthy();
    expectNothingByItself();
    // Its own wallet is within reach again after that page.
    forgetPhraseToRestore();
    act(() => showPhrase());
    expect(namesOfButtons()).toEqual(['View Secret Key', 'Reload']);
  });

  it('keeps the page from one with a Secret Key to the next, and lets it go after that', async () => {
    const { showPhrase } = await openWindow('unsaved');
    await storeAnother();
    fireEvent.change(screen.getByLabelText('typed'), { target: { value: 'a word' } });
    act(() => showPhrase('stored'));
    expect(screen.getByLabelText<HTMLInputElement>('typed').value).toBe('a word');
    act(() => showPhrase());
    expect(screen.queryByLabelText('typed')).toBeNull();
    expectNothingByItself();
  });
});

describe('the window of a request', () => {
  it.each(['requestKey', 'cat21RequestId', 'tabId'])(
    'shows the way to the Secret Key before the one to close it, and hides its page: %s',
    async name => {
      mocks.params.set(name, '7');
      await openWindow();
      await storeAnother();
      expectNothingByItself();
      expect(within(screen.getByRole('alert')).getByText(requestText)).toBeTruthy();
      expect(namesOfButtons()).toEqual(['View Secret Key', 'Close']);
      expect(document.activeElement).toBe(document.body);
      const page = screen.getByText('Confirm').closest<HTMLElement>('[inert]');
      expect(page?.style.display).toBe('none');
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(mocks.closeAsAsked).toHaveBeenCalledTimes(1);
      expect(mocks.reload).not.toHaveBeenCalled();
    }
  );

  it('that signed already asks nobody to start again', async () => {
    mocks.params.set('requestKey', '7');
    mocks.hasSigned = true;
    await openWindow();
    await storeAnother();
    const notice = within(screen.getByRole('alert'));
    expect(notice.getByText('Your wallet was changed in another window.')).toBeTruthy();
    expect(notice.queryByText(/start again/u)).toBeNull();
    expect(namesOfButtons()).toEqual(['View Secret Key', 'Close']);
  });

  it('has no sheet over the notice, and the notice takes clicks', async () => {
    mocks.params.set('requestKey', '7');
    const { showPhrase } = await openWindow(undefined, <p>bc1q of an account</p>);
    expect(screen.getByRole('dialog').textContent).toContain('bc1q of an account');
    await storeAnother();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('bc1q of an account')).toBeNull();
    expect(screen.getByRole('alert').closest('[aria-hidden]')).toBeNull();
    expect(document.body.style.pointerEvents).not.toBe('none');
    expect(document.body.textContent).not.toMatch(/bc1/u);
    expect(namesOfButtons()).toEqual(['View Secret Key', 'Close']);
    fireEvent.click(screen.getByRole('button', { name: 'View Secret Key' }));
    expect(screen.getByLabelText('asked')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(mocks.closeAsAsked).toHaveBeenCalledTimes(1);
    // Nor over a page that stays for its Secret Key.
    act(() => showPhrase('stored'));
    expect(screen.getByText('abandon abandon about').closest('[inert]')).toBeNull();
    expect(screen.queryByText('bc1q of an account')).toBeNull();
  });

  it('takes clicks while its wallet is the stored one', async () => {
    mocks.params.set('requestKey', '7');
    await openWindow();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Confirm').closest('[inert]')).toBeNull();
  });
});
