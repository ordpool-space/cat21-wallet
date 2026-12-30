import { describe, expect, it, vi } from 'vitest';

import { handleExtensionMessage, handleMcpRequest } from './host.js';
import {
  CAT21_MCP_TOOLS,
  CAT21_MUTATING_TOOLS,
  NMH_MAX_MESSAGE_BYTES,
  NMH_PROTOCOL_VERSION,
  encodeNmhMessage,
} from './protocol.js';

/** The extension's hello: our wire protocol version and its Bitcoin network. */
const HELLO = {
  type: 'hello',
  payload: { protocolVersion: NMH_PROTOCOL_VERSION, network: 'regtest' },
};

/**
 * Answers the host's `wallet_status` request as a connected extension does
 * (its answer carries `connected: true`), so a test sees the host forward it.
 */
function answerStatusAsExtension(write: {
  mockImplementation(fn: (chunk: unknown) => boolean): unknown;
}) {
  write.mockImplementation(chunk => {
    if (Buffer.isBuffer(chunk)) {
      const frame: { type?: string; id?: string } = JSON.parse(chunk.subarray(4).toString('utf8'));
      if (frame.type === 'wallet_status') {
        queueMicrotask(() =>
          handleExtensionMessage({
            type: 'wallet_status:result',
            id: frame.id,
            payload: { connected: true },
          })
        );
      }
    }
    return true;
  });
}

