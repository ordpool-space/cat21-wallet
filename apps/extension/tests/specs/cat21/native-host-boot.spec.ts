import { expect } from '@playwright/test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';

/**
 * The agent surface in the real extension (B-31, G11 and G12): with a native
 * host installed, the service worker connects to it on its own and sends its
 * `hello` with the wire protocol version and the wallet's Bitcoin network. The
 * unit specs drive the background with stand-ins; only the built extension in
 * Chrome shows that it starts at all.
 *
 * The host here is a recorder: Chrome starts it from the profile's
 * NativeMessagingHosts manifest (fixture option `nativeHostPath`), and it
 * appends every frame the extension sends to a log the spec reads.
 */
function recordingHost() {
  const workDir = mkdtempSync(path.join(tmpdir(), 'cat21-nmh-boot-'));
  const framesLog = path.join(workDir, 'frames.jsonl');
  const hostPath = path.join(workDir, 'recording-host.cjs');
  writeFileSync(
    hostPath,
    `#!${process.execPath}
const { appendFileSync } = require('node:fs');
let buffer = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const length = buffer.readUInt32LE(0);
    if (buffer.length < 4 + length) break;
    appendFileSync(${JSON.stringify(framesLog)}, buffer.subarray(4, 4 + length).toString('utf8') + '\\n');
    buffer = buffer.subarray(4 + length);
  }
});
`
  );
  chmodSync(hostPath, 0o755);
  return {
    workDir,
    hostPath,
    framesSent(): unknown[] {
      if (!existsSync(framesLog)) return [];
      return readFileSync(framesLog, 'utf8')
        .split('\n')
        .filter(line => line.trim() !== '')
        .map(line => JSON.parse(line));
    },
  };
}

test.describe('after a sign-in in the wallet page', () => {
  const host = recordingHost();
  test.use({ nativeHostPath: host.hostPath });
  test.afterAll(() => rmSync(host.workDir, { recursive: true, force: true }));

  test('the extension connects to the native host and sends hello with the wallet network', async ({
    page,
    extensionId,
    onboardingPage,
  }) => {
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);

    await expect
      .poll(() => host.framesSent(), { timeout: 30_000 })
      .toContainEqual({
        type: 'hello',
        payload: { protocolVersion: 1, network: 'mainnet' },
      });
  });
});

test.describe('with no wallet page open', () => {
  const host = recordingHost();
  test.use({ nativeHostPath: host.hostPath });
  test.afterAll(() => rmSync(host.workDir, { recursive: true, force: true }));

  test('the service worker names the stored network in hello, here regtest', async ({
    context,
  }) => {
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    // The regtest harness runs the wallet on the built-in `sbtcDevenv` network,
    // whose Bitcoin network is regtest. Only the stored state changes; no page
    // of the wallet is opened.
    await worker.evaluate(async () => {
      const stored = await chrome.storage.local.get('persist:root');
      const root = stored['persist:root'];
      await chrome.storage.local.set({
        'persist:root': {
          ...(typeof root === 'object' && root !== null ? root : {}),
          networks: { currentNetworkId: 'sbtcDevenv', ids: [], entities: {} },
        },
      });
    });

    await expect
      .poll(() => host.framesSent(), { timeout: 30_000 })
      .toContainEqual({
        type: 'hello',
        payload: { protocolVersion: 1, network: 'regtest' },
      });
  });
});
