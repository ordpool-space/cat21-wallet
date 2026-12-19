import { chromium, expect, test } from '@playwright/test';
import http from 'node:http';

import { browserLockArgs } from '../../fixtures/live-net-stubs';

/**
 * The fixture launches the browser with `browserLockArgs`: no host but loopback
 * resolves, so nothing the routes miss, a service worker's WebSocket included,
 * can leave the machine. This spec runs a plain Chromium with and without the
 * lock against a server on this machine only:
 *   - `probe.localhost` resolves to loopback by itself, and only the lock stops
 *     it, which shows the lock maps every other name too;
 *   - localhost, 127.0.0.1 and ::1 stay reachable under the lock;
 *   - a routed remote URL is still answered by its route, before any lookup.
 */
test.describe('browser lock', () => {
  test('resolves nothing but loopback, and leaves routes answering', async () => {
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { 'access-control-allow-origin': '*' });
      response.end('local');
    });
    const port = await new Promise<number>(resolve => {
      server.listen(0, '::', () => {
        const address = server.address();
        resolve(typeof address === 'object' && address !== null ? address.port : 0);
      });
    });
    const overrideExe = process.env.PW_CHROMIUM_EXE || undefined;

    async function probeAll(args: string[]) {
      const browser = await chromium.launch({
        ...(overrideExe ? { executablePath: overrideExe } : {}),
        args,
      });
      try {
        const context = await browser.newContext();
        await context.route('https://api.ordpool.space/lock-probe', route =>
          route.fulfill({ body: 'stub', headers: { 'access-control-allow-origin': '*' } })
        );
        const page = await context.newPage();
        return await page.evaluate(async serverPort => {
          async function probe(url: string) {
            try {
              return await (await fetch(url)).text();
            } catch {
              return 'failed';
            }
          }
          return {
            name: await probe(`http://probe.localhost:${serverPort}/`),
            localhost: await probe(`http://localhost:${serverPort}/`),
            ipv4: await probe(`http://127.0.0.1:${serverPort}/`),
            ipv6: await probe(`http://[::1]:${serverPort}/`),
            routed: await probe('https://api.ordpool.space/lock-probe'),
          };
        }, port);
      } finally {
        await browser.close();
      }
    }

    try {
      expect(await probeAll([])).toEqual({
        name: 'local',
        localhost: 'local',
        ipv4: 'local',
        ipv6: 'local',
        routed: 'stub',
      });
      expect(await probeAll(browserLockArgs)).toEqual({
        name: 'failed',
        localhost: 'local',
        ipv4: 'local',
        ipv6: 'local',
        routed: 'stub',
      });
    } finally {
      server.close();
    }
  });
});
