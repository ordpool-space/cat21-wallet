/**
 * MCP mode: the host an MCP client spawns. It reads the client's MCP messages
 * (newline-delimited JSON on stdin) and forwards every tool call over the
 * wallet socket to the host Chrome spawned for the extension, which answers it.
 *
 * The handshake (`initialize`, `ping`), the tool list and notifications are
 * answered here, so a client can start before the wallet runs. A tool call
 * without a reachable wallet is answered here too, by `local`, which reports
 * the wallet as not connected.
 *
 * When the socket closes with calls in flight, a mutating call gets
 * `result-unknown` (it may have reached the wallet, which can still carry it
 * out) and any other call an error.
 */
import {
  CAT21_MUTATING_TOOLS,
  McpJsonRpcResponse,
  NmhMessageDecoder,
  encodeNmhMessage,
} from './protocol.js';
import { ANOTHER_AGENT_CONNECTED } from './socket-bridge.js';

/** The part of a `net.Socket` the forwarder uses. */
interface SocketLike {
  write(data: Buffer): unknown;
  on(event: 'data', listener: (chunk: Buffer) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  destroy(): unknown;
}

interface McpForwarderArgs {
  connect(): Promise<SocketLike>;
  writeLine(message: unknown): void;
  local(message: unknown): Promise<McpJsonRpcResponse | null>;
  /** `CAT21_REQUIRE_NETWORK` of this agent run; sent first on every connection. */
  requireNetwork?: string;
  log(line: string): void;
}

/** Methods this process answers itself, with or without a wallet. */
const LOCAL_METHODS = new Set(['initialize', 'ping', 'tools/list']);

interface InFlight {
  id: number | string;
  mutatingTool: string | null;
}

function idKey(id: number | string): string {
  return `${typeof id}:${String(id)}`;
}

function readId(message: object): number | string | null {
  if (!('id' in message)) return null;
  const id = message.id;
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}

function readMethod(message: object): string | null {
  return 'method' in message && typeof message.method === 'string' ? message.method : null;
}

function readToolName(message: object): string | null {
  if (!('params' in message)) return null;
  const params = message.params;
  if (typeof params !== 'object' || params === null || !('name' in params)) return null;
  return typeof params.name === 'string' ? params.name : null;
}

export function createMcpForwarder(args: McpForwarderArgs) {
  let socket: SocketLike | null = null;
  let connecting: Promise<SocketLike | null> | null = null;
  const inFlight = new Map<string, InFlight>();

  let closing = false;

  /** Once the client is done, the wallet connection closes as soon as nothing waits on it. */
  function closeWhenIdle() {
    if (closing && inFlight.size === 0 && socket) socket.destroy();
  }

  /**
   * Answers every call in flight. `mayHaveReachedWallet`: the calls went out on
   * a connection that closed, so a mutating one gets `result-unknown`; when the
   * wallet refused the connection, it never read them and each gets an error.
   */
  function settleAll(message: string, mayHaveReachedWallet: boolean) {
    for (const [key, call] of inFlight) {
      inFlight.delete(key);
      if (call.mutatingTool && mayHaveReachedWallet) {
        args.writeLine({
          jsonrpc: '2.0',
          id: call.id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  value: {
                    reason: 'result-unknown',
                    detail: `${call.mutatingTool}: ${message} before the wallet's answer; the wallet may still carry it out. Check the wallet's transactions before trying again.`,
                  },
                }),
              },
            ],
          },
        });
      } else {
        args.writeLine({ jsonrpc: '2.0', id: call.id, error: { code: -32603, message } });
      }
    }
  }

  function attach(connected: SocketLike) {
    const decoder = new NmhMessageDecoder();
    connected.on('data', chunk => {
      let broken: Error | null = null;
      const frames = decoder.feed(chunk, err => {
        broken = err;
      });
      for (const frame of frames) {
        if (typeof frame !== 'object' || frame === null) continue;
        const id = readId(frame);
        if (id === null) {
          // The wallet host refused this connection (another agent holds it).
          if ('error' in frame) settleAll(ANOTHER_AGENT_CONNECTED, false);
          continue;
        }
        const key = idKey(id);
        if (!inFlight.has(key)) continue;
        inFlight.delete(key);
        args.writeLine(frame);
      }
      if (broken) {
        // A frame that cannot be read may have been an answer; closing the
        // connection answers every call still waiting instead of leaving it hang.
        args.log(`closing the wallet connection: ${String(broken)}`);
        connected.destroy();
        return;
      }
      closeWhenIdle();
    });
    connected.on('error', err => args.log(`wallet socket error: ${String(err)}`));
    connected.on('close', () => {
      if (socket === connected) socket = null;
      settleAll('the wallet connection closed', true);
    });
  }

  async function ensureSocket(): Promise<SocketLike | null> {
    if (socket) return socket;
    if (!connecting) {
      connecting = args
        .connect()
        .then(connected => {
          if (args.requireNetwork) {
            connected.write(
              encodeNmhMessage({ type: 'require-network', network: args.requireNetwork })
            );
          }
          attach(connected);
          socket = connected;
          return connected;
        })
        .catch(err => {
          args.log(`wallet not reachable: ${String(err)}`);
          return null;
        })
        .finally(() => {
          connecting = null;
        });
    }
    return connecting;
  }

  async function answerLocally(message: unknown) {
    const res = await args.local(message);
    if (res) args.writeLine(res);
  }

  async function forward(message: object, id: number | string) {
    const key = idKey(id);
    // JSON-RPC ids are unique among requests in flight; a second call under an
    // id still waiting would take the first call's answer as its own.
    if (inFlight.has(key)) {
      args.writeLine({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32600,
          message: `request id ${String(id)} is still waiting for the wallet; use a new id`,
        },
      });
      return;
    }
    const tool = readToolName(message);
    const mutatingTool = tool && CAT21_MUTATING_TOOLS.some(t => t === tool) ? tool : null;
    inFlight.set(key, { id, mutatingTool });
    const connected = await ensureSocket();
    if (!connected) {
      inFlight.delete(key);
      await answerLocally(message);
      return;
    }
    try {
      connected.write(encodeNmhMessage(message));
    } catch (err) {
      inFlight.delete(key);
      args.writeLine({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: `could not send to the wallet: ${String(err)}` },
      });
    }
  }

  return {
    handleLine(line: string) {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch (err) {
        args.log(`MCP parse error: ${String(err)}`);
        return;
      }
      if (typeof message !== 'object' || message === null) return;
      const id = readId(message);
      const method = readMethod(message);
      if (method === null) {
        // A response from the client: this server sends no requests, so it
        // answers nothing and nothing waits on it.
        args.log('dropping a client message without a method');
        return;
      }
      // Notifications get no answer; requests this process knows itself are
      // answered here.
      if (id === null || LOCAL_METHODS.has(method)) {
        void answerLocally(message).catch(err => args.log(`MCP handler error: ${String(err)}`));
        return;
      }
      void forward(message, id).catch(err => args.log(`forward error: ${String(err)}`));
    },
    /** The client closed its stdin: no more calls come. */
    end() {
      closing = true;
      closeWhenIdle();
    },
  };
}
