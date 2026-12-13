#!/usr/bin/env node
/**
 * CAT-21 wallet Native Messaging Host.
 *
 * One binary, two modes:
 *
 *   - NMH mode (default): Chrome spawns it when the extension calls
 *     `chrome.runtime.connectNative('space.cat21.wallet')`. stdin and stdout
 *     carry Chrome's length-prefixed JSON frames to and from the extension.
 *     It also listens on the wallet socket (`socket-bridge.ts`) for one MCP
 *     client, and answers that client's MCP messages.
 *   - MCP mode (`MCP_STDIN_DIRECT=1`): an MCP client (Claude Desktop, Cursor,
 *     a script) spawns it. stdin and stdout carry newline-delimited MCP
 *     JSON-RPC; every tool call is forwarded over the wallet socket to the NMH
 *     mode host (`mcp-forwarder.ts`). Without a reachable wallet it answers on
 *     its own: the handshake and the tool list work, the tools report that the
 *     wallet is not connected.
 *
 * The extension is connected once it sent a `hello` with our
 * `NMH_PROTOCOL_VERSION` and its Bitcoin network. That network serves only
 * the `CAT21_REQUIRE_NETWORK` guard for agent runs; policy and signing take the
 * network from the wallet's own state in the extension.
 *
 * Auth: the NMH manifest pins our extension ID, so only Chrome running the
 * CAT-21 wallet extension spawns the NMH side. The socket is reachable only by
 * the same OS user (`socket-bridge.ts`).
 */
/* eslint-disable @typescript-eslint/no-explicit-any, no-console */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { createMcpForwarder } from './mcp-forwarder.js';
import {
  CAT21_MCP_TOOLS,
  CAT21_MUTATING_TOOLS,
  CAT21_PROBE_TOOLS,
  Cat21MutatingTool,
  Cat21ProbeTool,
  HELLO_NETWORKS,
  HelloNetwork,
  MCP_PROTOCOL_VERSION,
  McpJsonRpcRequest,
  McpJsonRpcResponse,
  NMH_PROTOCOL_VERSION,
  NmhMessageDecoder,
  encodeNmhMessage,
} from './protocol.js';
import {
  connectWalletSocket,
  nodeSocketFsDeps,
  resolveWalletSocketPath,
  serveWalletSocket,
} from './socket-bridge.js';

const SERVER_INFO = { name: 'cat21-wallet', version: String(NMH_PROTOCOL_VERSION) };

const MCP_MODE = process.env.MCP_STDIN_DIRECT === '1';

const decoder = new NmhMessageDecoder();
let extensionConnected = false;
/** The network the extension named in its last accepted `hello`. */
let helloNetwork: HelloNetwork | null = null;

type PendingTool = Cat21MutatingTool | Cat21ProbeTool;

/**
 * Calls waiting for the extension's answer, keyed by correlation id (the MCP
 * request id as a string). The extension replies with
 * `{ type: '<tool>:result', id, payload }`; only the pending tool's own answer
 * settles a call. Stale entries are cleared by the timeout below.
 */
const pendingCalls = new Map<
  string,
  { name: PendingTool; resolve: (payload: unknown) => void; timer: NodeJS.Timeout }
>();

/**
 * Ids of mutating calls that timed out and whose answer has not arrived. The
 * wallet can still answer one of them, and a new call under the same id would
 * take that late answer as its own, so the id stays taken until the late
 * answer is in or the connection closes.
 */
const awaitingLateAnswer = new Set<string>();

/**
 * Per-call ceiling for a round-trip to the extension. The wallet may pop a
 * confirmation dialog before signing (manual mode), so the user has to click
 * in time. 60 s default; override with CAT21_MCP_TIMEOUT_MS.
 */
const MUTATION_TIMEOUT_MS = (() => {
  const raw = process.env.CAT21_MCP_TIMEOUT_MS;
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 60_000;
})();

/* ------------------------------ NMH side ------------------------------ */

/**
 * Set by the NMH-mode entry point: what to do once the extension is gone for
 * good. A host that kept running would keep the wallet socket, and the next
 * host Chrome starts would find it taken.
 */
let onExtensionGone: (() => void) | null = null;
/** The extension went away before the entry point set `onExtensionGone`. */
let extensionLeft = false;

