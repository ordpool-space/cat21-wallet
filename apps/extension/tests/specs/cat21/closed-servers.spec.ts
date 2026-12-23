import { type Page, type Worker, chromium, expect, test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { walletServers } from '@leather.io/models';

import { browserLockArgs } from '../../fixtures/live-net-stubs';

/**
 * The policy of the built extension, in its page and in its service worker, by
 * itself: every request here goes past the guard (`src/shared/server-guard.ts`),
 * through the browser's own functions. The context is this test's own, because
 * the fixture fails a test whose pages ask a server outside the list. No host
 * but loopback resolves, so a request the policy lets pass ends there.
 */
const extension = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../dist');

type Way = 'socket' | 'events' | 'beacon' | 'image' | 'cache';

interface Asked {
  way: Way;
  urls: string[];
}

/** Which of `urls` the policy blocks when they are asked in this `way`. Runs in the browser. */
async function blockedByPolicy({ way, urls }: Asked): Promise<string[]> {
  const blocked: string[] = [];
  const heard = new Map<string, () => void>();
  globalThis.addEventListener('securitypolicyviolation', event => {
    const uri: unknown = Reflect.get(event, 'blockedURI');
    blocked.push(String(uri));
    heard.get(String(uri))?.();
  });

  async function ask(url: string) {
    // The guard's classes extend the browser's own; its functions hide those of the prototype.
    if (way === 'socket' || way === 'events') {
      const guarded = way === 'socket' ? WebSocket : EventSource;
      const opened: unknown = Reflect.construct(Object.getPrototypeOf(guarded), [url]);
      if (!(opened instanceof EventTarget)) throw new Error(`no ${way}`);
      await new Promise(resolve => {
        opened.addEventListener('error', resolve);
        opened.addEventListener('open', resolve);
      });
      if (way === 'events' && opened instanceof EventSource) opened.close();
      if (way === 'socket' && opened instanceof WebSocket) opened.close();
      return;
    }
    if (way === 'beacon') {
      Navigator.prototype.sendBeacon.call(navigator, url);
      return;
    }
    if (way === 'image') {
      const image = new Image();
      await new Promise(resolve => {
        image.addEventListener('error', resolve);
        image.src = url;
      });
      return;
    }
    // `Cache.add` asks by itself; no guard stands around it.
    const cache = await caches.open('policy');
    await cache.add(url).catch(() => 'not answered');
  }

  await Promise.all(
    urls.map(async url => {
      try {
        await ask(url);
      } catch {
        // A blocked socket can also throw; the event says whether the policy did it.
      }
    })
  );
  // The events come in order, so all are here once this last one is.
  const last = way === 'socket' ? 'wss://last.example.org/' : 'https://last.example.org/';
  const lastHeard = new Promise<void>(resolve => heard.set(last, resolve));
  try {
    void ask(last).catch(() => 'blocked');
  } catch {
    // As above.
  }
  await lastHeard;
  return blocked.filter(uri => uri !== last).sort();
}

const invented = 'https://node.example.org/api/tx';
// Below the path of a server, or exactly at a path the table names with its query.
const listed = walletServers.map(server =>
  server.query || server.purpose === 'transaction-socket' ? server.url : `${server.url}/x`
);
const requests = [...listed.filter(url => url.startsWith('http')), 'http://127.0.0.1:3999/api/tx'];
const sockets = [...listed.filter(url => url.startsWith('ws')), 'ws://127.0.0.1:3999/api/v1/ws'];
// The table names paths, so the rest of a listed host is blocked as well.
const besideTheTable = [
  invented,
  'https://mempool.space/api/tx',
  'https://api.ordpool.space/other',
  'http://api.ordpool.space/api/tx',
].sort();
const socketsBesideTheTable = ['wss://node.example.org/ws', 'wss://mempool.space/api/v1/ws'].sort();

function blockedIn(scope: Page | Worker, asked: Asked) {
  return 'route' in scope
    ? scope.evaluate(blockedByPolicy, asked)
    : scope.evaluate(blockedByPolicy, asked);
}

async function withExtension(run: (page: Page, worker: Worker) => Promise<void>) {
  const overrideExe = process.env.PW_CHROMIUM_EXE || undefined;
  const context = await chromium.launchPersistentContext('', {
    headless: false,
    ...(overrideExe ? { executablePath: overrideExe } : {}),
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      ...(overrideExe ? [] : ['--use-gl=egl']),
      ...browserLockArgs,
    ],
  });
  try {
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    await page.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
    await run(page, worker);
  } finally {
    await context.close();
  }
}

test('the policy lets a page ask the servers of the table and nobody else', async () => {
  await withExtension(async page => {
    for (const way of ['cache', 'events'] as const) {
      expect(await blockedIn(page, { way, urls: requests })).toEqual([]);
      expect(await blockedIn(page, { way, urls: besideTheTable })).toEqual(besideTheTable);
    }
    expect(await blockedIn(page, { way: 'socket', urls: sockets })).toEqual([]);
    expect(await blockedIn(page, { way: 'socket', urls: socketsBesideTheTable })).toEqual(
      socketsBesideTheTable
    );
    expect(await blockedIn(page, { way: 'beacon', urls: [invented] })).toEqual([invented]);
    // Pictures come from the extension itself, from no server of the table either.
    const pictures = [invented, 'https://ord.cat21.space/content/x'].sort();
    expect(await blockedIn(page, { way: 'image', urls: pictures })).toEqual(pictures);
  });
});

test('the policy lets the service worker ask the servers of the table and nobody else', async () => {
  await withExtension(async (_page, worker) => {
    expect(await blockedIn(worker, { way: 'cache', urls: requests })).toEqual([]);
    expect(await blockedIn(worker, { way: 'cache', urls: besideTheTable })).toEqual(besideTheTable);
    expect(await blockedIn(worker, { way: 'socket', urls: sockets })).toEqual([]);
    expect(await blockedIn(worker, { way: 'socket', urls: socketsBesideTheTable })).toEqual(
      socketsBesideTheTable
    );
  });
});

test('the guard refuses before the policy does, in the page and in the service worker', async () => {
  async function askedByWallet(url: string) {
    const answers: string[] = [];
    try {
      await fetch(url);
    } catch (error) {
      answers.push(error instanceof Error ? error.name : 'other');
    }
    try {
      new WebSocket(url.replace(/^http/u, 'ws'));
    } catch (error) {
      answers.push(error instanceof Error ? error.name : 'other');
    }
    return answers;
  }
  await withExtension(async (page, worker) => {
    const refused = ['ServerRefusedError', 'ServerRefusedError'];
    expect(await page.evaluate(askedByWallet, invented)).toEqual(refused);
    expect(await worker.evaluate(askedByWallet, invented)).toEqual(refused);
  });
});
