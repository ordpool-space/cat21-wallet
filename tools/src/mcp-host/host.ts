#!/usr/bin/env node
/**
 * CAT-21 wallet Native Messaging Host.
 *
 * Chrome spawns this binary when the extension calls
 * `chrome.runtime.connectNative('space.cat21.wallet')`. Chrome writes
 * length-prefixed JSON over our stdin and reads the same framing on stdout.
 *
 * MCP clients (Claude Desktop, Cursor, custom) connect to *this same binary*
 * over stdio using MCP JSON-RPC. We multiplex: one side is the extension
 * (NMH framing), the other side is the MCP client (JSON-RPC).
 *
 * The tool surface (CAT21_MCP_TOOLS in protocol.ts) holds read-only probes
 * and the mutating cat21_* actions; a mutating call is forwarded to the
 * extension and answered with a whole Cat21RpcResult.
 *
 * The two sides are not connected yet (bridge pending): Chrome spawns its own
 * instance with stdin/stdout to the extension, an MCP client runs another one
 * (MCP_STDIN_DIRECT=1), and the extension never sends `hello`. So an agent
 * cannot reach the wallet through this host end to end today.
 *
 * Auth: the NMH manifest pins our extension ID, so only Chrome processes
 * running the CAT-21 wallet extension can connect over NMH. Any other
 * spawned instance is treated as a pure MCP server (no extension peer):
 * `list_cats` answers `[]`, `cat21_ord_status` and the mutating tools answer
 * "extension not connected".
 */
/* eslint-disable @typescript-eslint/no-explicit-any, no-console */

import {
  CAT21_MCP_TOOLS,
  CAT21_MUTATING_TOOLS,
  Cat21MutatingTool,
  McpJsonRpcRequest,
  McpJsonRpcResponse,
  NmhMessageDecoder,
  encodeNmhMessage,
} from './protocol.js';

const decoder = new NmhMessageDecoder();
/** Most-recent payloads pushed by the extension, keyed by message type. */
const extensionState = new Map<string, unknown>();
let extensionConnected = false;

/**
 * Pending mutating-tool requests, keyed by correlation id. The host writes
 * an NMH message with `id` matching the MCP request id; the extension
 * replies with `{ type: '<tool>:result', id, payload: Cat21RpcResult }`
 * and we resolve the pending promise. Stale entries are cleared by the
 * timeout below.
 */
const pendingMutations = new Map<
  string,
  { name: Cat21MutatingTool; resolve: (payload: unknown) => void; timer: NodeJS.Timeout }
>();

/**
 * Ids of mutating calls that timed out and whose answer has not arrived. The
 * wallet can still answer one of them, and a new call under the same id would
 * take that late answer as its own, so the id stays taken until the late
 * answer is in or the connection closes.
 */
const awaitingLateAnswer = new Set<string>();

/**
 * Per-call ceiling for mutating-tool round-trips. The wallet may pop a
 * confirmation dialog before signing (manual mode), so the user has to
 * click in time. 60 s default; override with CAT21_MCP_TIMEOUT_MS.
 */
const MUTATION_TIMEOUT_MS = (() => {
  const raw = process.env.CAT21_MCP_TIMEOUT_MS;
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 60_000;
})();

/* ------------------------------ NMH side ------------------------------ */

process.stdin.on('data', (chunk: Buffer) => {
  try {
    const messages = decoder.feed(chunk);
    for (const msg of messages) {
      handleExtensionMessage(msg);
    }
  } catch (err) {
    log(`NMH decode error: ${String(err)}`);
  }
});

// Chrome closes the host's stdin when the extension's port goes away.
process.stdin.on('end', handleExtensionDisconnect);
process.stdin.on('close', handleExtensionDisconnect);

// A write to a closed pipe fails as an asynchronous 'error' event, never as a
// throw from write(), and an unhandled 'error' event ends the process.
process.stdout.on('error', (err: Error) => {
  log(`stdout error: ${String(err)}`);
  handleExtensionDisconnect();
});

/**
 * The extension is gone. Every mutating call in flight was sent, so the wallet
 * may still carry it out: each gets `result-unknown` now instead of after its
 * timeout. Later calls get "extension not connected".
 */
function handleExtensionDisconnect() {
  extensionConnected = false;
  awaitingLateAnswer.clear();
  for (const [corrId, pending] of pendingMutations) {
    clearTimeout(pending.timer);
    pendingMutations.delete(corrId);
    pending.resolve(
      resultUnknown(`${pending.name}: the connection closed before the wallet's answer`)
    );
  }
}

function sendToExtension(message: unknown) {
  process.stdout.write(encodeNmhMessage(message));
}

function handleExtensionMessage(msg: unknown) {
  if (typeof msg !== 'object' || msg === null) return;
  const m = msg as { type?: string; id?: string; payload?: unknown };
  if (!m.type) return;
  extensionConnected = true;
  if (m.type === 'hello') {
    sendToExtension({ type: 'ack', payload: { mcpReady: true } });
    return;
  }
  // Mutating-tool reply: '<tool>:result' with the same id we sent. Resolve
  // the pending promise so handleMutatingToolCall can return.
  if (typeof m.id === 'string' && m.type.endsWith(':result')) {
    const pending = pendingMutations.get(m.id);
    // Probes share the MCP id space, so only the pending tool's own answer
    // settles it.
    if (pending && m.type === `${pending.name}:result`) {
      clearTimeout(pending.timer);
      pendingMutations.delete(m.id);
      pending.resolve(m.payload);
      return;
    }
    // A mutating tool's reply after the host stopped waiting: the agent was
    // told `result-unknown`, and this is the outcome it was told to check for.
    // Read-only probes answer through `extensionState` below.
    const tool = m.type.slice(0, -':result'.length);
    if (CAT21_MUTATING_TOOLS.some(t => t === tool)) {
      awaitingLateAnswer.delete(m.id);
      log(`late result for ${tool} id=${m.id}: ${JSON.stringify(m.payload)}`);
      return;
    }
  }
  extensionState.set(m.type, m.payload);
}

