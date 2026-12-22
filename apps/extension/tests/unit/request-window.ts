/**
 * The browser around one request window, for specs that run its page and the
 * background together: session storage both see, the messages the site gets,
 * and the event of the window closing.
 */
export function requestWindow(windowId = 11) {
  const session = new Map<string, unknown>();
  const closeListeners: ((windowId: number) => void)[] = [];
  const answers: unknown[] = [];
  return {
    windowId,
    /** What the site was told, in order. */
    answers,
    /** What the browser session holds, as stored. */
    stored: () => [...session.values()],
    close: () => closeListeners.forEach(listener => listener(windowId)),
    chrome: {
      ...chrome,
      storage: {
        ...chrome.storage,
        session: {
          get: (key: string) =>
            Promise.resolve(session.has(key) ? { [key]: session.get(key) } : {}),
          set(items: Record<string, unknown>) {
            for (const [key, value] of Object.entries(items)) {
              session.set(key, structuredClone(value));
            }
            return Promise.resolve();
          },
          remove(key: string) {
            session.delete(key);
            return Promise.resolve();
          },
        },
      },
      tabs: {
        sendMessage(_tabId: number, message: unknown) {
          answers.push(message);
          return Promise.resolve();
        },
      },
      windows: {
        getCurrent: () => Promise.resolve({ id: windowId }),
        onRemoved: {
          addListener: (listener: (windowId: number) => void) => closeListeners.push(listener),
        },
      },
    },
  };
}
