import { expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { type Socket, connect } from 'node:net';
import type { Duplex } from 'node:stream';

import { test } from '../../fixtures/fixtures';
import { readReceiveAddress } from '../cat21-chain/regtest-harness';

/**
 * The service worker's transaction monitor against a WebSocket stub on this
 * machine. The wallet's regtest network (`sbtcDevenv`) has the Bitcoin API
 * http://localhost:3010/api/proxy, so the monitor's socket is
 * ws://localhost:3010/api/proxy/v1/ws; the stub answers it with Node's own
 * http upgrade (RFC 6455), records each frame the wallet sends and can drop
 * the connection. The fixture starts every test with notifications off; this
 * one turns them on.
 */

const STUB_PORT = 3010;
const MONITOR_PATH = '/api/proxy/v1/ws';
const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

interface StubConnection {
  path: string;
  messages: unknown[];
  /** Socket errors on this connection; the test expects none. */
  errors: string[];
  socket: Duplex;
}

/** Unmasks the client's text frames in `buffer`; returns the decoded texts and the unread rest. */
function readFrames(buffer: Buffer): { texts: string[]; rest: Buffer } {
  const texts: string[] = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const opcode = buffer[offset] & 0x0f;
    let length = buffer[offset + 1] & 0x7f;
    let header = 2;
    if (length === 126) {
      if (buffer.length - offset < 4) break;
      length = buffer.readUInt16BE(offset + 2);
      header = 4;
    } else if (length === 127) {
      if (buffer.length - offset < 10) break;
      length = Number(buffer.readBigUInt64BE(offset + 2));
      header = 10;
    }
    const masked = (buffer[offset + 1] & 0x80) !== 0;
    const maskLength = masked ? 4 : 0;
    if (buffer.length - offset < header + maskLength + length) break;
    const mask = buffer.subarray(offset + header, offset + header + maskLength);
    const payload = Buffer.from(
      buffer.subarray(offset + header + maskLength, offset + header + maskLength + length)
    );
    if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    if (opcode === 0x1) texts.push(payload.toString('utf8'));
    offset += header + maskLength + length;
  }
  return { texts, rest: buffer.subarray(offset) };
}

function isTrackAddresses(message: unknown): message is { 'track-addresses': string[] } {
  if (typeof message !== 'object' || message === null) return false;
  const addresses: unknown = Reflect.get(message, 'track-addresses');
  return Array.isArray(addresses) && addresses.every(address => typeof address === 'string');
}

async function startMonitorStub() {
  const connections: StubConnection[] = [];
  const server = http.createServer((_request, response) => {
    // The wallet's REST calls to the regtest API have no answer here.
    response.writeHead(404);
    response.end();
  });
  /** Every socket the server accepted, also one that has sent no request yet. */
  const sockets = new Set<Socket>();
  server.on('connection', socket => sockets.add(socket));
  server.on('upgrade', (request, socket) => {
    const key = request.headers['sec-websocket-key'];
    if (typeof key !== 'string') {
      socket.destroy();
      return;
    }
    const accept = createHash('sha1')
      .update(key + WEBSOCKET_GUID)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    const connection: StubConnection = {
      path: request.url ?? '',
      messages: [],
      errors: [],
      socket,
    };
    connections.push(connection);
    let pending: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      const { texts, rest } = readFrames(Buffer.concat([pending, chunk]));
      pending = rest;
      // A frame that is not JSON is kept as its text, so the assertions show it.
      for (const text of texts) {
        try {
          connection.messages.push(JSON.parse(text));
        } catch {
          connection.messages.push(text);
        }
      }
    });
    socket.on('error', error => {
      connection.errors.push(error instanceof Error ? error.message : JSON.stringify(error));
      socket.destroy();
    });
  });
  await new Promise<void>(resolve => server.listen(STUB_PORT, '::', resolve));
  return {
    connections,
    sockets,
    /* The server takes no new socket first and drops the accepted ones then: the
       monitor opens a socket at any time, and `server.close` waits for each one. */
    close: () =>
      new Promise<void>(resolve => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
  };
}

test('the monitor stub closes with a socket that opens while it closes', async () => {
  const stub = await startMonitorStub();
  const socket = connect(STUB_PORT, 'localhost');
  socket.on('error', () => socket.destroy());
  await expect.poll(() => stub.sockets.size).toBe(1);
  const closed = stub.close();
  socket.write(
    `GET ${MONITOR_PATH} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n` +
      'Connection: Upgrade\r\nSec-WebSocket-Key: c3R1Yg==\r\n\r\n'
  );
  await closed;
});

test.describe('transaction monitor', () => {
  test('tracks the active network’s addresses on its API’s socket, pings, and reconnects after a drop', async ({
    page,
    extensionId,
    onboardingPage,
  }) => {
    const stub = await startMonitorStub();
    try {
      await page.goto(`chrome-extension://${extensionId}/index.html`);
      await onboardingPage.signInWithTestAccount(extensionId);
      // Regtest, with notifications on, as a person would set them.
      await page.evaluate(async () => {
        const stored = await chrome.storage.local.get('persist:root');
        const root = stored['persist:root'];
        root.networks = { ...root.networks, currentNetworkId: 'sbtcDevenv' };
        root.settings = { ...root.settings, isNotificationsEnabled: true };
        await chrome.storage.local.set({ 'persist:root': root });
      });
      await page.goto(`chrome-extension://${extensionId}/index.html`);

      // One socket per address: a host other than ordpool's own API has an
      // unknown subscription limit (monitor-sockets.ts).
      await expect.poll(() => stub.connections.length, { timeout: 30_000 }).toBeGreaterThan(1);
      expect(stub.connections.every(connection => connection.path === MONITOR_PATH)).toBe(true);
      function tracked() {
        return stub.connections.flatMap(connection =>
          connection.messages.flatMap(message =>
            isTrackAddresses(message) ? message['track-addresses'] : []
          )
        );
      }

      const nativeSegwit = await readReceiveAddress(page, extensionId, 'btc');
      const taproot = await readReceiveAddress(page, extensionId, 'btc-taproot');
      await expect
        .poll(() => tracked(), { timeout: 10_000 })
        .toEqual(expect.arrayContaining([nativeSegwit, taproot]));
      // Every tracked address is a regtest one: the active network's.
      expect(tracked().every(address => address.startsWith('bcrt1'))).toBe(true);
      const [first] = stub.connections;
      await expect.poll(() => first?.messages.length ?? 0, { timeout: 10_000 }).toBeGreaterThan(1);
      expect(first?.messages[1]).toEqual({ action: 'ping' });

      // The plan has settled once the socket count holds for three polls.
      const counts: number[] = [];
      await expect
        .poll(
          () => {
            counts.push(stub.connections.length);
            return counts.slice(-3);
          },
          { timeout: 20_000, intervals: [1000] }
        )
        .toEqual(Array.from({ length: 3 }, () => stub.connections.length));

      // The backend drops a connection: the monitor opens it again on its own,
      // for the same address.
      const before = stub.connections.length;
      const droppedAddresses = first?.messages[0];
      first?.socket.destroy();
      await expect.poll(() => stub.connections.length, { timeout: 15_000 }).toBeGreaterThan(before);
      const reopened = stub.connections[before];
      await expect.poll(() => reopened?.messages[0], { timeout: 10_000 }).toEqual(droppedAddresses);
      expect(stub.connections.flatMap(connection => connection.errors)).toEqual([]);
    } finally {
      await stub.close();
    }
  });
});
