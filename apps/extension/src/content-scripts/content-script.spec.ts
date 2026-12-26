// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('./leather-notice', () => ({ installLeatherNotice: () => undefined }));

const connect = vi.fn(() => ({ onDisconnect: { addListener: () => undefined } }));
let shown: ((event: object) => void)[] = [];

beforeEach(async () => {
  vi.resetModules();
  connect.mockClear();
  shown = [];
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('chrome', {
    runtime: { connect, onMessage: { addListener: () => undefined } },
    storage: { local: {} },
  });
  const listen = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (name: string, listener: EventListenerOrEventListenerObject) => {
      if (name === 'pageshow' && typeof listener === 'function') {
        shown.push(event => Reflect.apply(listener, window, [event]));
      }
      listen(name, listener);
    }
  );
  await import('./content-script');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(event: object) {
  shown.forEach(listener => listener(event));
}

test('a page connects once as it loads', () => {
  show({ isTrusted: true, persisted: false });
  expect(connect).toHaveBeenCalledTimes(1);
});

test('a page the browser kept connects again as it is shown', () => {
  show({ isTrusted: true, persisted: true });
  expect(connect).toHaveBeenCalledTimes(2);
});

test('an event that does not come from the browser connects nothing', () => {
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  expect(connect).toHaveBeenCalledTimes(1);
  show({ isTrusted: false, persisted: true });
  expect(connect).toHaveBeenCalledTimes(1);
});
