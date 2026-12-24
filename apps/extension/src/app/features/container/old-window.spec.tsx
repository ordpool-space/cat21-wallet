// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the page around every route, the window's id of its wallet, the kept message
 * Faked:  chrome.storage with its events, the lock manager, `window.close` and the reload,
 *         the address of the page, the wallet the kept message follows
 * Proves: what a person sees in a window whose wallet is not the stored one any more
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { givePagesTime } from '@tests/unit/whole-page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every window loads its modules anew.
givePagesTime();

const ID = 'cat21:wallet-generation';

const mocks = vi.hoisted(() => ({
  closeWindow: vi.fn<() => void>(),
  reload: vi.fn<() => void>(),
  params: new URLSearchParams(),
  isUnlocked: true,
}));
vi.mock('@shared/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  closeWindow: mocks.closeWindow,
}));
vi.mock('@app/common/reload-window', () => ({ reloadWindow: mocks.reload }));
vi.mock('@app/common/initial-search-params', () => ({ initialSearchParams: mocks.params }));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => 'account' }));
vi.mock('@app/store/networks/networks.hooks', () => ({ useCurrentNetworkState: () => ({}) }));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({
  useHasActiveInMemoryWalletSecretKey: () => mocks.isUnlocked,
}));

let browser: ReturnType<typeof browserStorage>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.isUnlocked = true;
  sessionStorage.clear();
  for (const name of [...mocks.params.keys()]) mocks.params.delete(name);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  browser = browserStorage({ local: { [ID]: 'one' } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function openWindow(phrase?: 'unsaved' | 'stored') {
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  const { usePhraseOnScreen } = await import('@app/common/phrase-on-screen');
  const { ToastsProvider } = await import('@app/features/toasts/toasts-provider');
  const { KeptToast } = await import('@app/features/toasts/kept-toast');
  const { OldWindow } = await import('./old-window');
  await openStoredWallet();
  function Phrase({ is }: { is: 'unsaved' | 'stored' }) {
    usePhraseOnScreen(is);
    return <p>abandon abandon about</p>;
  }
  function page(shown?: 'unsaved' | 'stored') {
    return (
      <ToastsProvider>
        <KeptToast />
        <OldWindow>
          {shown && <Phrase is={shown} />}
          <input aria-label="typed" />
          <button>Confirm</button>
        </OldWindow>
      </ToastsProvider>
    );
  }
  const { rerender } = render(page(phrase));
  return { leavePhrase: () => rerender(page()), renderAgain: () => rerender(page()) };
}

function storeAnother() {
  return act(() => browser.local.put({ [ID]: 'two' }));
}
function removeWallet() {
  return act(() => browser.chromeStorage.local.remove(ID));
}

describe('a window whose wallet changed in another one', () => {
  it('is reloaded, and says so until the person closes it, once', async () => {
    await openWindow();
    await storeAnother();
    expect(mocks.reload).toHaveBeenCalledTimes(1);
    expect(mocks.closeWindow).not.toHaveBeenCalled();
    cleanup();

    vi.resetModules();
    mocks.isUnlocked = false;
    const { renderAgain } = await openWindow();
    const text = 'Your wallet was changed in another window, so this window was reloaded.';
    expect(await screen.findByText(text)).toBeTruthy();
    // The keys of the wallet come after the page.
    mocks.isUnlocked = true;
    renderAgain();
    expect(screen.getByRole('status').textContent).toContain(text);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(text)).toBeNull();
    cleanup();
    vi.resetModules();
    await openWindow();
    expect(screen.queryByText(text)).toBeNull();
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it('closes when the wallet was removed, and is reloaded when the browser keeps it', async () => {
    await openWindow();
    vi.useFakeTimers();
    await removeWallet();
    expect(mocks.closeWindow).toHaveBeenCalledTimes(1);
    expect(mocks.reload).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1_000));
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it('is left alone while its own wallet is the stored one', async () => {
    await openWindow();
    await act(() => browser.local.put({ 'persist:root': {}, [ID]: 'one' }));
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(mocks.closeWindow).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a Secret Key on the screen', () => {
  it.each([
    [
      'unsaved' as const,
      'Your wallet was changed in another window. This Secret Key was not saved in this browser.',
    ],
    ['stored' as const, 'Your wallet was changed in another window.'],
  ])('stays until the person goes on: %s', async (phrase, text) => {
    for (const change of [storeAnother, removeWallet]) {
      await browser.local.put({ [ID]: 'one' });
      vi.resetModules();
      vi.clearAllMocks();
      await openWindow(phrase);
      fireEvent.change(screen.getByLabelText('typed'), { target: { value: 'a word' } });
      await change();
      expect(screen.getByText('abandon abandon about')).toBeTruthy();
      expect(screen.getByLabelText<HTMLInputElement>('typed').value).toBe('a word');
      expect(screen.getByRole('alert').textContent).toContain(text);
      expect(mocks.reload).not.toHaveBeenCalled();
      expect(mocks.closeWindow).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
      expect(mocks.reload).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  it('that leaves the screen lets the window reload', async () => {
    const { leavePhrase } = await openWindow('unsaved');
    await storeAnother();
    expect(mocks.reload).not.toHaveBeenCalled();
    act(leavePhrase);
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });
});

describe('the window of a request', () => {
  it.each(['requestKey', 'cat21RequestId', 'tabId'])(
    'shows the sentence, takes no click, and is closed by the person: %s',
    async name => {
      mocks.params.set(name, '7');
      await openWindow();
      await storeAnother();
      expect(mocks.reload).not.toHaveBeenCalled();
      expect(mocks.closeWindow).not.toHaveBeenCalled();
      expect(screen.getByRole('alert').textContent).toContain(
        'Your wallet was changed in another window, so nothing was signed.'
      );
      expect(screen.getByText('Confirm').closest('[inert]')).not.toBeNull();
      const close = screen.getByRole('button', { name: 'Close' });
      expect(close.closest('[inert]')).toBeNull();
      fireEvent.click(close);
      expect(mocks.closeWindow).toHaveBeenCalledTimes(1);
    }
  );

  it('takes clicks while its wallet is the stored one', async () => {
    mocks.params.set('requestKey', '7');
    await openWindow();
    expect(screen.getByText('Confirm').closest('[inert]')).toBeNull();
  });
});