function extensionGone() {
  handleExtensionDisconnect();
  extensionLeft = true;
  onExtensionGone?.();
}

if (!MCP_MODE) {
  process.stdin.on('data', (chunk: Buffer) => {
    const messages = decoder.feed(chunk, err => log(`NMH decode error: ${String(err)}`));
    for (const msg of messages) {
      handleExtensionMessage(msg);
    }
  });

  // Chrome closes the host's stdin when the extension's port goes away.
  process.stdin.on('end', extensionGone);
  process.stdin.on('close', extensionGone);

  // A write to a closed pipe fails as an asynchronous 'error' event, never as a
  // throw from write(), and an unhandled 'error' event ends the process.
  process.stdout.on('error', (err: Error) => {
    log(`stdout error: ${String(err)}`);
    extensionGone();
  });
}

/**
 * The extension is gone. Every mutating call in flight was sent, so the wallet
 * may still carry it out: each gets `result-unknown` now instead of after its
 * timeout. A probe in flight gets an error. Later calls get "extension not
 * connected".
 */
function handleExtensionDisconnect() {
  extensionConnected = false;
  helloNetwork = null;
  awaitingLateAnswer.clear();
  for (const [corrId, pending] of pendingCalls) {
    clearTimeout(pending.timer);
    pendingCalls.delete(corrId);
    pending.resolve(
      isMutatingTool(pending.name)
        ? resultUnknown(`${pending.name}: the connection closed before the wallet's answer`)
        : probeFailure(`${pending.name}: the connection closed before the wallet's answer`)
    );
  }
}

function sendToExtension(message: unknown) {
  process.stdout.write(encodeNmhMessage(message));
}

function isMutatingTool(name: string): name is Cat21MutatingTool {
  return CAT21_MUTATING_TOOLS.some(t => t === name);
}

function isProbeTool(name: string): name is Cat21ProbeTool {
  return CAT21_PROBE_TOOLS.some(t => t === name);
}

function isHelloNetwork(value: unknown): value is HelloNetwork {
  return HELLO_NETWORKS.some(n => n === value);
}

/**
 * A `hello` connects the extension only with our protocol version and a known
 * network. Anything else leaves it disconnected, with the reason in the `ack`.
 */
function handleHello(payload: unknown) {
  const p = typeof payload === 'object' && payload !== null ? payload : {};
  const version = 'protocolVersion' in p ? p.protocolVersion : undefined;
  const network = 'network' in p ? p.network : undefined;
  if (version !== NMH_PROTOCOL_VERSION) {
    handleExtensionDisconnect();
    const reason = `the extension speaks protocol ${String(version)}, this host speaks ${NMH_PROTOCOL_VERSION}; install the host from the same release as the extension`;
    log(`hello refused: ${reason}`);
    sendToExtension({ type: 'ack', payload: { ok: false, reason } });
    return;
  }
  if (!isHelloNetwork(network)) {
    handleExtensionDisconnect();
    const reason = `unknown network ${String(network)}`;
    log(`hello refused: ${reason}`);
    sendToExtension({ type: 'ack', payload: { ok: false, reason } });
    return;
  }
  extensionConnected = true;
  helloNetwork = network;
  sendToExtension({ type: 'ack', payload: { ok: true, protocolVersion: NMH_PROTOCOL_VERSION } });
}

function handleExtensionMessage(msg: unknown) {
  if (typeof msg !== 'object' || msg === null) return;
  const m = msg as { type?: string; id?: string; payload?: unknown };
  if (!m.type) return;
  if (m.type === 'hello') {
    handleHello(m.payload);
    return;
  }
  if (!extensionConnected) return;
  // A reply: '<tool>:result' with the id we sent. Only the pending tool's own
  // answer settles it, so a reply for another tool under the same id is not
  // taken for this one.
  if (typeof m.id === 'string' && m.type.endsWith(':result')) {
    const tool = m.type.slice(0, -':result'.length);
    const pending = pendingCalls.get(m.id);
    if (pending && pending.name === tool) {
      clearTimeout(pending.timer);
      pendingCalls.delete(m.id);
      pending.resolve(m.payload);
      return;
    }
    // A mutating tool's reply after the host stopped waiting: the agent was
    // told `result-unknown`, and this is the outcome it was told to check for.
    if (isMutatingTool(tool)) {
      awaitingLateAnswer.delete(m.id);
      log(`late result for ${tool} id=${m.id}: ${JSON.stringify(m.payload)}`);
      return;
    }
    // A probe reply nobody waits for answers nothing.
  }
}

