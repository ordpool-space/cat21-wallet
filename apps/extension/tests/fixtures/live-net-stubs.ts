import type { BrowserContext, Request, Route } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TEST_APP_ADDRESS_PORT, readTestAppPort } from '../test-app-port';

/* HACK -- Cat21: live-network stubs (audit T11). HQ: no test talks to a real
   system, and a stubbed response comes only from a captured real one under
   version control, with source and capture date.

   Every request to a non-loopback http(s) host that no spec route answered
   reaches this context route and gets one of three answers:
     - a captured response from tests/fixtures/live-net/ (each file names
       where it was captured, a CI run or a curl call, and when). An EXACT fixture matches method +
       full URL (the fixed mainnet test account, constant URLs). A TEMPLATE
       fixture matches the URL with its account part replaced by a placeholder
       (a fresh wallet's address, xpub descriptor or Stacks principal), so one
       captured empty-account answer serves every fresh wallet;
     - blocked: a host whose responses are display-only images above the
       capture size cap (`BLOCKED`), aborted without a stub;
     - unstubbed: aborted, and reported through `onUnstubbed`, so the test
       fails. Adding a stub means capturing the real response first.
   Spec routes registered later (the regtest harness) take precedence, so a
   rewrite to a local service never reaches this handler.

   Every fixture a request was answered from is reported through `onServed`
   (`<match> <METHOD> <url>`), so a run shows which captured hosts the
   extension still asks and a fixture no test is served can be dropped.
   `onServed` also names the request itself: the fixture then knows that a
   stub took it even when its page closes before the response is read. */

interface LiveNetStub {
  match: 'exact' | 'template';
  method: string;
  url: string;
  source: string;
  capturedAt: string;
  status: number;
  contentType: string;
  bodyEncoding: 'utf8' | 'base64';
  body: string;
}

const STUB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'live-net');

// Account parts of a URL, in the order the templates were generated with.
const DESCRIPTOR = /\b(wpkh|tr)\([^)]*\)/gu;
const BTC_ADDRESS = /\b(?:bc1|tb1|bcrt1)[02-9ac-hj-np-z]{20,}\b/gu;
// A Stacks principal, but not a contract id (`SP….name`), which names a token.
const STX_ADDRESS = /\bS[PT][0-9A-Z]{28,41}\b(?![.])/gu;

function liveNetTemplateOf(url: string): string {
  return url
    .replace(DESCRIPTOR, (_m, kind: string) => `${kind}(<descriptor>)`)
    .replace(BTC_ADDRESS, '<btc-address>')
    .replace(STX_ADDRESS, '<stx-address>');
}

const BLOCKED: { host: string; why: string }[] = [
  {
    host: 'images.leather.io',
    why: 'token icons, display only; several are above the capture size cap',
  },
];

function loadStubs(): Map<string, LiveNetStub> {
  const stubs = new Map<string, LiveNetStub>();
  for (const file of fs.readdirSync(STUB_DIR)) {
    if (!file.endsWith('.json')) continue;
    const stub = JSON.parse(fs.readFileSync(path.join(STUB_DIR, file), 'utf8')) as LiveNetStub;
    stubs.set(`${stub.match} ${stub.method} ${stub.url}`, stub);
  }
  return stubs;
}

const STUBS = loadStubs();

/** The hosts of the test environment: this machine. */
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * With the test app on another port than the one in its address, that address
 * leads to it. An excluded host takes no rule, so `localhost` is then mapped to
 * itself instead.
 */
function browserLockArgsFor(testAppPort: number): string[] {
  const localhost =
    testAppPort === TEST_APP_ADDRESS_PORT
      ? 'MAP * ~NOTFOUND, EXCLUDE localhost'
      : `MAP localhost:${TEST_APP_ADDRESS_PORT} localhost:${testAppPort}, MAP localhost localhost, MAP * ~NOTFOUND`;
  return [`--host-resolver-rules=${localhost}, EXCLUDE 127.0.0.1, EXCLUDE 127.0.0.2, EXCLUDE ::1`];
}

/**
 * Chromium launch arguments that let no host but loopback resolve. A route
 * answers or aborts a request before its host is resolved, so the stubs and a
 * spec's routes keep working; a request no route takes, and a WebSocket,
 * which no route sees, cannot leave this machine. The second line of defence
 * behind the guard below and the fixture's checks.
 */
export const browserLockArgs = browserLockArgsFor(readTestAppPort(process.env.TEST_APP_PORT));

/** True when `url` points outside this machine (a loopback address is inside). */
export function isOutsideTestEnvironment(url: URL): boolean {
  if (LOOPBACK_HOSTS.includes(url.hostname)) return false;
  return !/^127\.\d+\.\d+\.\d+$/.test(url.hostname);
}

function isRemoteHttp(url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

/** `METHOD host /first-segment`, the same key the LIVE-NET recorder prints. */
export function liveNetKey(method: string, url: URL): string {
  const firstSegment = url.pathname.split('/').filter(Boolean)[0] ?? '';
  return `${method} ${url.hostname} /${firstSegment}`;
}

const PRICES_URL = 'https://api.ordpool.space/api/v1/prices';

/**
 * A captured prices answer with the present time as its `time`, or one that lies
 * `secondsAgo` back: the backend stamps its answer when it reads the price, and
 * the wallet counts a price only for three hours. Every other field stays as
 * captured.
 */
export function withPresentTime(capturedPrices: string, secondsAgo = 0): string {
  const time = Math.floor(Date.now() / 1000) - secondsAgo;
  return capturedPrices.replace(/"time":\d+/u, `"time":${time}`);
}

export async function installLiveNetStubs(
  context: BrowserContext,
  onUnstubbed: (key: string) => void,
  onServed: (stubKey: string, request: Request) => void
): Promise<void> {
  await context.route(isRemoteHttp, async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const stub =
      STUBS.get(`exact ${method} ${url.href}`) ??
      STUBS.get(`template ${method} ${liveNetTemplateOf(url.href)}`);
    if (stub) {
      onServed(`${stub.match} ${stub.method} ${stub.url}`, request);
      await route.fulfill({
        status: stub.status,
        contentType: stub.contentType,
        body:
          stub.url === PRICES_URL
            ? withPresentTime(stub.body)
            : Buffer.from(stub.body, stub.bodyEncoding),
      });
      return;
    }
    if (!BLOCKED.some(b => b.host === url.hostname)) {
      onUnstubbed(liveNetKey(method, url));
    }
    await route.abort('blockedbyclient');
  });
}
