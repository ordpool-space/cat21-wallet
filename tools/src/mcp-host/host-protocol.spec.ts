import { describe, expect, it, vi } from 'vitest';

import { handleExtensionMessage, handleMcpMessage, handleMcpRequest } from './host.js';
import { MCP_PROTOCOL_VERSION, NMH_PROTOCOL_VERSION } from './protocol.js';

function hello(payload: unknown) {
  return { type: 'hello', payload };
}

/** The NMH frames the host wrote to the extension, decoded. */
function framesWritten(write: { mock: { calls: unknown[][] } }): unknown[] {
  return write.mock.calls.map(([chunk]) =>
    Buffer.isBuffer(chunk) ? JSON.parse(chunk.subarray(4).toString('utf8')) : chunk
  );
}

describe('MCP protocol', () => {
  it('answers initialize with protocolVersion, tools capability and serverInfo', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 't', version: '1' },
      },
    });
    expect(res).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'cat21-wallet', version: String(NMH_PROTOCOL_VERSION) },
      },
    });
  });

  it('answers initialize with its own revision when the client asks for another', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 'i2',
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 't', version: '1' },
      },
    });
    expect(res.result?.protocolVersion).toBe('2025-11-25');
  });

  it('accepts notifications/initialized without an answer', async () => {
    expect(
      await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })
    ).toBeNull();
  });

  it('answers ping with an empty result', async () => {
    expect(await handleMcpRequest({ jsonrpc: '2.0', id: 'p', method: 'ping' })).toEqual({
      jsonrpc: '2.0',
      id: 'p',
      result: {},
    });
  });
});

describe('extension handshake', () => {
  it('acks a hello whose protocolVersion matches, and connects the extension', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      handleExtensionMessage(hello({ protocolVersion: NMH_PROTOCOL_VERSION, network: 'regtest' }));
      expect(framesWritten(write)).toEqual([
        { type: 'ack', payload: { ok: true, protocolVersion: NMH_PROTOCOL_VERSION } },
      ]);
      const status = await handleMcpRequest({
        jsonrpc: '2.0',
        id: 's',
        method: 'tools/call',
        params: { name: 'wallet_status' },
      });
      expect(JSON.parse(status.result?.content?.[0]?.text)).toEqual({ extensionConnected: true });
    } finally {
      write.mockRestore();
    }
  });

  it('refuses a hello whose protocolVersion differs, naming both versions, and stays disconnected', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      handleExtensionMessage(hello({ protocolVersion: 99, network: 'regtest' }));
      const reason = `the extension speaks protocol 99, this host speaks ${NMH_PROTOCOL_VERSION}; install the host from the same release as the extension`;
      expect(framesWritten(write)).toEqual([{ type: 'ack', payload: { ok: false, reason } }]);
      const mint = await handleMcpRequest({
        jsonrpc: '2.0',
        id: 'm',
        method: 'tools/call',
        params: { name: 'cat21_mint', arguments: {} },
      });
      expect(mint.error).toEqual({ code: -32603, message: 'extension not connected' });
    } finally {
      stderr.mockRestore();
      write.mockRestore();
    }
  });

  it('refuses a hello without a protocol version', () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      handleExtensionMessage({ type: 'hello' });
      expect(framesWritten(write)).toEqual([
        {
          type: 'ack',
          payload: {
            ok: false,
            reason: `the extension speaks protocol undefined, this host speaks ${NMH_PROTOCOL_VERSION}; install the host from the same release as the extension`,
          },
        },
      ]);
    } finally {
      stderr.mockRestore();
      write.mockRestore();
    }
  });

  it('refuses a hello that names an unknown network', () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      handleExtensionMessage(hello({ protocolVersion: NMH_PROTOCOL_VERSION, network: 'devnet' }));
      expect(framesWritten(write)).toEqual([
        { type: 'ack', payload: { ok: false, reason: 'unknown network devnet' } },
      ]);
    } finally {
      stderr.mockRestore();
      write.mockRestore();
    }
  });

  it('forwards the tool arguments to the extension unchanged, applying no policy of its own', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      handleExtensionMessage(hello({ protocolVersion: NMH_PROTOCOL_VERSION, network: 'regtest' }));
      const args = { recipient: 'bcrt1qany', feeRate: 999, mode: 'autonomous' };
      void handleMcpRequest({
        jsonrpc: '2.0',
        id: 'pass',
        method: 'tools/call',
        params: { name: 'cat21_mint', arguments: args },
      });
      await Promise.resolve();
      expect(framesWritten(write).at(-1)).toEqual({
        id: 'pass',
        type: 'cat21_mint',
        payload: args,
      });
      handleExtensionMessage({ type: 'cat21_mint:result', id: 'pass', payload: { ok: true } });
    } finally {
      write.mockRestore();
    }
  });
});

describe('network guard for agent runs', () => {
  it('with requireNetwork regtest, refuses every tool call while the hello network is not regtest', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      handleExtensionMessage(hello({ protocolVersion: NMH_PROTOCOL_VERSION, network: 'mainnet' }));
      const res = await handleMcpRequest(
        { jsonrpc: '2.0', id: 'g', method: 'tools/call', params: { name: 'wallet_status' } },
        { requireNetwork: 'regtest' }
      );
      expect(res.error).toEqual({
        code: -32603,
        message: 'this agent run requires the wallet on regtest; the wallet is on mainnet',
      });
    } finally {
      write.mockRestore();
    }
  });

  it('with requireNetwork regtest, lets a call through while the hello network is regtest', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      handleExtensionMessage(hello({ protocolVersion: NMH_PROTOCOL_VERSION, network: 'regtest' }));
      const res = await handleMcpRequest(
        { jsonrpc: '2.0', id: 'g2', method: 'tools/call', params: { name: 'wallet_status' } },
        { requireNetwork: 'regtest' }
      );
      expect(JSON.parse(res.result?.content?.[0]?.text)).toEqual({ extensionConnected: true });
    } finally {
      write.mockRestore();
    }
  });
});
