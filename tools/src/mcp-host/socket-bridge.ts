/**
 * The Unix domain socket that links the two host processes: the one Chrome
 * spawns for the extension (NMH mode) listens, the one an MCP client spawns
 * (MCP mode) connects and forwards the client's MCP messages.
 *
 * Who may connect is decided by the file system: the socket lives in a
 * directory only the current user can enter (0700), and the socket file is
 * 0600. macOS and the BSDs do not check a socket file's mode on connect, so the
 * directory is what protects it. The directory is checked before listening,
 * the socket file right after binding, and both again on every accepted
 * connection; any deviation closes the connection and stops the host. Node exposes no peer credentials on a Unix socket, so this check stands
 * in for a peer uid check.
 *
 * Frames on the socket use the NMH framing of `protocol.ts` (4-byte length,
 * then JSON), capped at `NMH_MAX_MESSAGE_BYTES`.
 */
import { lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { type Server, type Socket, connect, createServer } from 'node:net';
import { dirname, join } from 'node:path';

import { NmhMessageDecoder, encodeNmhMessage } from './protocol.js';

/** What the directory and file checks read from the file system. */
interface PathFacts {
  uid: number;
  mode: number;
  isSymbolicLink: boolean;
  isDirectory: boolean;
  isSocket: boolean;
}

export interface SocketFsDeps {
  /** The facts of `path` without following a symlink, or `null` when it does not exist. */
  lstat(path: string): PathFacts | null;
  mkdir(path: string, mode: number): void;
  unlink(path: string): void;
  /** The uid of this process. */
  uid: number;
}

const DIRECTORY_MODE = 0o700;
const SOCKET_FILE_MODE = 0o600;
/**
 * Applied while binding, so the socket file is created with mode 0600 and never
 * exists with wider rights (a socket is created as 0777 minus the umask).
 */
const BIND_UMASK = 0o177;

const SOCKET_DIRECTORY_NAME = 'cat21-wallet';
const SOCKET_FILE_NAME = 'mcp.sock';

/** Sent to a second MCP connection before it is closed. */
export const ANOTHER_AGENT_CONNECTED = 'another agent is connected to this wallet';

/**
 * Where the socket lives: `CAT21_WALLET_SOCKET` if set; otherwise a directory
 * per user (`~/Library/Application Support/cat21-wallet/` on macOS,
 * `$XDG_RUNTIME_DIR/cat21-wallet/` on Linux). Without `XDG_RUNTIME_DIR` there is
 * no per-user runtime directory, and `/tmp` is shared, so the host stops.
 */
export function resolveWalletSocketPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  home: string
): { path: string } | { error: string } {
  const configured = env.CAT21_WALLET_SOCKET;
  if (configured) return { path: configured };
  if (platform === 'darwin') {
    return {
      path: join(home, 'Library', 'Application Support', SOCKET_DIRECTORY_NAME, SOCKET_FILE_NAME),
    };
  }
  if (platform === 'linux') {
    const runtime = env.XDG_RUNTIME_DIR;
    if (!runtime) {
      return {
        error:
          'XDG_RUNTIME_DIR is not set, so there is no private directory for the wallet socket. ' +
          'Set XDG_RUNTIME_DIR or CAT21_WALLET_SOCKET to a path in a directory only you can enter.',
      };
    }
    return { path: join(runtime, SOCKET_DIRECTORY_NAME, SOCKET_FILE_NAME) };
  }
  return {
    error: `the wallet host supports macOS and Linux; ${platform} is not supported`,
  };
}

function modeBits(mode: number): number {
  return mode & 0o777;
}

function octal(mode: number): string {
  return modeBits(mode).toString(8).padStart(3, '0');
}

/**
 * Checks the socket directory and creates it with 0700 when it is missing. It
 * must belong to this user, have mode 0700 and not be a symlink. Returns the
 * reason it is unsafe, or `null`.
 */
export function ensureSocketDirectory(directory: string, deps: SocketFsDeps): string | null {
  const facts = deps.lstat(directory);
  if (facts === null) {
    deps.mkdir(directory, DIRECTORY_MODE);
    return checkSocketDirectory(directory, deps);
  }
  return checkSocketDirectory(directory, deps);
}

function checkSocketDirectory(directory: string, deps: SocketFsDeps): string | null {
  const facts = deps.lstat(directory);
  if (facts === null) return `the socket directory ${directory} does not exist`;
  if (facts.isSymbolicLink) return `the socket directory ${directory} is a symlink`;
  if (!facts.isDirectory) return `${directory} is not a directory`;
  if (facts.uid !== deps.uid) {
    return `the socket directory ${directory} belongs to uid ${facts.uid}, not to this user (uid ${deps.uid})`;
  }
  if (modeBits(facts.mode) !== DIRECTORY_MODE) {
    return `the socket directory ${directory} has mode ${octal(facts.mode)}, it must be 700`;
  }
  return null;
}

export function checkSocketFile(path: string, deps: SocketFsDeps): string | null {
  const facts = deps.lstat(path);
  if (facts === null) return `the socket ${path} does not exist`;
  if (facts.isSymbolicLink) return `the socket ${path} is a symlink`;
  if (!facts.isSocket) return `${path} is not a socket`;
  if (facts.uid !== deps.uid) {
    return `the socket ${path} belongs to uid ${facts.uid}, not to this user (uid ${deps.uid})`;
  }
  if (modeBits(facts.mode) !== SOCKET_FILE_MODE) {
    return `the socket ${path} has mode ${octal(facts.mode)}, it must be 600`;
  }
  return null;
}