/* ------------------------------ MCP side ------------------------------ */

/**
 * MCP requests reach this handler only in `MCP_STDIN_DIRECT=1` mode, where
 * stdin carries MCP JSON-RPC instead of Chrome's NMH frames. The process
 * Chrome spawns for the extension reads NMH frames and has no MCP client;
 * the bridge between the two processes is pending (see the header).
 */
async function handleMcpRequest(req: McpJsonRpcRequest): Promise<McpJsonRpcResponse> {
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
    return handleToolCall(req.id, name, (req.params?.arguments ?? {}) as Record<string, unknown>);
  }
  return jsonRpcError(req.id, -32601, `unknown method ${req.method}`);
}

async function handleToolCall(
  id: number | string,
  name: string,
  _args: Record<string, unknown>
): Promise<McpJsonRpcResponse> {
  if (name === 'wallet_status') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ extensionConnected }),
          },
        ],
      },
    };
  }
  if (name === 'list_cats') {
    if (!extensionConnected) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: '[]' }],
          isError: false,
        },
      };
    }
    sendToExtension({ id, type: 'list_cats' });
    const cats = extensionState.get('list_cats:result') ?? [];
    return {
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: JSON.stringify(cats) }] },
    };
  }
  if (name === 'cat21_ord_status') {
    if (!extensionConnected) {
      return jsonRpcError(id, -32603, 'extension not connected');
    }
    sendToExtension({ id, type: 'cat21_ord_status' });
    const status = extensionState.get('cat21_ord_status:result');
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [
          { type: 'text', text: JSON.stringify(status ?? { reachable: false }) },
        ],
      },
    };
  }
  if ((CAT21_MUTATING_TOOLS as readonly string[]).includes(name)) {
    return handleMutatingToolCall(id, name as Cat21MutatingTool, _args);
  }
  return jsonRpcError(id, -32601, `unknown tool ${name}`);
}

/**
 * Translate a cat21_* MCP tool call into an NMH message for the extension,
 * await the typed Cat21RpcResult, and surface it back to the MCP client.
 *
 * The extension's background dispatcher (iter 9) takes the NMH message,
 * routes the typed intent through Cat21RpcService (Path 3 — mcp-nmh
 * transport, autonomous mode honored), and replies with `{ type:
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
  // trips numbers as numbers, but the pendingMutations key uses string).
  const corrId = String(id);

  // JSON-RPC ids are unique among requests in flight. The wallet's answer
  // carries only the id, so a reused one would settle the wrong call.
  if (pendingMutations.has(corrId) || awaitingLateAnswer.has(corrId)) {
    return jsonRpcError(
      id,
      -32600,
      `request id ${corrId} is still waiting for the wallet; use a new id`
    );
  }

  // A timeout is not a failure: the request is out, and the wallet's popup can
  // still sign and broadcast it after the host stopped waiting. The agent gets
  // `result-unknown` so it checks before retrying, never a failure it would
  // retry into a second mint, transfer or bid. A request that never left the
  // host (it cannot be encoded, over Chrome's message ceiling) is a failure,
  // `broadcast-failed`.
  const rpcResult = await new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingMutations.delete(corrId);
      awaitingLateAnswer.add(corrId);
      resolve(resultUnknown(`${name} timed out after ${MUTATION_TIMEOUT_MS}ms`));
    }, MUTATION_TIMEOUT_MS);
    pendingMutations.set(corrId, { name, resolve, timer });
    try {
      sendToExtension({ id: corrId, type: name, payload: args });
    } catch (err) {
      clearTimeout(timer);
      pendingMutations.delete(corrId);
      reject(err);
    }
  }).catch(err => ({ ok: false, value: { reason: 'broadcast-failed', detail: String(err) } }));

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

function jsonRpcError(id: number | string, code: number, message: string): McpJsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function log(line: string) {
  // stderr because stdout is reserved for NMH/MCP wire traffic.
  process.stderr.write(`[cat21-wallet-mcp-host] ${line}\n`);
}

/* ------------------------------ Entrypoint ------------------------------ */

if (process.env.MCP_STDIN_DIRECT === '1') {
  let buffer = '';
  process.stdin.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const req = JSON.parse(line) as McpJsonRpcRequest;
        void handleMcpRequest(req).then(
          res => process.stdout.write(`${JSON.stringify(res)}\n`),
          err => log(`MCP handler error: ${String(err)}`)
        );
      } catch (err) {
        log(`MCP parse error: ${String(err)}`);
      }
    }
  });
  log('MCP stdin-direct mode active');
} else {
  log('NMH mode active, awaiting Chrome extension connection');
}

export { handleMcpRequest, handleExtensionMessage };
