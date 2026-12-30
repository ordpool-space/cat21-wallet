// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { InternalMethods } from '@shared/message-types';

import { useOnOriginTabClose } from './use-on-tab-closed';

vi.mock('@app/common/hooks/use-default-request-search-params', () => ({
  useDefaultRequestParams: () => ({ tabId: 7 }),
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));

type Listener = (message: object, sender: object, answer: () => void) => void;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('listens for the tab of the request only while the page of the request is there', () => {
  const listeners = new Set<Listener>();
  vi.stubGlobal('chrome', {
    runtime: {
      onMessage: {
        addListener: (listener: Listener) => void listeners.add(listener),
        removeListener: (listener: Listener) => void listeners.delete(listener),
      },
    },
  });
  const onClosed = vi.fn();
  const page = renderHook(() => useOnOriginTabClose(onClosed));
  function closeTab(tabId: number) {
    const message = { method: InternalMethods.OriginatingTabClosed, payload: { tabId } };
    act(() => listeners.forEach(listener => listener(message, {}, () => undefined)));
  }
  closeTab(8);
  expect(onClosed).toHaveBeenCalledTimes(0);
  closeTab(7);
  expect(onClosed).toHaveBeenCalledTimes(1);

  page.unmount();
  closeTab(7);
  expect(onClosed).toHaveBeenCalledTimes(1);
  expect(listeners.size).toBe(0);
});
