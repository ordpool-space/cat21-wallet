import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import { createMcpForwarder } from './mcp-forwarder.js';
import { NmhMessageDecoder, encodeNmhMessage } from './protocol.js';
import { ANOTHER_AGENT_CONNECTED } from './socket-bridge.js';

/** An in-memory wallet socket: records what the forwarder sends, lets the test answer. */
class FakeSocket extends EventEmitter {
  private decoder = new NmhMessageDecoder();
  sent: unknown[] = [];
  write(data: Buffer) {
    this.sent.push(...this.decoder.feed(data));
    return true;
  }
  destroy() {
    this.emit('close');
  }
  answer(message: unknown) {
    this.emit('data', encodeNmhMessage(message));
  }
}

function setup(
  opts: { socket?: FakeSocket; sockets?: FakeSocket[]; requireNetwork?: string } = {}
) {
  const lines: unknown[] = [];
  const localSeen: unknown[] = [];
  const queue = opts.sockets ? [...opts.sockets] : opts.socket ? [opts.socket] : [];
  const forwarder = createMcpForwarder({
    connect: () => {
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return next ? Promise.resolve(next) : Promise.reject(new Error('ENOENT'));
    },
    writeLine: m => lines.push(m),
    local: async m => {
      localSeen.push(m);
      return { jsonrpc: '2.0', id: 'local', result: { local: true } };
    },
    requireNetwork: opts.requireNetwork,
    log() {},
  });
  return { forwarder, lines, localSeen };
}

function flush() {
  return new Promise(resolve => setImmediate(resolve));
}

const CALL_MINT = {
  jsonrpc: '2.0',
  id: 7,
  method: 'tools/call',
  params: { name: 'cat21_mint', arguments: {} },
};
const CALL_LIST = { jsonrpc: '2.0', id: 'l', method: 'tools/call', params: { name: 'list_cats' } };

