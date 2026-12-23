import { expect } from '@playwright/test';

import { closeOnceAnswered, followRequests } from '../../fixtures/close-once-answered';
import { test } from '../../fixtures/fixtures';
import { readReceiveAddress } from '../cat21-chain/regtest-harness';

/**
 * A wallet whose stored selection names a network the wallet does not have
 * comes up on mainnet. A request for that network is refused, also when the
 * person added a network of that name. An added network under the id of one of
 * the wallet's own gets an id of its own.
 */

const unknownNetwork = 'sbtcDevenv';
// On this machine and answered by a route: nothing listens on the port.
const siteUrl = 'http://localhost:4821/';

/** A network a person added, under a name that no request can ask for; it stays stored. */
const added = {
  id: 'sbtcTestnet',
  name: 'My node',
  chainId: 2147483648,
  url: 'http://localhost:3999',
  bitcoinNetwork: 'regtest',
  mode: 'regtest',
  bitcoinUrl: 'http://localhost:3010',
};
const addedAsSignet = { ...added, id: 'signet' };

test('a stored network the wallet does not have leads to mainnet', async ({
  context,
  extensionId,
  globalPage,
  onboardingPage,
  page,
}) => {
  test.slow();
  followRequests(context);
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithTestAccount(extensionId);

  // The store as it was written with that network set and one network added,
  // while no page of the wallet is open that could write over it.
  await page.goto(`chrome-extension://${extensionId}/manifest.json`);
  const [worker] = context.serviceWorkers();
  await worker.evaluate(
    async ({ id, added }) => {
      const { 'persist:root': root } = await chrome.storage.local.get('persist:root');
      await chrome.storage.local.set({
        'persist:root': {
          ...root,
          networks: {
            ids: added.map(network => network.id),
            entities: Object.fromEntries(added.map(network => [network.id, network])),
            currentNetworkId: id,
          },
          _persist: { version: 3, rehydrated: true },
        },
      });
    },
    { id: unknownNetwork, added: [added, addedAsSignet] }
  );

  expect(await readReceiveAddress(page, extensionId, 'btc')).toMatch(/^bc1q/u);
  await expect
    .poll(() =>
      worker.evaluate(async () => {
        const { 'persist:root': root } = await chrome.storage.local.get('persist:root');
        return root.networks;
      })
    )
    .toEqual({
      ids: [added.id, 'signet-added'],
      entities: { [added.id]: added, 'signet-added': { ...added, id: 'signet-added' } },
      currentNetworkId: 'mainnet',
    });

  await context.route(siteUrl, route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
  );
  const site = await context.newPage();
  await site.goto(siteUrl);
  await site.waitForFunction(`'Cat21Provider' in window`);
  const pagesBefore = context.pages().length;
  for (const network of [unknownNetwork, added.id, 'signet-added']) {
    for (const [method, params] of [
      ['getAddresses', {}],
      ['signMessage', { message: 'Hello', paymentType: 'p2wpkh' }],
    ] as const) {
      const refused: unknown = await site.evaluate(
        `window.Cat21Provider.request(${JSON.stringify(method)}, ${JSON.stringify({ ...params, network })}).catch(error => error)`
      );
      expect(refused).toMatchObject({ error: { code: -32602 } });
    }
  }
  expect(context.pages()).toHaveLength(pagesBefore);

  // A request that names no network runs on the one the wallet is on.
  const popupOpens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(
    `window.Cat21Provider.request('getAddresses').catch(error => error)`
  );
  const popup = await popupOpens;
  await expect(popup.getByText(/^bc1q\w*…\w{4}$|^bc1q?\w*\.{3}\w{4}$/u)).toBeVisible();
  await closeOnceAnswered(popup);
  expect(await answer).toHaveProperty('error');
});
