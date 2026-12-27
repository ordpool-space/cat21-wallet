import { type Page, type Worker, expect } from '@playwright/test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '../../fixtures/fixtures';

/**
 * A server of the list answers with a redirect to a host that is not on it. The
 * wallet's own guard sees the first address only, so it is the policy of the
 * extension that stops the browser from following. Both servers are this
 * machine: `127.0.0.1` is on the list with every port, `[::1]` is not.
 *
 * The same redirect under a policy that names every server arrives, so the
 * policy is what stops it here.
 */
const extensionPath = mkdtempSync(path.join(tmpdir(), 'cat21-any-server-'));
const arrived: string[] = [];
const servers: http.Server[] = [];
let redirecting = '';

async function listen(host: string, answer: http.RequestListener) {
  const server = http.createServer(answer);
  servers.push(server);
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      resolve(typeof address === 'object' && address !== null ? address.port : 0);
    });
  });
}

/** Asks `url` with `fetch`, and in a page with `XMLHttpRequest` too. Runs in the browser. */
async function askEachWay(url: string) {
  const answers: string[] = [];
  try {
    answers.push(await (await fetch(`${url}/fetch`)).text());
  } catch {
    answers.push('refused');
  }
  if (typeof XMLHttpRequest === 'undefined') return answers;
  answers.push(
    await new Promise<string>(resolve => {
      const request = new XMLHttpRequest();
      request.addEventListener('load', () => resolve(request.responseText));
      request.addEventListener('error', () => resolve('refused'));
      request.open('GET', `${url}/xhr`);
      request.send();
    })
  );
  return answers;
}

async function askFromPageAndWorker(page: Page, worker: Worker) {
  return {
    page: await page.evaluate(askEachWay, redirecting),
    worker: await worker.evaluate(askEachWay, redirecting),
  };
}

test.beforeAll(async () => {
  const headers = { 'access-control-allow-origin': '*' };
  const foreign = await listen('::1', (request, response) => {
    arrived.push(request.url ?? '');
    response.writeHead(200, headers).end('arrived');
  });
  const listed = await listen('127.0.0.1', (request, response) => {
    if (request.url?.startsWith('/direct')) {
      response.writeHead(200, headers).end('answered');
      return;
    }
    const location = `http://[::1]:${foreign}${request.url}`;
    response.writeHead(302, { ...headers, location }).end();
  });
  redirecting = `http://127.0.0.1:${listed}`;
});
test.beforeEach(() => void arrived.splice(0));
test.afterAll(() => {
  for (const server of servers) server.close();
  rmSync(extensionPath, { recursive: true, force: true });
});

test('a redirect from a listed server to a foreign one is not followed', async ({
  context,
  extensionId,
  page,
}) => {
  const [worker] = context.serviceWorkers();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  // The listed server itself answers both.
  expect(await page.evaluate(askEachWay, `${redirecting}/direct`)).toEqual([
    'answered',
    'answered',
  ]);
  expect(await askFromPageAndWorker(page, worker)).toEqual({
    page: ['refused', 'refused'],
    worker: ['refused'],
  });
  expect(arrived).toEqual([]);
});

test.describe('under a policy that names every server', () => {
  test.use({ extensionPath });
  test.beforeAll(() => {
    const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../dist');
    cpSync(dist, extensionPath, { recursive: true });
    const file = path.join(extensionPath, 'manifest.json');
    const manifest = readFileSync(file, 'utf8');
    const open = manifest.replace(/connect-src [^;]*;/u, 'connect-src *;');
    expect(open).not.toBe(manifest);
    writeFileSync(file, open);
  });

  test('the same redirect arrives', async ({ context, extensionId, page }) => {
    const [worker] = context.serviceWorkers();
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    expect(await askFromPageAndWorker(page, worker)).toEqual({
      page: ['arrived', 'arrived'],
      worker: ['arrived'],
    });
    expect(arrived.sort()).toEqual(['/fetch', '/fetch', '/xhr']);
  });
});
