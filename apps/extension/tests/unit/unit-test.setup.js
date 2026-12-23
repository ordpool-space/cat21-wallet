import { JSDOM } from 'jsdom';

globalThis.chrome = {
  storage: {
    onChanged: { addListener() {} },
    // Empty, and it answers as the browser does: the store opens at once.
    local: {
      get(_keys, answer) {
        answer?.({});
        return Promise.resolve({});
      },
      set(_items, answer) {
        answer?.();
        return Promise.resolve();
      },
      clear(answer) {
        answer?.();
        return Promise.resolve();
      },
    },
  },
  runtime: {
    sendMessage() {},
  },
};

globalThis.VERSION = '';

const dom = new JSDOM('', { url: 'http://localhost/' });

globalThis.window = dom.window;
globalThis.document = dom.window.document;

globalThis.localStorage = dom.window.localStorage;

globalThis.XMLHttpRequest = class XMLHttpRequest {
  open() {}
  send() {}
  setRequestHeader() {}
};
