import { describe, it } from 'vitest';

// Spec stubs for B-31 and B-32 (docs/plans/2026-12-12-001-feat-b31-agent-trading-plan.md):
// the socket that links the host Chrome spawns with the host an MCP client spawns.

describe('socket bridge: path and directory', () => {
  it.todo('uses CAT21_WALLET_SOCKET when it is set');
  it.todo('uses ~/Library/Application Support/cat21-wallet/ on macOS when no path is set');
  it.todo('uses $XDG_RUNTIME_DIR/cat21-wallet/ on Linux when no path is set');
  it.todo('stops with a message when XDG_RUNTIME_DIR is missing on Linux, never using /tmp');
  it.todo('creates a missing socket directory with mode 0700');
  it.todo('stops when the socket directory belongs to another user');
  it.todo('stops when the socket directory is not mode 0700');
  it.todo('stops when the socket directory is a symlink');
  it.todo('applies the same directory checks to the parent of CAT21_WALLET_SOCKET');
  it.todo('creates the socket file with mode 0600');
  it.todo('stops on Windows with a message that names the missing support');
});

describe('socket bridge: connections', () => {
  it.todo('forwards every MCP call from the MCP-mode host to the NMH-mode host over the socket');
  it.todo('refuses a connection whose peer uid is not the current user');
  it.todo('refuses a second MCP connection while one is open');
  it.todo('closes a connection that sends a frame over NMH_MAX_MESSAGE_BYTES');
  it.todo('removes a leftover socket file only after a connect to it fails with ECONNREFUSED');
  it.todo('keeps a socket file that a live host still answers on');
  it.todo('answers result-unknown to every in-flight mutating call when the extension goes away');
  it.todo('passes calls through without applying any policy of its own');
});

describe('MCP protocol', () => {
  it.todo('answers initialize with protocolVersion, tools capability and serverInfo');
  it.todo('accepts notifications/initialized without an answer');
  it.todo('answers ping');
  it.todo('carries string and integer request ids end to end');
  it.todo('answers every read tool with the reply to this call, never a cached push');
  it.todo('times out a read tool with an error that names the tool');
});

describe('extension handshake', () => {
  it.todo('acks a hello whose protocolVersion matches, and keeps the network it names');
  it.todo('refuses a hello whose protocolVersion differs, naming both versions');
});

describe('network guard for agent runs', () => {
  it.todo(
    'with CAT21_REQUIRE_NETWORK=regtest, refuses every tool call while the hello network is not regtest'
  );
});
