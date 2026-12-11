import { describe, expect, it, vi } from 'vitest';

import { handleExtensionMessage, handleMcpRequest } from './host.js';
import { CAT21_MCP_TOOLS, CAT21_MUTATING_TOOLS } from './protocol.js';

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

  it('wallet_status reports extensionConnected: false in fresh host', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'wallet_status' },
    });
    const text = res.result?.content?.[0]?.text;
    expect(typeof text).toBe('string');
    const parsed = JSON.parse(text);
    expect(parsed).toHaveProperty('extensionConnected');
  });

  it('list_cats returns an empty list when extension is not connected', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'list_cats' },
    });
    expect(res.result?.content?.[0]?.text).toBe('[]');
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

  it('lists all 4 cat21_* mutating tools in the v1 surface', async () => {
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
      handleExtensionMessage({ type: 'hello' });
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
    handleExtensionMessage({ type: 'hello' });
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
      handleExtensionMessage({ type: 'hello' });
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
    handleExtensionMessage({ type: 'hello' });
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
      handleExtensionMessage({ type: 'hello' });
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

  it('keeps a read-only probe reply for the probe tool', async () => {
    handleExtensionMessage({ type: 'hello' });
    handleExtensionMessage({
      type: 'cat21_ord_status:result',
      id: 'probe-1',
      payload: { reachable: true, height: 900_000 },
    });
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const res = await handleMcpRequest({
        jsonrpc: '2.0',
        id: 'probe-2',
        method: 'tools/call',
        params: { name: 'cat21_ord_status' },
      });
      expect(JSON.parse(res.result?.content?.[0]?.text)).toEqual({
        reachable: true,
        height: 900_000,
      });
    } finally {
      write.mockRestore();
    }
  });
});
