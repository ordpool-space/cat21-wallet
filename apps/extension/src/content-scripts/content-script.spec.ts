// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('./leather-notice', () => ({ installLeatherNotice: () => undefined }));

const postMessage = vi.fn();
const connect = vi.fn(() => ({ onDisconnect: { addListener: () => undefined }, postMessage }));
let answers: ((message: object) => void)[] = [];
let shown: ((event: object) => void)[] = [];
const stopListening: (() => void)[] = [];

beforeEach(async () => {
  vi.resetModules();
  connect.mockClear();
  postMessage.mockClear();
  answers = [];
  shown = [];
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('chrome', {
    runtime: {
      connect,
      onMessage: {
        addListener: (listener: (message: object) => void) => answers.push(listener),
      },
    },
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
  const listenOnDocument = document.addEventListener.bind(document);
  vi.spyOn(document, 'addEventListener').mockImplementation(
    (name: string, listener: EventListenerOrEventListenerObject) => {
      stopListening.push(() => document.removeEventListener(name, listener));
      listenOnDocument(name, listener);
    }
  );
  await import('./content-script');
});
afterEach(() => {
  // The document is the same in every test, the script is a new one.
  stopListening.splice(0).forEach(stop => stop());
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

test.each([
  ['cat21WalletPsbtRequest', 'psbtRequest'],
  ['cat21WalletStacksAuthenticationRequest', 'authenticationRequest'],
  ['cat21WalletStacksTransactionRequest', 'transactionRequest'],
  ['cat21WalletSignatureRequest', 'signatureRequest'],
  ['cat21WalletStructuredDataSignatureRequest', 'signatureRequest'],
])('hands on nothing of the event %s, so it gets no answer and opens no window', (name, key) => {
  document.dispatchEvent(new CustomEvent(name, { detail: { [key]: 'request-token' } }));
  expect(postMessage).not.toHaveBeenCalled();
});

test('hands on a request of request()', () => {
  const request = { jsonrpc: '2.0', id: 'an-id', method: 'getInfo' };
  document.dispatchEvent(new CustomEvent('cat21WalletRequest', { detail: request }));
  expect(postMessage.mock.calls).toEqual([[{ source: 'stacks-wallet', ...request }]]);
});

test('hands the page an answer of the background, and no other message of it', () => {
  const toPage = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
  const answered = { jsonrpc: '2.0', id: 'an-id', result: {} };
  for (const message of [{ source: 'stacks-wallet', method: 'transactionResponse' }, answered]) {
    answers.forEach(listener => listener(message));
  }
  expect(toPage.mock.calls).toEqual([[answered, window.location.origin]]);
});
