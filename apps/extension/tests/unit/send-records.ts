import { act } from '@testing-library/react';

import { OWN_SENDS_KEY } from '@shared/storage/own-sends-keys';

type Listener = (changes: object, area: string) => void;

/**
 * Lets a window hear of changes in the records of the wallet's sends: call it before the
 * window opens. The answer tells the window that the service worker has written them.
 */
export function followSendRecords() {
  const listeners = new Set<Listener>();
  Object.assign(chrome.storage, {
    onChanged: {
      addListener: (listener: Listener) => listeners.add(listener),
      removeListener: (listener: Listener) => listeners.delete(listener),
    },
  });
  return () =>
    act(() => listeners.forEach(listener => listener({ [OWN_SENDS_KEY]: {} }, 'session')));
}
