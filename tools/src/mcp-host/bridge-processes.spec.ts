import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { NMH_PROTOCOL_VERSION, NmhMessageDecoder, encodeNmhMessage } from './protocol.js';

// The two host processes as Chrome and an MCP client start them: the compiled
// host in NMH mode (stdin/stdout = the extension), and again in MCP mode
// (stdin/stdout = the MCP client), linked only by the wallet socket.

const toolsRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const work = mkdtempSync(join(tmpdir(), 'c21b-'));
const outDir = join(work, 'dist');
const children: ChildProcessWithoutNullStreams[] = [];
let socketPath = '';
let runs = 0;

function startHost(env: Record<string, string>) {
  const child = spawn(process.execPath, [join(outDir, 'mcp-host', 'host.js')], {
    env: { ...process.env, CAT21_WALLET_SOCKET: socketPath, ...env },
  });
  children.push(child);
  return child;
}

function waitForStderr(child: ChildProcessWithoutNullStreams, text: string): Promise<void> {
  return new Promise(resolve => {
    let seen = '';
    child.stderr.on('data', chunk => {
      seen += String(chunk);
      if (seen.includes(text)) resolve();
    });
  });
}

/** Lines the MCP-mode host writes, parsed, delivered in order. */
function mcpLines(child: ChildProcessWithoutNullStreams) {
  const queue: unknown[] = [];
  const waiters: ((v: unknown) => void)[] = [];
  let buffer = '';
  child.stdout.on('data', chunk => {
    buffer += String(chunk);
    const parts = buffer.split('\n');
    buffer = parts.pop() ?? '';
    for (const p of parts) {
      if (!p.trim()) continue;
      const msg: unknown = JSON.parse(p);
      const w = waiters.shift();
      if (w) w(msg);
      else queue.push(msg);
    }
  });
  return () =>
    new Promise<unknown>(resolve => {
      const queued = queue.shift();
      if (queued !== undefined) resolve(queued);
      else waiters.push(resolve);
    });
}

/** Frames the NMH-mode host writes to "the extension". */
function nmhFrames(child: ChildProcessWithoutNullStreams) {
  const decoder = new NmhMessageDecoder();
  const queue: unknown[] = [];
  const waiters: ((v: unknown) => void)[] = [];
  child.stdout.on('data', chunk => {
    for (const msg of decoder.feed(chunk)) {
      const w = waiters.shift();
      if (w) w(msg);
      else queue.push(msg);
    }
  });
  return () =>
    new Promise<unknown>(resolve => {
      const queued = queue.shift();
      if (queued !== undefined) resolve(queued);
      else waiters.push(resolve);
    });
}

beforeAll(() => {
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '-p', join(toolsRoot, 'tsconfig.json'), '--outDir', outDir]);
}, 120_000);

afterAll(() => {
  for (const c of children) c.kill();
  rmSync(work, { recursive: true, force: true });
});

function hello(network: string) {
  return encodeNmhMessage({
    type: 'hello',
    payload: { protocolVersion: NMH_PROTOCOL_VERSION, network },
  });
}

function line(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}

