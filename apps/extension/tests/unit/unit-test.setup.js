import { JSDOM } from 'jsdom';
/* HACK -- Cat21: for the database below. */
import { beforeEach } from 'vitest';

import { browserDatabase } from './browser-database';

globalThis.chrome = {
  storage: {
    onChanged: { addListener() {}, removeListener() {} },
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

/* HACK -- Cat21: by the HTML standard an <a> without an href is no link, so a click on it goes
   nowhere. jsdom follows it to the address without its hash, the first page of a hash router. */
const anchor = dom.window.document.createElement('a');
for (const symbol of Object.getOwnPropertySymbols(anchor)) {
  const implementation = Object.getPrototypeOf(anchor[symbol]);
  const follow = implementation._followAHyperlink;
  if (!follow) continue;
  implementation._followAHyperlink = function followAHyperlink() {
    if (this.hasAttributeNS(null, 'href')) follow.call(this);
  };
}

globalThis.window = dom.window;
globalThis.document = dom.window.document;

globalThis.localStorage = dom.window.localStorage;

globalThis.XMLHttpRequest = class XMLHttpRequest {
  open() {}
  send() {}
  setRequestHeader() {}
};

// Node and jsdom have no lock manager. One holder of a name after the other, as the browser gives it.
if (!globalThis.navigator.locks) {
  const last = new Map();
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
      request(name, callback) {
        const held = (last.get(name) ?? Promise.resolve()).then(callback);
        last.set(
          name,
          held.catch(() => undefined)
        );
        return held;
      },
    },
  });
}

// HACK -- Cat21: Node and jsdom have no IndexedDB. Every test begins without a database, as after an install.
globalThis.indexedDB = browserDatabase().indexedDB;
beforeEach(() => {
  globalThis.indexedDB = browserDatabase().indexedDB;
});
