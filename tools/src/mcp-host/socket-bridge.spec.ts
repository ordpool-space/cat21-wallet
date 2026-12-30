import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { type Socket, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { NMH_MAX_MESSAGE_BYTES, NmhMessageDecoder, encodeNmhMessage } from './protocol.js';
import {
  ANOTHER_AGENT_CONNECTED,
  type SocketFsDeps,
  checkSocketFile,
  ensureSocketDirectory,
  nodeSocketFsDeps,
  resolveWalletSocketPath,
  serveWalletSocket,
} from './socket-bridge.js';

const OWN_UID = 501;
const OTHER_UID = 502;

/** File system facts for the cases a test process cannot produce for real. */
function fakeDeps(entries: Record<string, { uid: number; mode: number; kind: 'dir' | 'link' }>) {
  const made: { path: string; mode: number }[] = [];
  const deps: SocketFsDeps = {
    lstat(path) {
      const e = entries[path];
      if (!e) return null;
      return {
        uid: e.uid,
        mode: e.mode,
        isSymbolicLink: e.kind === 'link',
        isDirectory: e.kind === 'dir',
        isSocket: false,
      };
    },
    mkdir(path, mode) {
      made.push({ path, mode });
      entries[path] = { uid: OWN_UID, mode: 0o40000 | mode, kind: 'dir' };
    },
    unlink() {},
    uid: OWN_UID,
  };
  return { deps, made };
}

describe('socket bridge: path and directory', () => {
  it('uses CAT21_WALLET_SOCKET when it is set', () => {
    expect(resolveWalletSocketPath({ CAT21_WALLET_SOCKET: '/x/a.sock' }, 'darwin', '/h')).toEqual({
      path: '/x/a.sock',
    });
  });

  it('uses ~/Library/Application Support/cat21-wallet/ on macOS when no path is set', () => {
    expect(resolveWalletSocketPath({}, 'darwin', '/Users/u')).toEqual({
      path: '/Users/u/Library/Application Support/cat21-wallet/mcp.sock',
    });
  });

  it('uses $XDG_RUNTIME_DIR/cat21-wallet/ on Linux when no path is set', () => {
    expect(resolveWalletSocketPath({ XDG_RUNTIME_DIR: '/run/user/1000' }, 'linux', '/h')).toEqual({
      path: '/run/user/1000/cat21-wallet/mcp.sock',
    });
  });

  it('stops with a message when XDG_RUNTIME_DIR is missing on Linux, never using /tmp', () => {
    const resolved = resolveWalletSocketPath({}, 'linux', '/home/u');
    expect(resolved).toEqual({
      error:
        'XDG_RUNTIME_DIR is not set, so there is no private directory for the wallet socket. ' +
        'Set XDG_RUNTIME_DIR or CAT21_WALLET_SOCKET to a path in a directory only you can enter.',
    });
  });

  it('stops on Windows with a message that names the missing support', () => {
    expect(resolveWalletSocketPath({}, 'win32', 'C:\\Users\\u')).toEqual({
      error: 'the wallet host supports macOS and Linux; win32 is not supported',
    });
  });

  it('creates a missing socket directory with mode 0700', () => {
    const { deps, made } = fakeDeps({});
    expect(ensureSocketDirectory('/d/cat21-wallet', deps)).toBeNull();
    expect(made).toEqual([{ path: '/d/cat21-wallet', mode: 0o700 }]);
  });

  it('stops when the socket directory belongs to another user, even with mode 0700', () => {
    const { deps } = fakeDeps({ '/d': { uid: OTHER_UID, mode: 0o40700, kind: 'dir' } });
    expect(ensureSocketDirectory('/d', deps)).toBe(
      'the socket directory /d belongs to uid 502, not to this user (uid 501)'
    );
  });

  it('stops when the socket directory is not mode 0700', () => {
    const { deps } = fakeDeps({ '/d': { uid: OWN_UID, mode: 0o40755, kind: 'dir' } });
    expect(ensureSocketDirectory('/d', deps)).toBe(
      'the socket directory /d has mode 755, it must be 700'
    );
  });

  it('stops when the socket directory is a symlink', () => {
    const { deps } = fakeDeps({ '/d': { uid: OWN_UID, mode: 0o120700, kind: 'link' } });
    expect(ensureSocketDirectory('/d', deps)).toBe('the socket directory /d is a symlink');
  });

  it('applies the same directory checks to the parent of CAT21_WALLET_SOCKET', async () => {
    const { deps } = fakeDeps({ '/elsewhere': { uid: OTHER_UID, mode: 0o40700, kind: 'dir' } });
    const served = await serveWalletSocket({
      path: '/elsewhere/agent.sock',
      deps,
      onMessage() {},
      log() {},
      onFatal() {},
    });
    expect(served).toEqual({
      error: 'the socket directory /elsewhere belongs to uid 502, not to this user (uid 501)',
    });
  });
});

describe('socket bridge: the socket file', () => {
  function fileDeps(facts: { uid: number; mode: number; link?: boolean; socket?: boolean }) {
    const deps: SocketFsDeps = {
      lstat: () => ({
        uid: facts.uid,
        mode: facts.mode,
        isSymbolicLink: facts.link ?? false,
        isDirectory: false,
        isSocket: facts.socket ?? true,
      }),
      mkdir() {},
      unlink() {},
      uid: OWN_UID,
    };
    return deps;
  }

  it('accepts a socket of this user with mode 0600', () => {
    expect(checkSocketFile('/d/s', fileDeps({ uid: OWN_UID, mode: 0o140600 }))).toBeNull();
  });

  it('refuses a socket of another user, even with mode 0600', () => {
    expect(checkSocketFile('/d/s', fileDeps({ uid: OTHER_UID, mode: 0o140600 }))).toBe(
      'the socket /d/s belongs to uid 502, not to this user (uid 501)'
    );
  });

  it('refuses a socket with a mode other than 0600', () => {
    expect(checkSocketFile('/d/s', fileDeps({ uid: OWN_UID, mode: 0o140666 }))).toBe(
      'the socket /d/s has mode 666, it must be 600'
    );
  });

  it('refuses a symlink and a file that is not a socket', () => {
    expect(checkSocketFile('/d/s', fileDeps({ uid: OWN_UID, mode: 0o120600, link: true }))).toBe(
      'the socket /d/s is a symlink'
    );
    expect(checkSocketFile('/d/s', fileDeps({ uid: OWN_UID, mode: 0o100600, socket: false }))).toBe(
      '/d/s is not a socket'
    );
  });

  it('reports a directory it cannot create as the reason it does not start', async () => {
    const deps: SocketFsDeps = {
      lstat: () => null,
      mkdir() {
        throw new Error('EACCES: permission denied');
      },
      unlink() {},
      uid: OWN_UID,
    };
    const served = await serveWalletSocket({
      path: '/nowhere/cat21-wallet/mcp.sock',
      deps,
      onMessage() {},
      log() {},
      onFatal() {},
    });
    expect(served).toEqual({
      error:
        'cannot prepare the socket directory /nowhere/cat21-wallet: Error: EACCES: permission denied',
    });
  });
});

describe('socket bridge: on the real file system', () => {
  let dir: string;
  let path: string;
  const servers: { close(): void }[] = [];
  const clients: Socket[] = [];

  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), 'c21-')), 'cat21-wallet');
    path = join(dir, 'mcp.sock');
  });

  afterEach(() => {
    for (const c of clients.splice(0)) c.destroy();
    for (const s of servers.splice(0)) s.close();
    rmSync(join(dir, '..'), { recursive: true, force: true });
  });

  async function serve(
    onMessage: (msg: unknown, reply: (m: unknown) => void) => void = () => {},
    deps: SocketFsDeps = nodeSocketFsDeps()
  ) {
    const unsafe: string[] = [];
    const served = await serveWalletSocket({
      path,
      deps,
      onMessage,
      log() {},
      onFatal: reason => unsafe.push(reason),
    });
    if ('error' in served) throw new Error(served.error);
    servers.push(served.server);
    return { unsafe };
  }

  function client(): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const c = connect(path);
      clients.push(c);
      c.once('connect', () => resolve(c));
      c.once('error', reject);
    });
  }

  function nextFrame(c: Socket): Promise<unknown> {
    const decoder = new NmhMessageDecoder();
    return new Promise(resolve => {
      c.on('data', chunk => {
        const [first] = decoder.feed(chunk);
        if (first !== undefined) resolve(first);
      });
    });
  }

  function closed(c: Socket): Promise<void> {
    return new Promise(resolve => c.once('close', () => resolve()));
  }

  it('creates the directory with mode 0700 and the socket file with mode 0600', async () => {
    await serve();
    expect(lstatSync(dir).mode & 0o777).toBe(0o700);
    expect(lstatSync(path).mode & 0o777).toBe(0o600);
  });

  it('forwards a message and its reply over the socket', async () => {
    await serve((msg, reply) => reply({ echo: msg }));
    const c = await client();
    const frame = nextFrame(c);
    c.write(encodeNmhMessage({ jsonrpc: '2.0', id: 1, method: 'ping' }));
    expect(await frame).toEqual({ echo: { jsonrpc: '2.0', id: 1, method: 'ping' } });
  });

  it('closes the connection and reports the place unsafe when the directory mode changed after start', async () => {
    const { unsafe } = await serve();
    chmodSync(dir, 0o755);
    const c = await client();
    await closed(c);
    expect(unsafe).toEqual([`the socket directory ${dir} has mode 755, it must be 700`]);
  });

  it('refuses a second MCP connection while one is open', async () => {
    await serve();
    await client();
    const second = await client();
    const frame = nextFrame(second);
    expect(await frame).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32000, message: ANOTHER_AGENT_CONNECTED },
    });
    await closed(second);
  });

  it('closes a connection that sends a frame over NMH_MAX_MESSAGE_BYTES', async () => {
    const seen: unknown[] = [];
    await serve(msg => seen.push(msg));
    const c = await client();
    const header = Buffer.alloc(4);
    header.writeUInt32LE(NMH_MAX_MESSAGE_BYTES + 1, 0);
    c.write(header);
    await closed(c);
    expect(seen).toEqual([]);
  });

  it('removes a leftover socket file only after a connect to it fails with ECONNREFUSED', async () => {
    // A host that died without cleaning up leaves its socket file behind.
    await import('node:fs').then(fs => fs.mkdirSync(dir, { mode: 0o700 }));
    const child = spawn(process.execPath, [
      '-e',
      `require('net').createServer().listen(${JSON.stringify(path)}, () => console.log('up'))`,
    ]);
    await new Promise<void>(resolve => child.stdout.once('data', () => resolve()));
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill('SIGKILL');
    await exited;
    expect(lstatSync(path).isSocket()).toBe(true);

    await serve((msg, reply) => reply(msg));
    const c = await client();
    const frame = nextFrame(c);
    c.write(encodeNmhMessage({ fresh: true }));
    expect(await frame).toEqual({ fresh: true });
  });

  it('closes the connection and reports the place unsafe when the socket file mode changed after start', async () => {
    const { unsafe } = await serve();
    chmodSync(path, 0o644);
    const c = await client();
    await closed(c);
    expect(unsafe).toEqual([`the socket ${path} has mode 644, it must be 600`]);
  });

  it('survives clients that connect and close at once while an agent is connected', async () => {
    await serve((msg, reply) => reply(msg));
    const agent = await client();
    for (let i = 0; i < 50; i++) {
      const c = await client();
      c.destroy();
    }
    const frame = nextFrame(agent);
    agent.write(encodeNmhMessage({ still: 'alive' }));
    expect(await frame).toEqual({ still: 'alive' });
  });

  it('refuses to start when something other than a socket sits at the socket path, and keeps it', async () => {
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(path, 'not a socket');
    const served = await serveWalletSocket({
      path,
      deps: nodeSocketFsDeps(),
      onMessage() {},
      log() {},
      onFatal() {},
    });
    expect(served).toEqual({ error: `${path} exists and is not a socket; it is left in place` });
    expect(existsSync(path)).toBe(true);
  });

  it('keeps a socket file that a live host still answers on, and does not start', async () => {
    await serve();
    const second = await serveWalletSocket({
      path,
      deps: nodeSocketFsDeps(),
      onMessage() {},
      log() {},
      onFatal() {},
    });
    expect(second).toEqual({
      error: `another wallet host already answers on ${path}; give each wallet its own CAT21_WALLET_SOCKET`,
    });
    const c = await client();
    expect(c.destroyed).toBe(false);
  });
});