describe('MCP forwarder', () => {
  it('answers initialize itself, with or without a wallet', async () => {
    const socket = new FakeSocket();
    const { forwarder, localSeen } = setup({ socket });
    forwarder.handleLine(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    );
    await flush();
    expect(localSeen).toEqual([{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }]);
    expect(socket.sent).toEqual([]);
  });

  it('forwards a tool call to the wallet socket and writes the wallet reply', async () => {
    const socket = new FakeSocket();
    const { forwarder, lines } = setup({ socket });
    forwarder.handleLine(JSON.stringify(CALL_LIST));
    await flush();
    expect(socket.sent).toEqual([CALL_LIST]);
    socket.answer({ jsonrpc: '2.0', id: 'l', result: { content: [] } });
    expect(lines).toEqual([{ jsonrpc: '2.0', id: 'l', result: { content: [] } }]);
  });

  it('answers a tool call itself when no wallet is reachable', async () => {
    const { forwarder, localSeen, lines } = setup();
    forwarder.handleLine(JSON.stringify(CALL_LIST));
    await flush();
    expect(localSeen).toEqual([CALL_LIST]);
    expect(lines).toEqual([{ jsonrpc: '2.0', id: 'local', result: { local: true } }]);
  });

  it('sends the agent run network requirement first on a new connection', async () => {
    const socket = new FakeSocket();
    const { forwarder } = setup({ socket, requireNetwork: 'regtest' });
    forwarder.handleLine(JSON.stringify(CALL_LIST));
    await flush();
    expect(socket.sent).toEqual([{ type: 'require-network', network: 'regtest' }, CALL_LIST]);
  });

  it('answers a mutating call in flight with result-unknown when the wallet socket closes', async () => {
    const socket = new FakeSocket();
    const { forwarder, lines } = setup({ socket });
    forwarder.handleLine(JSON.stringify(CALL_MINT));
    forwarder.handleLine(JSON.stringify(CALL_LIST));
    await flush();
    socket.destroy();
    expect(lines).toEqual([
      {
        jsonrpc: '2.0',
        id: 7,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: false,
                value: {
                  reason: 'result-unknown',
                  detail:
                    "cat21_mint: the wallet connection closed before the wallet's answer; the wallet may still carry it out. Check the wallet's transactions before trying again.",
                },
              }),
            },
          ],
        },
      },
      { jsonrpc: '2.0', id: 'l', error: { code: -32603, message: 'the wallet connection closed' } },
    ]);
  });

  it('tells the calls in flight that another agent holds the wallet when the wallet refuses the connection', async () => {
    const socket = new FakeSocket();
    const { forwarder, lines } = setup({ socket });
    forwarder.handleLine(JSON.stringify(CALL_LIST));
    await flush();
    socket.answer({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32000, message: ANOTHER_AGENT_CONNECTED },
    });
    expect(lines).toEqual([
      { jsonrpc: '2.0', id: 'l', error: { code: -32603, message: ANOTHER_AGENT_CONNECTED } },
    ]);
  });

  it('keeps integer and string ids apart', async () => {
    const socket = new FakeSocket();
    const { forwarder, lines } = setup({ socket });
    forwarder.handleLine(JSON.stringify({ ...CALL_LIST, id: 1 }));
    forwarder.handleLine(JSON.stringify({ ...CALL_LIST, id: '1' }));
    await flush();
    socket.answer({ jsonrpc: '2.0', id: '1', result: { which: 'string' } });
    socket.answer({ jsonrpc: '2.0', id: 1, result: { which: 'integer' } });
    expect(lines).toEqual([
      { jsonrpc: '2.0', id: '1', result: { which: 'string' } },
      { jsonrpc: '2.0', id: 1, result: { which: 'integer' } },
    ]);
  });

  it('refuses a call whose id is still in flight, and the first call keeps its answer', async () => {
    const socket = new FakeSocket();
    const { forwarder, lines } = setup({ socket });
    forwarder.handleLine(JSON.stringify(CALL_MINT));
    await flush();
    forwarder.handleLine(JSON.stringify(CALL_MINT));
    await flush();
    expect(socket.sent).toEqual([CALL_MINT]);
    expect(lines).toEqual([
      {
        jsonrpc: '2.0',
        id: 7,
        error: {
          code: -32600,
          message: 'request id 7 is still waiting for the wallet; use a new id',
        },
      },
    ]);
    socket.answer({ jsonrpc: '2.0', id: 7, result: { first: true } });
    expect(lines.at(-1)).toEqual({ jsonrpc: '2.0', id: 7, result: { first: true } });
  });

  it('answers a mutating call with an error, not result-unknown, when the wallet refuses the connection', async () => {
    const socket = new FakeSocket();
    const { forwarder, lines } = setup({ socket });
    forwarder.handleLine(JSON.stringify(CALL_MINT));
    await flush();
    socket.answer({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32000, message: ANOTHER_AGENT_CONNECTED },
    });
    expect(lines).toEqual([
      { jsonrpc: '2.0', id: 7, error: { code: -32603, message: ANOTHER_AGENT_CONNECTED } },
    ]);
  });

  it('connects again after the wallet socket closed, and sends the network requirement again', async () => {
    const first = new FakeSocket();
    const second = new FakeSocket();
    const { forwarder } = setup({ sockets: [first, second], requireNetwork: 'regtest' });
    forwarder.handleLine(JSON.stringify(CALL_LIST));
    await flush();
    first.answer({ jsonrpc: '2.0', id: 'l', result: {} });
    first.destroy();
    forwarder.handleLine(JSON.stringify({ ...CALL_LIST, id: 'l2' }));
    await flush();
    expect(second.sent).toEqual([
      { type: 'require-network', network: 'regtest' },
      { ...CALL_LIST, id: 'l2' },
    ]);
  });

  it('closes the connection on a frame it cannot decode, so the calls in flight are answered', async () => {
    const socket = new FakeSocket();
    const { forwarder, lines } = setup({ socket });
    forwarder.handleLine(JSON.stringify(CALL_LIST));
    await flush();
    const bad = Buffer.from('{broken', 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(bad.byteLength, 0);
    socket.emit('data', Buffer.concat([header, bad]));
    expect(lines).toEqual([
      { jsonrpc: '2.0', id: 'l', error: { code: -32603, message: 'the wallet connection closed' } },
    ]);
  });

  it('when the client is done, closes the wallet connection once the calls in flight are answered', async () => {
    const socket = new FakeSocket();
    const closed = vi.fn();
    socket.on('close', closed);
    const { forwarder, lines } = setup({ socket });
    forwarder.handleLine(JSON.stringify(CALL_LIST));
    await flush();
    forwarder.end();
    expect(closed).not.toHaveBeenCalled();
    socket.answer({ jsonrpc: '2.0', id: 'l', result: { done: true } });
    expect(lines).toEqual([{ jsonrpc: '2.0', id: 'l', result: { done: true } }]);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('drops a message with an id but no method, so nothing waits on it', async () => {
    const socket = new FakeSocket();
    const closed = vi.fn();
    socket.on('close', closed);
    const { forwarder, lines } = setup({ socket });
    forwarder.handleLine(JSON.stringify(CALL_LIST));
    await flush();
    forwarder.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 'r', result: {} }));
    await flush();
    expect(socket.sent).toEqual([CALL_LIST]);
    forwarder.end();
    socket.answer({ jsonrpc: '2.0', id: 'l', result: {} });
    expect(lines).toEqual([{ jsonrpc: '2.0', id: 'l', result: {} }]);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