describe('the two host processes over the wallet socket', () => {
  beforeEach(() => {
    runs += 1;
    socketPath = join(work, `sock-${runs}`, 'mcp.sock');
  });

  it('carries an MCP client tool call to the extension and its answer back', async () => {
    const nmh = startHost({});
    const nextFrame = nmhFrames(nmh);
    await waitForStderr(nmh, 'NMH mode active');

    nmh.stdin.write(
      encodeNmhMessage({
        type: 'hello',
        payload: { protocolVersion: NMH_PROTOCOL_VERSION, network: 'regtest' },
      })
    );
    expect(await nextFrame()).toEqual({
      type: 'ack',
      payload: { ok: true, protocolVersion: NMH_PROTOCOL_VERSION },
    });

    const mcp = startHost({ MCP_STDIN_DIRECT: '1', CAT21_REQUIRE_NETWORK: 'regtest' });
    const nextLine = mcpLines(mcp);
    mcp.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'spec', version: '1' } } })}\n`
    );
    expect(await nextLine()).toMatchObject({ id: 1, result: { protocolVersion: '2025-11-25' } });
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    mcp.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_cats' } })}\n`
    );
    expect(await nextFrame()).toEqual({ id: '2', type: 'list_cats' });
    nmh.stdin.write(encodeNmhMessage({ type: 'list_cats:result', id: '2', payload: ['cat-x'] }));
    expect(await nextLine()).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: { content: [{ type: 'text', text: '["cat-x"]' }] },
    });
  }, 30_000);

  it('refuses the tool calls of a regtest-only agent run while the wallet is on mainnet', async () => {
    const nmh = startHost({});
    const nextFrame = nmhFrames(nmh);
    await waitForStderr(nmh, 'NMH mode active');
    nmh.stdin.write(hello('mainnet'));
    await nextFrame();

    const mcp = startHost({ MCP_STDIN_DIRECT: '1', CAT21_REQUIRE_NETWORK: 'regtest' });
    const nextLine = mcpLines(mcp);
    mcp.stdin.write(
      line({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_cats' } })
    );
    expect(await nextLine()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      error: {
        code: -32603,
        message: 'this agent run requires the wallet on regtest; the wallet is on mainnet',
      },
    });
  }, 30_000);

  it('the NMH-mode host exits and removes its socket when the extension closes stdin, so the next host starts', async () => {
    const first = startHost({});
    await waitForStderr(first, 'NMH mode active');
    expect(existsSync(socketPath)).toBe(true);
    const exited = new Promise(resolve => first.once('exit', resolve));
    first.stdin.end();
    expect(await exited).toBe(0);
    expect(existsSync(socketPath)).toBe(false);

    const second = startHost({});
    await waitForStderr(second, 'NMH mode active');
  }, 30_000);

  it('keeps serving its agent while other clients connect and close at once', async () => {
    const nmh = startHost({});
    const nextFrame = nmhFrames(nmh);
    await waitForStderr(nmh, 'NMH mode active');
    nmh.stdin.write(hello('regtest'));
    await nextFrame();
    const mcp = startHost({ MCP_STDIN_DIRECT: '1' });
    const nextLine = mcpLines(mcp);
    mcp.stdin.write(
      line({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_cats' } })
    );
    expect(await nextFrame()).toEqual({ id: '1', type: 'list_cats' });

    for (let i = 0; i < 200; i++) {
      await new Promise<void>(resolve => {
        const c = connect(socketPath);
        c.on('error', () => resolve());
        c.once('connect', () => {
          c.destroy();
          resolve();
        });
      });
    }

    nmh.stdin.write(encodeNmhMessage({ type: 'list_cats:result', id: '1', payload: ['cat-y'] }));
    expect(await nextLine()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: '["cat-y"]' }] },
    });
    expect(nmh.exitCode).toBeNull();
  }, 60_000);

  it('answers with an error when the answer is too large for the wallet socket', async () => {
    const nmh = startHost({});
    const nextFrame = nmhFrames(nmh);
    await waitForStderr(nmh, 'NMH mode active');
    nmh.stdin.write(hello('regtest'));
    await nextFrame();
    const mcp = startHost({ MCP_STDIN_DIRECT: '1' });
    const nextLine = mcpLines(mcp);
    mcp.stdin.write(
      line({ jsonrpc: '2.0', id: 'big', method: 'tools/call', params: { name: 'list_cats' } })
    );
    expect(await nextFrame()).toEqual({ id: 'big', type: 'list_cats' });
    // Within the limit from the extension; the escaped JSON text of the answer is over it.
    nmh.stdin.write(
      encodeNmhMessage({ type: 'list_cats:result', id: 'big', payload: Array(200_000).fill('a') })
    );
    const answer = await nextLine();
    expect(answer).toMatchObject({ jsonrpc: '2.0', id: 'big', error: { code: -32603 } });
    expect(JSON.stringify(answer)).toContain(
      "the wallet's answer could not be sent: Error: NMH message exceeds Chrome limit"
    );
  }, 30_000);

  it('the MCP-mode host exits once its client closes stdin', async () => {
    const mcp = startHost({ MCP_STDIN_DIRECT: '1' });
    await waitForStderr(mcp, 'MCP mode active');
    const exited = new Promise(resolve => mcp.once('exit', resolve));
    mcp.stdin.end();
    expect(await exited).toBe(0);
  }, 30_000);
});