/** The directory and file checks together, as run on every accepted connection. */
function checkSocketPlace(path: string, deps: SocketFsDeps): string | null {
  return checkSocketDirectory(dirname(path), deps) ?? checkSocketFile(path, deps);
}

/** The real file system, for production. */
export function nodeSocketFsDeps(): SocketFsDeps {
  return {
    lstat(path) {
      try {
        const s = lstatSync(path);
        return {
          uid: s.uid,
          mode: s.mode,
          isSymbolicLink: s.isSymbolicLink(),
          isDirectory: s.isDirectory(),
          isSocket: s.isSocket(),
        };
      } catch (err) {
        if (isErrnoCode(err, 'ENOENT')) return null;
        throw err;
      }
    },
    mkdir(path, mode) {
      mkdirSync(path, { mode });
    },
    unlink(path) {
      unlinkSync(path);
    },
    uid: process.getuid ? process.getuid() : -1,
  };
}

function isErrnoCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === code;
}

/**
 * A leftover socket file from a host that ended without cleaning up. It is
 * removed only when a connect to it is refused; a host that still answers on it
 * keeps it, and this host stops instead of taking it over.
 */
async function clearLeftoverSocket(path: string, deps: SocketFsDeps): Promise<string | null> {
  const facts = deps.lstat(path);
  if (facts === null) return null;
  if (!facts.isSocket) return `${path} exists and is not a socket; it is left in place`;
  const outcome = await new Promise<'refused' | 'answered' | string>(resolve => {
    const probe = connect(path);
    probe.once('connect', () => {
      probe.destroy();
      resolve('answered');
    });
    probe.once('error', err => {
      resolve(isErrnoCode(err, 'ECONNREFUSED') ? 'refused' : String(err));
    });
  });
  if (outcome === 'refused') {
    deps.unlink(path);
    return null;
  }
  if (outcome === 'answered') {
    return `another wallet host already answers on ${path}; give each wallet its own CAT21_WALLET_SOCKET`;
  }
  return `the socket ${path} exists and cannot be checked: ${outcome}`;
}

interface ServeWalletSocketArgs {
  path: string;
  deps: SocketFsDeps;
  /**
   * One message from the connected MCP side. `reply` writes a frame back on
   * the same connection and returns why it could not (the frame cannot be
   * encoded, over `NMH_MAX_MESSAGE_BYTES`), or `null`. Once the connection is
   * closed it writes nothing and returns `null`.
   */
  onMessage(message: unknown, reply: (message: unknown) => string | null): void;
  /** The connected MCP side went away. */
  onDisconnect?(): void;
  log(line: string): void;
  /** The socket place failed a check after start, or the server failed: the host must stop. */
  onFatal(reason: string): void;
}

/**
 * Listens on the wallet socket for one MCP connection at a time. Resolves with
 * the server once it listens, or with the reason it may not.
 */
export async function serveWalletSocket(
  args: ServeWalletSocketArgs
): Promise<{ server: Server } | { error: string }> {
  const directory = dirname(args.path);
  let prepared: string | null;
  try {
    prepared =
      ensureSocketDirectory(directory, args.deps) ??
      (await clearLeftoverSocket(args.path, args.deps));
  } catch (err) {
    return { error: `cannot prepare the socket directory ${directory}: ${String(err)}` };
  }
  if (prepared) return { error: prepared };

  let active: Socket | null = null;
  const server = createServer(connection => {
    // Before anything is written: a client that is already gone turns the
    // write into an 'error' event, which without a listener ends the process.
    connection.on('error', err => args.log(`MCP connection error: ${String(err)}`));
    let unsafe: string | null;
    try {
      unsafe = checkSocketPlace(args.path, args.deps);
    } catch (err) {
      unsafe = `cannot check the socket place: ${String(err)}`;
    }
    if (unsafe) {
      connection.destroy();
      args.onFatal(unsafe);
      return;
    }
    if (active !== null) {
      connection.end(
        encodeNmhMessage({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: ANOTHER_AGENT_CONNECTED },
        })
      );
      return;
    }
    active = connection;
    const decoder = new NmhMessageDecoder();
    const reply = (message: unknown): string | null => {
      if (connection.destroyed || connection.writableEnded) return null;
      let frame: Buffer;
      try {
        frame = encodeNmhMessage(message);
      } catch (err) {
        return String(err);
      }
      connection.write(frame);
      return null;
    };
    connection.on('data', chunk => {
      let broken: Error | null = null;
      const messages = decoder.feed(chunk, err => {
        broken = err;
      });
      if (broken) {
        args.log(`closing the MCP connection: ${String(broken)}`);
        connection.destroy();
        return;
      }
      for (const message of messages) args.onMessage(message, reply);
    });
    connection.on('close', () => {
      if (active === connection) active = null;
      args.onDisconnect?.();
    });
  });

  const listened = await new Promise<string | null>(resolve => {
    server.once('error', err => resolve(String(err)));
    const previousUmask = process.umask(BIND_UMASK);
    try {
      server.listen(args.path, () => resolve(null));
    } finally {
      process.umask(previousUmask);
    }
  });
  if (listened) return { error: `cannot listen on ${args.path}: ${listened}` };
  server.on('error', err => args.onFatal(`the wallet socket failed: ${String(err)}`));

  const placeError = checkSocketPlace(args.path, args.deps);
  if (placeError) {
    server.close();
    return { error: placeError };
  }
  return { server };
}

/** Connects the MCP-mode host to the wallet socket. */
export function connectWalletSocket(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    socket.once('connect', () => {
      socket.removeListener('error', reject);
      resolve(socket);
    });
    socket.once('error', reject);
  });
}
