import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  CAT21_MCP_TOOLS,
  CAT21_MUTATING_TOOLS,
  HELLO_NETWORKS,
  NMH_PROTOCOL_VERSION,
} from './protocol.js';

// The host and the extension are built separately and share no module, so the
// two values both sides must agree on are compared at their source.

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function source(path: string): string {
  return readFileSync(join(repoRoot, path), 'utf8');
}

describe('host and extension agree on the wire contract', () => {
  it('the extension sends the protocol version the host accepts', () => {
    const relay = source(
      'apps/extension/src/background/cat21/attach-native-host-to-popup-relay.ts'
    );
    const match = /const CAT21_NMH_PROTOCOL_VERSION = (\d+);/.exec(relay);
    expect(match?.[1]).toBe(String(NMH_PROTOCOL_VERSION));
  });

  it('the host accepts exactly the Bitcoin networks the wallet can name', () => {
    const models = source('packages/models/src/network/network.model.ts');
    const match = /export const bitcoinNetworks = \[([^\]]*)\] as const;/.exec(models);
    const names = (match?.[1] ?? '').split(',').map(s => s.trim().replace(/'/g, ''));
    expect(names).toEqual([...HELLO_NETWORKS]);
  });

  it('the extension takes every mutating tool the host sends, and no other', () => {
    const relay = source(
      'apps/extension/src/background/cat21/attach-native-host-to-popup-relay.ts'
    );
    // cat21_accept_bid is named twice in the relay: once for the orderbook
    // form it resolves first, once among the tools it runs as sent.
    const accepted = [
      ...new Set(
        [...relay.matchAll(/m\.type === '(cat21_[a-z_]+)'|msg\.type === '(cat21_[a-z_]+)'/g)].map(
          match => match[1] ?? match[2]
        )
      ),
    ].sort();
    expect(accepted).toEqual([...CAT21_MUTATING_TOOLS].sort());
  });

  it('an agent signs through the five typed actions only, never a PSBT of its own', () => {
    expect(CAT21_MCP_TOOLS.map(({ name }) => name).sort()).toEqual([
      'cat21_accept_bid',
      'cat21_create_ask',
      'cat21_mint',
      'cat21_ord_status',
      'cat21_place_bid',
      'cat21_transfer',
      'fee_rates',
      'list_cats',
      'orderbook_asks',
      'orderbook_bids',
      'wallet_status',
    ]);
  });
});
