import { type BrowserContext, type Page, expect } from '@playwright/test';

import { RpcErrorCode, endpoints } from '@leather.io/rpc';

import { closeOnceAnswered, followRequests } from '../../fixtures/close-once-answered';
import { test } from '../../fixtures/fixtures';

/**
 * The ways of old Stacks sites into the wallet: each is refused, and none opens a window.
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

/** What a page can fire itself: the event, and the message over the channel of `request()`. */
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

/** Asks for the addresses: the only window there is now, so no other one is on its way. */
async function expectOnlyWindow(site: Page, opened: Page[]) {
  await site.evaluate(`void window.Cat21Provider.request('getAddresses').catch(() => undefined)`);
  await expect
    .poll(() => opened.map(window => new URL(window.url()).hash.split('?')[0]))
    .toEqual(['#/get-addresses']);
  await closeOnceAnswered(opened[0]);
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
      expect(await heard(), name).toEqual([needsId]);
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
});