/* ------------------------------ MCP side ------------------------------ */

/** Per connection: what the MCP side asked for when it connected. */
interface McpContext {
  /** `CAT21_REQUIRE_NETWORK` of the agent run, if any. */
  requireNetwork?: string;
}

/**
 * One MCP message, request or notification. A notification (no `id`) gets no
 * answer (`basic/index.md`: "The receiver MUST NOT send a response").
 */
async function handleMcpMessage(
  msg: unknown,
  ctx: McpContext = {}
): Promise<McpJsonRpcResponse | null> {
  if (!isMcpRequest(msg)) return null;
  return handleMcpRequest(msg, ctx);
}

/** A JSON-RPC request: a method and a string or integer id. Anything else gets no answer. */
function isMcpRequest(msg: unknown): msg is McpJsonRpcRequest {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'method' in msg &&
    typeof msg.method === 'string' &&
    'id' in msg &&
    (typeof msg.id === 'string' || typeof msg.id === 'number')
  );
}

async function handleMcpRequest(
  req: McpJsonRpcRequest,
  ctx: McpContext = {}
): Promise<McpJsonRpcResponse> {
  if (req.method === 'initialize') {
    // This host speaks one revision; it answers with it whatever the client
    // asked for, and a client that cannot speak it disconnects
    // (2025-11-25 `lifecycle.md`, Version Negotiation).
    return {
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    };
  }
  if (req.method === 'ping') {
    return { jsonrpc: '2.0', id: req.id, result: {} };
  }
  if (req.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id: req.id,
      result: { tools: CAT21_MCP_TOOLS },
    };
  }
  if (req.method === 'tools/call') {
    const name = req.params?.name as string | undefined;
    if (!name) {
      return jsonRpcError(req.id, -32602, 'tools/call missing name');
    }
    const guard = networkGuard(ctx);
    if (guard) return jsonRpcError(req.id, -32603, guard);
    return handleToolCall(req.id, name, (req.params?.arguments ?? {}) as Record<string, unknown>);
  }
  return jsonRpcError(req.id, -32601, `unknown method ${req.method}`);
}

/**
 * An agent run started with `CAT21_REQUIRE_NETWORK` reaches the wallet only
 * while the extension's `hello` named that network.
 */
function networkGuard(ctx: McpContext): string | null {
  if (!ctx.requireNetwork) return null;
  if (helloNetwork === ctx.requireNetwork) return null;
  return `this agent run requires the wallet on ${ctx.requireNetwork}; the wallet is on ${
    helloNetwork ?? 'no known network (not connected)'
  }`;
}

async function handleToolCall(
  id: number | string,
  name: string,
  args: Record<string, unknown>
): Promise<McpJsonRpcResponse> {
  if (name === 'wallet_status') {
    // Without the extension the host answers itself; with it, the wallet does.
    if (!extensionConnected) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                connected: false,
                next: 'The wallet extension is not connected: open Chrome with the CAT-21 wallet, then call wallet_status again.',
              }),
            },
          ],
        },
      };
    }
    return handleProbeCall(id, name);
  }
  if (name === 'fee_rates') {
    if (!extensionConnected) {
      return jsonRpcError(id, -32603, 'extension not connected');
    }
    return handleProbeCall(id, name);
  }
  if (name === 'list_cats') {
    // Never [] while disconnected: an empty list reads as "no cats".
    if (!extensionConnected) {
      return jsonRpcError(
        id,
        -32603,
        'extension not connected: open Chrome with the CAT-21 wallet, then call list_cats again'
      );
    }
    return handleProbeCall(id, name);
  }
  if (name === 'cat21_ord_status') {
    if (!extensionConnected) {
      return jsonRpcError(id, -32603, 'extension not connected');
    }
    return handleProbeCall(id, name);
  }
  if (isMutatingTool(name)) {
    return handleMutatingToolCall(id, name, args);
  }
  return jsonRpcError(id, -32601, `unknown tool ${name}`);
}