describe('MCP host request handler', () => {
  it('lists the v1 tool surface', async () => {
    const res = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.id).toBe(1);
    expect(res.result?.tools).toEqual(CAT21_MCP_TOOLS);
    expect(res.error).toBeUndefined();
  });

  it('returns METHOD_NOT_FOUND for unknown methods', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 'a',
      method: 'tools/destroy_universe',
    });
    expect(res.error?.code).toBe(-32601);
  });

  it('tools/call refuses calls without a name', async () => {
    const res = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/call' });
    expect(res.error?.code).toBe(-32602);
    expect(res.error?.message).toContain('missing name');
  });

  it('wallet_status reports connected: false in fresh host, with what to do next', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'wallet_status' },
    });
    const text = res.result?.content?.[0]?.text;
    expect(typeof text).toBe('string');
    const parsed = JSON.parse(text);
    expect(parsed).toMatchObject({
      connected: false,
      next: expect.stringMatching(/not connected/u),
    });
  });

  it('list_cats refuses while the extension is not connected, naming the fix, never []', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'list_cats' },
    });
    expect(res.result).toBeUndefined();
    expect(res.error).toEqual({
      code: -32603,
      message:
        'extension not connected: open Chrome with the CAT-21 wallet, then call list_cats again',
    });
  });

  it('cat21_ord_status errors when extension is not connected', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'cat21_ord_status' },
    });
    expect(res.error?.code).toBe(-32603);
    expect(res.error?.message).toContain('extension not connected');
  });

  it('rejects an unknown tool name', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'nuke' },
    });
    expect(res.error?.code).toBe(-32601);
    expect(res.error?.message).toContain('unknown tool');
  });

  // Names outside the tool surface reach nothing, the trading words of
  // other markets included: no alias for offer, listing, buy or bazaar.
  it.each([
    'cat21_create_offer',
    'cat21_accept_offer',
    'cat21_buy',
    'bazaar_listings',
    'bazaar_bids',
  ])('rejects the old tool name %s as unknown', async name => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name },
    });
    expect(res.error?.code).toBe(-32601);
    expect(res.error?.message).toBe(`unknown tool ${name}`);
  });

  it('lists every cat21_* mutating tool in the tool surface', async () => {
    const res = await handleMcpRequest({ jsonrpc: '2.0', id: 100, method: 'tools/list' });
    const names = (res.result?.tools as { name: string }[]).map(t => t.name);
    for (const tool of CAT21_MUTATING_TOOLS) {
      expect(names).toContain(tool);
    }
  });

  it.each(CAT21_MUTATING_TOOLS)(
    '%s rejects with "extension not connected" when no peer is connected',
    async tool => {
      const res = await handleMcpRequest({
        jsonrpc: '2.0',
        id: `pre-${tool}`,
        method: 'tools/call',
        params: { name: tool, arguments: {} },
      });
      expect(res.error?.code).toBe(-32603);
      expect(res.error?.message).toContain('extension not connected');
    }
  );

  it.each(CAT21_MUTATING_TOOLS)(
    '%s dispatches to the extension and surfaces the Cat21RpcResult when peer responds',
    async tool => {
      handleExtensionMessage(HELLO);
      // Issue the call, then simulate the extension's reply.
      const corrId = `dispatch-${tool}`;
      const callPromise = handleMcpRequest({
        jsonrpc: '2.0',
        id: corrId,
        method: 'tools/call',
        params: { name: tool, arguments: {} },
      });
      // Microtask boundary: let the host enqueue the pending promise before
      // we reply.
      await Promise.resolve();
      handleExtensionMessage({
        type: `${tool}:result`,
        id: corrId,
        payload: { ok: true, value: { kind: 'broadcast', txid: 'tx-test', channel: 'mempool' } },
      });
      const res = await callPromise;
      const text = res.result?.content?.[0]?.text;
      expect(typeof text).toBe('string');
      const parsed = JSON.parse(text);
      expect(parsed).toEqual({
        ok: true,
        value: { kind: 'broadcast', txid: 'tx-test', channel: 'mempool' },
      });
    }
  );

  it('mutating call surfaces a denial payload verbatim', async () => {
    handleExtensionMessage(HELLO);
    const corrId = 'denial-mint';
    const callPromise = handleMcpRequest({
      jsonrpc: '2.0',
      id: corrId,
      method: 'tools/call',
      params: { name: 'cat21_mint', arguments: { mode: 'autonomous' } },
    });
    await Promise.resolve();
    handleExtensionMessage({
      type: 'cat21_mint:result',
      id: corrId,
      payload: { ok: false, value: { reason: 'policy-denied', detail: 'spend-cap exceeded' } },
    });
    const res = await callPromise;
    const text = res.result?.content?.[0]?.text;
    const parsed = JSON.parse(text);
    expect(parsed).toEqual({
      ok: false,
      value: { reason: 'policy-denied', detail: 'spend-cap exceeded' },
    });
  });

  it('tells an agent on every mutating tool when a broadcast-failed answer is safe to repeat', () => {
    for (const name of CAT21_MUTATING_TOOLS) {
      const tool = CAT21_MCP_TOOLS.find(t => t.name === name);
      expect(tool?.description).toContain(
        'If a broadcast-failed answer has broadcastNotSent, nothing reached the node: calling again after its retryAfterSeconds is safe'
      );
    }
  });

  it('tells an agent on the mint tool what earlierTxids on a denial are', () => {
    const naming = CAT21_MCP_TOOLS.filter(tool => tool.description.includes('earlierTxids'));
    expect(naming.map(({ name }) => name)).toEqual(['cat21_mint']);
    expect(naming[0].description).toContain(
      'If a denial has earlierTxids, these earlier transactions to the recipient may have been sent: do not ask for this mint again, ask the person to check them.'
    );
  });

  it('tells an agent on every mutating tool what consentFacts on a denial are', () => {
    for (const name of CAT21_MUTATING_TOOLS) {
      const tool = CAT21_MCP_TOOLS.find(t => t.name === name);
      expect(tool?.description).toContain(
        'If a denial has consentFacts, a person would be asked to confirm what leaves with a coin: ' +
          'its requests are the ones the wallet dialog shows (statements word for word), which only a ' +
          'person in the wallet can confirm.'
      );
    }
  });

  it('tells an agent on every mutating tool where the whole inscription id is', () => {
    for (const name of CAT21_MUTATING_TOOLS) {
      const tool = CAT21_MCP_TOOLS.find(t => t.name === name);
      expect(tool?.description).toContain(
        'Where a statement shortens an inscription id, statementDetails has the whole one, in counts[].items[].id.'
      );
    }
  });

  it('tells an agent on every mutating tool where the assets behind a count are', () => {
    for (const name of CAT21_MUTATING_TOOLS) {
      const tool = CAT21_MCP_TOOLS.find(t => t.name === name);
      expect(tool?.description).toContain('detailCounts lists every one of them.');
    }
  });

  it('tells an agent on transfer and accept what catUtxoReadInPart in value means', () => {
    const naming = CAT21_MCP_TOOLS.filter(tool => tool.description.includes('catUtxoReadInPart'));
    expect(naming.map(({ name }) => name)).toEqual(['cat21_transfer', 'cat21_accept_bid']);
    for (const { description } of naming) {
      expect(description).toContain(
        ' If value has catUtxoReadInPart: true, the coin could not be read completely: there may have been more on it than catUtxoAssets lists.'
      );
    }
  });

  it('tells an agent on every mutating tool that the answer is the whole { ok, value } result', () => {
    for (const name of CAT21_MUTATING_TOOLS) {
      const tool = CAT21_MCP_TOOLS.find(t => t.name === name);
      expect(tool?.description).toContain(
        'The answer text is the JSON of the whole result: { ok: true, value } on success, ' +
          'or { ok: false, value: { reason, detail?, ... } } on a denial.'
      );
    }
  });

  it('tells an agent on every mutating tool what result-unknown means', () => {
    for (const name of CAT21_MUTATING_TOOLS) {
      const tool = CAT21_MCP_TOOLS.find(t => t.name === name);
      expect(tool?.description).toContain(
        "If the answer has reason result-unknown, the wallet may still carry the request out: check the wallet's transactions before calling again"
      );
    }
  });

  it('mutating call times out and reports result-unknown, never broadcast-failed', async () => {
    // Drive the real timeout path with fake timers. The extension NEVER replies,
    // so only the timer ends the call. The wallet's popup can still sign and
    // broadcast after the host gave up, so the agent must not read the timeout
    // as a failure and retry: that would mint, transfer or bid twice.
    vi.useFakeTimers();
    try {
      handleExtensionMessage(HELLO);
      const callPromise = handleMcpRequest({
        jsonrpc: '2.0',
        id: 'timeout-mint',
        method: 'tools/call',
        params: { name: 'cat21_mint', arguments: { mode: 'autonomous' } },
      });
      // Past the module's MUTATION_TIMEOUT_MS (60_000 ms default, read at load
      // with no CAT21_MCP_TIMEOUT_MS set).
      await vi.advanceTimersByTimeAsync(60_000);
      const res = await callPromise;
      const text = res.result?.content?.[0]?.text;
      expect(typeof text).toBe('string');
      const parsed = JSON.parse(text);
      expect(parsed.ok).toBe(false);
      expect(parsed.value.reason).toBe('result-unknown');
      expect(parsed.value.detail).toMatch(/cat21_mint timed out after \d+ms/);
      expect(parsed.value.detail).toMatch(/may still carry it out/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a call that never reached the wallet is broadcast-failed, not result-unknown', async () => {
    // Writing to the extension fails before the request is out: nothing can
    // have been signed, so the agent may try again.
    handleExtensionMessage(HELLO);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => {
      throw new Error('EPIPE');
    });
    try {
      const res = await handleMcpRequest({
        jsonrpc: '2.0',
        id: 'unsent-mint',
        method: 'tools/call',
        params: { name: 'cat21_mint', arguments: { mode: 'autonomous' } },
      });
      const parsed = JSON.parse(res.result?.content?.[0]?.text);
      expect(parsed).toEqual({
        ok: false,
        value: { reason: 'broadcast-failed', detail: 'Error: EPIPE' },
      });
    } finally {
      write.mockRestore();
    }
  });

  it('logs a mutating reply that arrives after the timeout, the outcome the agent checks for', async () => {
    vi.useFakeTimers();
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      handleExtensionMessage(HELLO);
      const callPromise = handleMcpRequest({
        jsonrpc: '2.0',
        id: 'late-transfer',
        method: 'tools/call',
        params: { name: 'cat21_transfer', arguments: { mode: 'autonomous' } },
      });
      await vi.advanceTimersByTimeAsync(60_000);
      await callPromise;
      handleExtensionMessage({
        type: 'cat21_transfer:result',
        id: 'late-transfer',
        payload: { ok: true, value: { kind: 'broadcast', txid: 'abc', channel: 'mempool' } },
      });
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining(
          'late result for cat21_transfer id=late-transfer: {"ok":true,"value":{"kind":"broadcast","txid":"abc","channel":"mempool"}}'
        )
      );
    } finally {
      stderr.mockRestore();
      vi.useRealTimers();
    }
  });

  it('answers a read tool with the reply to this call, never an earlier unrequested one', async () => {
    handleExtensionMessage(HELLO);
    handleExtensionMessage({
      type: 'cat21_ord_status:result',
      id: 'probe-1',
      payload: { reachable: true, height: 900_000 },
    });
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const call = handleMcpRequest({
        jsonrpc: '2.0',
        id: 'probe-2',
        method: 'tools/call',
        params: { name: 'cat21_ord_status' },
      });
      await Promise.resolve();
      expect(JSON.parse(String(write.mock.calls.at(-1)?.[0]).slice(4))).toEqual({
        id: 'probe-2',
        type: 'cat21_ord_status',
      });
      handleExtensionMessage({
        type: 'cat21_ord_status:result',
        id: 'probe-2',
        payload: { reachable: true, height: 900_001 },
      });
      expect(JSON.parse((await call).result?.content?.[0]?.text)).toEqual({
        reachable: true,
        height: 900_001,
      });
    } finally {
      write.mockRestore();
    }
  });

  it('sends a probe with an integer MCP id to the extension as a string, and answers under the integer', async () => {
    handleExtensionMessage(HELLO);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const call = handleMcpRequest({
        jsonrpc: '2.0',
        id: 42,
        method: 'tools/call',
        params: { name: 'list_cats' },
      });
      await Promise.resolve();
      expect(JSON.parse(String(write.mock.calls.at(-1)?.[0]).slice(4))).toEqual({
        id: '42',
        type: 'list_cats',
      });
      handleExtensionMessage({ type: 'list_cats:result', id: '42', payload: ['cat-a'] });
      const res = await call;
      expect(res.id).toBe(42);
      expect(JSON.parse(res.result?.content?.[0]?.text)).toEqual(['cat-a']);
    } finally {
      write.mockRestore();
    }
  });

  it('answers a probe that gets no reply with an error naming the tool, after the timeout', async () => {
    vi.useFakeTimers();
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      handleExtensionMessage(HELLO);
      const call = handleMcpRequest({
        jsonrpc: '2.0',
        id: 'silent-probe',
        method: 'tools/call',
        params: { name: 'cat21_ord_status' },
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await call).error).toEqual({
        code: -32603,
        message: 'cat21_ord_status timed out after 60000ms: the wallet did not answer',
      });
    } finally {
      write.mockRestore();
      vi.useRealTimers();
    }
  });

  it('refuses a mutating call whose id is still in flight, and the first call keeps its answer', async () => {
    // JSON-RPC ids are unique among requests in flight. A reused id would let
    // the wallet's one answer settle the wrong call, so the second call is
    // refused before anything reaches the wallet.
    handleExtensionMessage(HELLO);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const first = handleMcpRequest({
        jsonrpc: '2.0',
        id: 'dup-mint',
        method: 'tools/call',
        params: { name: 'cat21_mint', arguments: { mode: 'autonomous' } },
      });
      await Promise.resolve();
      const writesBefore = write.mock.calls.length;
      const second = await handleMcpRequest({
        jsonrpc: '2.0',
        id: 'dup-mint',
        method: 'tools/call',
        params: { name: 'cat21_mint', arguments: { mode: 'autonomous' } },
      });
      expect(second.error).toEqual({
        code: -32600,
        message: 'request id dup-mint is still waiting for the wallet; use a new id',
      });
      expect(write.mock.calls.length).toBe(writesBefore);
      handleExtensionMessage({
        type: 'cat21_mint:result',
        id: 'dup-mint',
        payload: { ok: true, value: { kind: 'broadcast', txid: 'first', channel: 'mempool' } },
      });
      expect(JSON.parse((await first).result?.content?.[0]?.text)).toEqual({
        ok: true,
        value: { kind: 'broadcast', txid: 'first', channel: 'mempool' },
      });
    } finally {
      write.mockRestore();
    }
  });

  it('refuses to reuse the id of a timed-out call until its late answer arrives', async () => {
    // After a timeout the wallet can still answer. A new call under the same id
    // would take that late answer as its own, so the id stays taken until the
    // late answer is in.
    vi.useFakeTimers();
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      handleExtensionMessage(HELLO);
      const timedOut = handleMcpRequest({
        jsonrpc: '2.0',
        id: 'reuse-transfer',
        method: 'tools/call',
        params: { name: 'cat21_transfer', arguments: { mode: 'autonomous' } },
      });
      await vi.advanceTimersByTimeAsync(60_000);
      await timedOut;
      const reused = await handleMcpRequest({
        jsonrpc: '2.0',
        id: 'reuse-transfer',
        method: 'tools/call',
        params: { name: 'cat21_transfer', arguments: { mode: 'autonomous' } },
      });
      expect(reused.error?.code).toBe(-32600);
      handleExtensionMessage({
        type: 'cat21_transfer:result',
        id: 'reuse-transfer',
        payload: { ok: true, value: { kind: 'broadcast', txid: 'late', channel: 'mempool' } },
      });
      const fresh = handleMcpRequest({
        jsonrpc: '2.0',
        id: 'reuse-transfer',
        method: 'tools/call',
        params: { name: 'cat21_transfer', arguments: { mode: 'autonomous' } },
      });
      await Promise.resolve();
      handleExtensionMessage({
        type: 'cat21_transfer:result',
        id: 'reuse-transfer',
        payload: { ok: false, value: { reason: 'policy-denied', detail: 'fresh' } },
      });
      expect(JSON.parse((await fresh).result?.content?.[0]?.text)).toEqual({
        ok: false,
        value: { reason: 'policy-denied', detail: 'fresh' },
      });
    } finally {
      stderr.mockRestore();
      write.mockRestore();
      vi.useRealTimers();
    }
  });

  it('answers a call in flight with result-unknown when the extension closes stdin, then reports it disconnected', async () => {
    // Chrome closes the host's stdin when the port goes away. The request is
    // out, so the wallet may still carry it out: result-unknown, at once
    // instead of after the timeout. Later calls learn the extension is gone.
    handleExtensionMessage(HELLO);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const inFlight = handleMcpRequest({
        jsonrpc: '2.0',
        id: 'closed-mint',
        method: 'tools/call',
        params: { name: 'cat21_mint', arguments: { mode: 'autonomous' } },
      });
      await Promise.resolve();
      process.stdin.emit('end');
      const parsed = JSON.parse((await inFlight).result?.content?.[0]?.text);
      expect(parsed).toEqual({
        ok: false,
        value: {
          reason: 'result-unknown',
          detail:
            "cat21_mint: the connection closed before the wallet's answer; the wallet may still carry it out. Check the wallet's transactions before trying again.",
        },
      });
      const status = await handleMcpRequest({
        jsonrpc: '2.0',
        id: 'closed-status',
        method: 'tools/call',
        params: { name: 'wallet_status' },
      });
      expect(JSON.parse(status.result?.content?.[0]?.text)).toEqual({
        connected: false,
        next: 'The wallet extension is not connected: open Chrome with the CAT-21 wallet, then call wallet_status again.',
      });
      const next = await handleMcpRequest({
        jsonrpc: '2.0',
        id: 'closed-next',
        method: 'tools/call',
        params: { name: 'cat21_mint', arguments: { mode: 'autonomous' } },
      });
      expect(next.error).toEqual({ code: -32603, message: 'extension not connected' });
    } finally {
      write.mockRestore();
    }
  });

  it('survives a broken stdout pipe: logs it and answers the call in flight with result-unknown', async () => {
    // Node reports a write to a closed pipe as an asynchronous 'error' event,
    // never as a throw from write(). Unhandled, that event ends the process.
    handleExtensionMessage(HELLO);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const inFlight = handleMcpRequest({
        jsonrpc: '2.0',
        id: 'epipe-buy',
        method: 'tools/call',
        params: { name: 'cat21_place_bid', arguments: { mode: 'autonomous' } },
      });
      await Promise.resolve();
      process.stdout.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      const parsed = JSON.parse((await inFlight).result?.content?.[0]?.text);
      expect(parsed.value.reason).toBe('result-unknown');
      expect(parsed.value.detail).toContain('cat21_place_bid: the connection closed');
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining('stdout error: Error: write EPIPE')
      );
    } finally {
      stderr.mockRestore();
      write.mockRestore();
    }
  });

  it('answers a call in flight when stdin closes without an end event', async () => {
    handleExtensionMessage(HELLO);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const inFlight = handleMcpRequest({
        jsonrpc: '2.0',
        id: 'close-accept',
        method: 'tools/call',
        params: { name: 'cat21_accept_bid', arguments: { mode: 'autonomous' } },
      });
      await Promise.resolve();
      process.stdin.emit('close');
      const parsed = JSON.parse((await inFlight).result?.content?.[0]?.text);
      expect(parsed.value.reason).toBe('result-unknown');
      expect(parsed.value.detail).toContain('cat21_accept_bid: the connection closed');
    } finally {
      write.mockRestore();
    }
  });

  it("settles a mutating call only with its own tool's answer, never a probe reply under the same id", async () => {
    // Probes and mutating calls share the MCP id space. A probe reply under a
    // mint's id must not settle the mint: the agent would get no ok and no
    // result-unknown and could retry into a second mint.
    handleExtensionMessage(HELLO);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const mint = handleMcpRequest({
        jsonrpc: '2.0',
        id: 'shared-7',
        method: 'tools/call',
        params: { name: 'cat21_mint', arguments: { mode: 'autonomous' } },
      });
      await Promise.resolve();
      handleExtensionMessage({
        type: 'cat21_ord_status:result',
        id: 'shared-7',
        payload: { reachable: true, height: 900_001 },
      });
      handleExtensionMessage({
        type: 'cat21_mint:result',
        id: 'shared-7',
        payload: { ok: true, value: { kind: 'broadcast', txid: 'own', channel: 'mempool' } },
      });
      expect(JSON.parse((await mint).result?.content?.[0]?.text)).toEqual({
        ok: true,
        value: { kind: 'broadcast', txid: 'own', channel: 'mempool' },
      });
    } finally {
      write.mockRestore();
    }
  });

  it('a request too large to encode never leaves the host and is broadcast-failed', async () => {
    // Chrome's message ceiling is NMH_MAX_MESSAGE_BYTES; encoding a larger
    // request throws before any byte is written, so nothing can be signed.
    handleExtensionMessage(HELLO);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const res = await handleMcpRequest({
        jsonrpc: '2.0',
        id: 'oversize-accept',
        method: 'tools/call',
        params: {
          name: 'cat21_accept_bid',
          arguments: { bidPsbt: 'a'.repeat(NMH_MAX_MESSAGE_BYTES), mode: 'autonomous' },
        },
      });
      const parsed = JSON.parse(res.result?.content?.[0]?.text);
      expect(parsed.ok).toBe(false);
      expect(parsed.value.reason).toBe('broadcast-failed');
      expect(parsed.value.detail).toContain('NMH message exceeds Chrome limit');
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it('handles the good frames of a stdin chunk around a broken one, and logs the broken one', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      process.stdin.emit('end');
      const bad = Buffer.from('{not json', 'utf8');
      const badHeader = Buffer.alloc(4);
      badHeader.writeUInt32LE(bad.byteLength, 0);
      process.stdin.emit('data', Buffer.concat([badHeader, bad, encodeNmhMessage(HELLO)]));
      answerStatusAsExtension(write);
      const status = await handleMcpRequest({
        jsonrpc: '2.0',
        id: 'after-broken-frame',
        method: 'tools/call',
        params: { name: 'wallet_status' },
      });
      expect(JSON.parse(status.result?.content?.[0]?.text)).toEqual({ connected: true });
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining('NMH decode error'));
    } finally {
      write.mockRestore();
      stderr.mockRestore();
    }
  });
});
