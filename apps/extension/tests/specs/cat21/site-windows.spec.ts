import { type BrowserContext, type Page, expect } from '@playwright/test';

import { RpcErrorCode, endpoints } from '@leather.io/rpc';

import { followRequests } from '../../fixtures/close-once-answered';
import { test } from '../../fixtures/fixtures';
import { expectOnlyWindow } from '../../fixtures/test-site';

/**
 * The ways of old Stacks sites into the wallet: a request is refused, an event of the page is not
 * heard, and none opens a window.
 */

/** On this machine and answered by a route: nothing listens on the port. */
const siteUrl = 'http://localhost:4822/';

const providerMethods = [
  'psbtRequest',
  'authenticationRequest',
  'transactionRequest',
  'signatureRequest',
  'structuredDataSignatureRequest',
];

/** What a page can fire itself: an event nobody hears, and the message over the channel of `request()`. */
const events = [
  ['cat21WalletPsbtRequest', 'psbtRequest'],
  ['cat21WalletStacksAuthenticationRequest', 'authenticationRequest'],
  ['cat21WalletStacksTransactionRequest', 'transactionRequest'],
  ['cat21WalletSignatureRequest', 'signatureRequest'],
  ['cat21WalletStructuredDataSignatureRequest', 'signatureRequest'],
];
const messages = [
  'hiroWalletPsbtRequest',
  'hiroWalletAuthenticationRequest',
  'hiroWalletTransactionRequest',
  'hiroWalletSignatureRequest',
  'hiroWalletStructuredDataSignatureRequest',
];

const stacksMethods = Object.values(endpoints)
  .map(({ method }) => method)
  .filter(method => method.startsWith('stx_'));

/** A token whose payload decodes. */
const payload = [{ typ: 'JWT', alg: 'none' }, { hex: '70736274ff01', message: 'hello' }, null]
  .map(part => (part ? Buffer.from(JSON.stringify(part)).toString('base64url') : ''))
  .join('.');

const needsId = {
  jsonrpc: '2.0',
  id: null,
  error: { code: RpcErrorCode.INVALID_REQUEST, message: 'A request needs an id.' },
};

function extensionWorker(context: BrowserContext) {
  const worker = context
    .serviceWorkers()
    .find(found => found.url().startsWith('chrome-extension://'));
  if (!worker) throw new Error('The service worker of the wallet does not run.');
  return worker;
}

async function openSite(context: BrowserContext) {
  await context.route(siteUrl, route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
  );
  const site = await context.newPage();
  await site.goto(siteUrl);
  // The content script adds the provider after the page has loaded.
  await site.waitForFunction(`'Cat21Provider' in window`);
  const opened: Page[] = [];
  context.on('page', window => opened.push(window));
  return { site, opened };
}

test.describe('a site of the old kind', () => {
  test.beforeEach(async ({ context, extensionId, globalPage, onboardingPage }) => {
    followRequests(context);
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
  });

  test('sends a psbtRequest: it is rejected, and no window opens', async ({ context }) => {
    const { site, opened } = await openSite(context);
    // Written as page script: the provider exists in the page only. The answer is not waited for.
    await site.evaluate(`
      window.outcome = 'no answer yet';
      void window.StacksProvider.psbtRequest(${JSON.stringify(payload)}).then(
        () => { window.outcome = 'fulfilled'; },
        error => { window.outcome = error.message; }
      );
    `);
    // Answered in the order the background got them, so the first one had its turn.
    await site.evaluate(`window.Cat21Provider.request('getInfo')`);
    expect
      .soft(await site.evaluate(`window.outcome`))
      .toBe('This method is not supported. Use request() instead.');
    await expectOnlyWindow(site, opened);
  });

  test('gets exactly one answer to each request, and no window opens', async ({ context }) => {
    const { site, opened } = await openSite(context);
    await site.evaluate(`
      window.heard = [];
      window.addEventListener('message', event => window.heard.push(event.data));
    `);
    /** What the page has heard since the last time. */
    async function heard() {
      // Answered in the order the background got them, so nothing earlier is on its way.
      await site.evaluate(`window.Cat21Provider.request('getInfo')`);
      const all: unknown[] = await site.evaluate(`window.heard.splice(0)`);
      return all.slice(0, -1);
    }

    for (const method of providerMethods) {
      const outcome = site.evaluate(
        `window.StacksProvider.${method}('request-token').catch(error => error.message)`
      );
      expect(await outcome).toBe('This method is not supported. Use request() instead.');
      expect(await heard(), method).toEqual([]);
    }

    async function fire(name: string, detail: Record<string, string>) {
      const event = `new CustomEvent(${JSON.stringify(name)}, ${JSON.stringify({ detail })})`;
      await site.evaluate(`void document.dispatchEvent(${event})`);
    }
    for (const [name, key] of events) {
      await fire(name, { [key]: payload });
      expect(await heard(), name).toEqual([]);
    }
    for (const method of messages) {
      await fire('cat21WalletRequest', { method, payload });
      expect(await heard(), method).toEqual([needsId]);
      await fire('cat21WalletRequest', { id: 'with-id', method, payload });
      expect(await heard(), method).toEqual([
        expect.objectContaining({
          id: 'with-id',
          error: expect.objectContaining({ code: RpcErrorCode.METHOD_NOT_FOUND }),
        }),
      ]);
    }

    expect(stacksMethods).toHaveLength(11);
    for (const method of stacksMethods) {
      const answer: unknown = await site.evaluate(
        `window.Cat21Provider.request(${JSON.stringify(method)}, {}).catch(error => error)`
      );
      expect(answer).toMatchObject({ error: { code: RpcErrorCode.METHOD_NOT_FOUND } });
      expect(await heard(), method).toEqual([answer]);
    }

    await expectOnlyWindow(site, opened);
  });

  test('fires its five events: the background gets none of them, and no window opens', async ({
    context,
  }) => {
    // Before the site is open, so its port is heard from the first message on.
    await extensionWorker(context).evaluate(`
      globalThis.fromPages = [];
      chrome.runtime.onConnect.addListener(port =>
        port.onMessage.addListener(message => {
          if (port.sender?.url === ${JSON.stringify(siteUrl)}) globalThis.fromPages.push(message);
        })
      );
      chrome.runtime.onMessage.addListener((message, sender) => {
        if (sender.url === ${JSON.stringify(siteUrl)}) globalThis.fromPages.push(message);
      });
    `);
    const { site, opened } = await openSite(context);

    for (const [name, key] of events) {
      const event = `new CustomEvent('${name}', { detail: { ${key}: '${payload}' } })`;
      await site.evaluate(`void document.dispatchEvent(${event})`);
    }
    // Sent after the events over the same port, so an event would stand before it.
    await site.evaluate(`window.Cat21Provider.request('getInfo')`);

    const fromPages: unknown = await extensionWorker(context).evaluate(`globalThis.fromPages`);
    expect(fromPages).toEqual([expect.objectContaining({ method: 'getInfo' })]);
    await expectOnlyWindow(site, opened);
  });
});
