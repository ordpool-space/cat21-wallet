import { UNLOCK_ID_KEY } from '@shared/storage/unlocked-key';

import { askLockWith } from '@background/messaging/undelivered-answers';

/** One holder of a name after the other, as the lock manager of the browser gives it. */
export function lockManager() {
  const last = new Map<string, Promise<unknown>>();
  return {
    request(name: string, callback: () => Promise<unknown>) {
      const held = (last.get(name) ?? Promise.resolve()).then(callback);
      last.set(
        name,
        held.catch(() => undefined)
      );
      return held;
    },
  };
}

function noReceiver() {
  return new Error('Receiving end does not exist.');
}

/** The key the session has while the wallet is unlocked. */
const sessionKey = 'the key of an unlocked wallet';
/** The unlock the windows of `walletWrapper` are in. */
export const thisUnlock = 'this unlock';

/**
 * The browser around one request window, for specs that run its page and the
 * background together: session storage both see, the messages the site gets,
 * and the event of the window closing.
 */
export function requestWindow(windowId = 11) {
  function endLocks() {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  }
  endLocks();
  const session = new Map<string, unknown>([
    ['encryptionKey', sessionKey],
    [UNLOCK_ID_KEY, thisUnlock],
  ]);
  askLockWith(() => Promise.resolve(session.has('encryptionKey')));
  const closeListeners: ((windowId: number) => void)[] = [];
  /** The open messages to the page that was left. */
  const openMessages: PromiseWithResolvers<void>[] = [];
  let isSiteLeft = false;
  let isTabOpen = true;
  let isNamingTabs = true;
  const answers: unknown[] = [];
  let isOpen = true;
  let shownIn = windowId;
  let failingWrites = 0;
  /** For each call of the session storage that fails once, how many it is away. */
  const failing = new Map<'get' | 'remove', number>();
  function assertWorks(step: 'get' | 'remove') {
    const callsLeft = failing.get(step);
    if (callsLeft === undefined) return;
    if (callsLeft > 1) {
      failing.set(step, callsLeft - 1);
      return;
    }
    failing.delete(step);
    throw new Error('The storage failed');
  }
  function storageCall<T>(step: 'get' | 'remove', give: () => T) {
    return new Promise<T>(resolve => {
      assertWorks(step);
      resolve(give());
    });
  }
  let pages: string[] = [];
  let messagesToLose = 0;
  let lostMessages = 0;
  let siteDocument: string | null = null;
  function isWriteFailing() {
    if (failingWrites === 0) return false;
    failingWrites--;
    return true;
  }
  function failOpenMessages() {
    for (const { reject } of openMessages.splice(0)) reject(noReceiver());
  }
  return {
    windowId,
    /** What the site was told, in order. */
    answers,
    /** What the browser session holds, as stored, without the key of the unlocked wallet. */
    stored: () =>
      [...session.values()].filter(value => value !== sessionKey && value !== thisUnlock),
    /** The session has the key no longer; what waits for a site is still there. */
    lock() {
      session.delete('encryptionKey');
      session.delete(UNLOCK_ID_KEY);
    },
    /** The browser fails to say which tabs there are, from here on. */
    failTabs() {
      isNamingTabs = false;
    },
    close() {
      isOpen = false;
      closeListeners.forEach(listener => listener(windowId));
    },
    isClosed: () => !isOpen,
    /** Every held lock ends, as those of a page do when it is gone. */
    endLocks,
    /** The service worker stops: nobody listens any more. */
    stopBackground: () => closeListeners.splice(0),
    /** The session storage takes none of the next writes. */
    failWrites(count: number) {
      failingWrites = count;
    },
    /** One read or removal of the session storage fails: the first, or the one that is named. */
    failStorage(step: 'get' | 'remove', call = 1) {
      failing.set(step, call);
    },
    /** The page of this window is in another one from here on, as a second tab of it is. */
    showIn(otherWindowId: number) {
      shownIn = otherWindowId;
    },
    /** The page that sends the next messages ends before they leave. */
    loseMessages(count: number) {
      messagesToLose = count;
    },
    lostMessages: () => lostMessages,
    /** The tab of the site shows another document from here on. */
    navigateSite(documentId: string) {
      siteDocument = documentId;
    },
    /** The person leaves the page of the site, and the browser keeps it for the way back. */
    leaveSite() {
      isSiteLeft = true;
      failOpenMessages();
    },
    /** The person goes back to it: it hears new messages, and not the open ones. */
    returnToSite() {
      isSiteLeft = false;
    },
    /** The person goes on in the tab of the page that was left, and the browser keeps it still. */
    goOnInTab: failOpenMessages,
    /** The page that was left is gone, with its tab. */
    endSite() {
      isTabOpen = false;
      isSiteLeft = false;
      siteDocument = 'NONE';
      failOpenMessages();
    },
    /** The addresses of the pages this window has while it is open. */
    showPages(...addresses: string[]) {
      pages = addresses;
    },
    chrome: {
      ...chrome,
      runtime: {
        ...chrome.runtime,
        ContextType: { TAB: 'TAB' },
        getContexts: () =>
          Promise.resolve(isOpen ? pages.map(documentUrl => ({ documentUrl, windowId })) : []),
      },
      storage: {
        ...chrome.storage,
        onChanged: { addListener: () => undefined, removeListener: () => undefined },
        session: {
          get: (keys: string | string[] | null) =>
            storageCall('get', () =>
              Object.fromEntries(
                [...session].filter(([stored]) => keys === null || [keys].flat().includes(stored))
              )
            ),
          set(items: Record<string, unknown>) {
            if (isWriteFailing()) {
              return Promise.reject(new Error('Session storage quota exceeded'));
            }
            for (const [key, value] of Object.entries(items)) {
              session.set(key, structuredClone(value));
            }
            return Promise.resolve();
          },
          remove: (keys: string | string[]) =>
            storageCall('remove', () => [keys].flat().forEach(key => session.delete(key))),
        },
      },
      tabs: {
        query: () =>
          isNamingTabs
            ? Promise.resolve([{ id: 3 }, ...(isTabOpen ? [{ id: 7 }] : [])])
            : Promise.reject(new Error('Tabs cannot be queried right now')),
        sendMessage(_tabId: number, message: unknown, options?: { documentId: string }) {
          if (messagesToLose > 0) {
            messagesToLose--;
            lostMessages++;
            return new Promise<void>(() => undefined);
          }
          if (siteDocument !== null && options?.documentId !== siteDocument) {
            return Promise.reject(noReceiver());
          }
          if (isSiteLeft) {
            const message = Promise.withResolvers<void>();
            openMessages.push(message);
            return message.promise;
          }
          answers.push(message);
          return Promise.resolve();
        },
      },
      windows: {
        getCurrent: () => Promise.resolve({ id: shownIn }),
        getAll: () => Promise.resolve(isOpen ? [{ id: windowId }] : []),
        onRemoved: {
          addListener: (listener: (windowId: number) => void) => closeListeners.push(listener),
        },
      },
    },
  };
}