/** The id is taken while its call waits for the wallet or a late answer. */
function idInUse(corrId: string): boolean {
  return pendingCalls.has(corrId) || awaitingLateAnswer.has(corrId);
}

function idInUseError(id: number | string, corrId: string): McpJsonRpcResponse {
  return jsonRpcError(
    id,
    -32600,
    `request id ${corrId} is still waiting for the wallet; use a new id`
  );
}

/**
 * Sends `{ id, type, payload? }` to the extension and waits for its
 * `<type>:result` under the same id. Resolves with `onTimeout()` when the
 * answer does not come in time. Rejects when the request never left the host.
 */
function roundTrip(
  corrId: string,
  name: PendingTool,
  payload: unknown,
  onTimeout: () => unknown
): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCalls.delete(corrId);
      if (isMutatingTool(name)) awaitingLateAnswer.add(corrId);
      resolve(onTimeout());
    }, MUTATION_TIMEOUT_MS);
    pendingCalls.set(corrId, { name, resolve, timer });
    try {
      sendToExtension(
        payload === undefined ? { id: corrId, type: name } : { id: corrId, type: name, payload }
      );
    } catch (err) {
      clearTimeout(timer);
      pendingCalls.delete(corrId);
      reject(err);
    }
  });
}

/**
 * A read-only probe: the answer is the extension's reply to THIS call. The
 * correlation id goes to the extension as a string, so an integer MCP id works
 * like a string one.
 */
async function handleProbeCall(
  id: number | string,
  name: Cat21ProbeTool
): Promise<McpJsonRpcResponse> {
  const corrId = String(id);
  if (idInUse(corrId)) return idInUseError(id, corrId);
  let payload: unknown;
  try {
    payload = await roundTrip(corrId, name, undefined, () =>
      probeFailure(`${name} timed out after ${MUTATION_TIMEOUT_MS}ms: the wallet did not answer`)
    );
  } catch (err) {
    return jsonRpcError(id, -32603, `${name}: ${String(err)}`);
  }
  if (isProbeFailure(payload)) return jsonRpcError(id, -32603, payload.probeFailure);
  return {
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
  };
}

/**
 * Translate a cat21_* MCP tool call into an NMH message for the extension,
 * await the typed Cat21RpcResult, and surface it back to the MCP client.
 *
 * The extension's popup relay (`attachNativeHostToPopupRelay`) runs the
 * typed intent through Cat21RpcService in the popup (Path 3, mcp-nmh
 * transport, autonomous mode honored) and replies with `{ type:
 * '<tool>:result', id, payload: Cat21RpcResult }`.
 */
async function handleMutatingToolCall(
  id: number | string,
  name: Cat21MutatingTool,
  args: Record<string, unknown>
): Promise<McpJsonRpcResponse> {
  if (!extensionConnected) {
    return jsonRpcError(id, -32603, 'extension not connected');
  }

  // Correlation id is always a string on the wire (NMH JSON.parse round-
  // trips numbers as numbers, but the pendingCalls key uses string).
  const corrId = String(id);

  // JSON-RPC ids are unique among requests in flight. The wallet's answer
  // carries only the id, so a reused one would settle the wrong call.
  if (idInUse(corrId)) return idInUseError(id, corrId);

  // A timeout is not a failure: the request is out, and the wallet's popup can
  // still sign and broadcast it after the host stopped waiting. The agent gets
  // `result-unknown` so it checks before retrying, never a failure it would
  // retry into a second mint, transfer or bid. A request that never left the
  // host (it cannot be encoded, over Chrome's message ceiling) is a failure,
  // `broadcast-failed`.
  const rpcResult = await roundTrip(corrId, name, args, () =>
    resultUnknown(`${name} timed out after ${MUTATION_TIMEOUT_MS}ms`)
  ).catch(err => ({ ok: false, value: { reason: 'broadcast-failed', detail: String(err) } }));

  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text: JSON.stringify(rpcResult) }],
    },
  };
}

/** The request is out and its answer did not come: the agent checks before retrying. */
function resultUnknown(cause: string) {
  return {
    ok: false,
    value: {
      reason: 'result-unknown',
      detail: `${cause}; the wallet may still carry it out. Check the wallet's transactions before trying again.`,
    },
  };
}

/** A probe that got no answer: carried through `roundTrip` and turned into an error. */
function probeFailure(cause: string) {
  return { probeFailure: cause };
}

function isProbeFailure(value: unknown): value is { probeFailure: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'probeFailure' in value &&
    typeof value.probeFailure === 'string'
  );
}

function jsonRpcError(id: number | string, code: number, message: string): McpJsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function log(line: string) {
  // stderr because stdout is reserved for NMH/MCP wire traffic.
  process.stderr.write(`[cat21-wallet-mcp-host] ${line}\n`);
}

/* ------------------------------ Entrypoint ------------------------------ */

function socketPathOrExit(): string {
  const resolved = resolveWalletSocketPath(process.env, process.platform, homedir());
  if ('error' in resolved) {
    log(resolved.error);
    process.exit(1);
  }
  return resolved.path;
}

/** Control frame the MCP side sends first: its agent run's network requirement. */
function isRequireNetworkFrame(msg: unknown): msg is { type: 'require-network'; network: string } {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'type' in msg &&
    msg.type === 'require-network' &&
    'network' in msg &&
    typeof msg.network === 'string'
  );
}

async function startNmhMode() {
  const path = socketPathOrExit();
  let ctx: McpContext = {};
  const served = await serveWalletSocket({
    path,
    deps: nodeSocketFsDeps(),
    onMessage(message, reply) {
      if (isRequireNetworkFrame(message)) {
        ctx = { requireNetwork: message.network };
        return;
      }
      void handleMcpMessage(message, ctx).then(
        res => {
          if (!res) return;
          const failed = reply(res);
          if (failed) {
            reply(jsonRpcError(res.id, -32603, `the wallet's answer could not be sent: ${failed}`));
          }
        },
        err => log(`MCP handler error: ${String(err)}`)
      );
    },
    onDisconnect() {
      ctx = {};
    },
    log,
    onFatal(reason) {
      log(`stopping: ${reason}`);
      process.exit(1);
    },
  });
  if ('error' in served) {
    log(`stopping: ${served.error}`);
    process.exit(1);
  }
  const { server } = served;
  let stopping = false;
  onExtensionGone = () => {
    if (stopping) return;
    stopping = true;
    server.close();
    removeSocketFile(path);
    log('the extension is gone; stopping');
    process.exit(0);
  };
  log(`NMH mode active, MCP clients connect on ${path}`);
  // stdin may have closed while the socket was being prepared.
  if (extensionLeft) onExtensionGone();
}

function startMcpMode() {
  const path = socketPathOrExit();
  const forwarder = createMcpForwarder({
    connect: () => connectWalletSocket(path),
    writeLine: message => process.stdout.write(`${JSON.stringify(message)}\n`),
    local: message => handleMcpMessage(message),
    requireNetwork: process.env.CAT21_REQUIRE_NETWORK || undefined,
    log,
  });
  process.stdout.on('error', (err: Error) => {
    log(`stdout error: ${String(err)}`);
    process.exit(1);
  });
  let buffer = '';
  process.stdin.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      forwarder.handleLine(line);
    }
  });
  // "Servers SHOULD exit promptly when their standard input is closed"
  // (stdio.md): a last line without a newline still counts, the calls in flight
  // are answered, then the wallet connection closes and the process ends.
  process.stdin.on('end', () => {
    if (buffer.trim()) forwarder.handleLine(buffer);
    buffer = '';
    forwarder.end();
  });
  log(`MCP mode active, forwarding to ${path}`);
}

function isEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

/** Removes the socket this host served, if it is still there. */
function removeSocketFile(path: string) {
  const deps = nodeSocketFsDeps();
  if (deps.lstat(path) !== null) deps.unlink(path);
}

if (isEntrypoint()) {
  if (MCP_MODE) startMcpMode();
  else
    startNmhMode().catch(err => {
      log(`stopping: ${String(err)}`);
      process.exit(1);
    });
}

export { handleMcpRequest, handleMcpMessage, handleExtensionMessage };
