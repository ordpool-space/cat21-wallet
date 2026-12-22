import { describe, expect, it, vi } from 'vitest';

import type { UtxoTotals } from '@leather.io/services';

import { createAgentCoins } from './agent-coins';

const ACCOUNT = { fingerprint: 'f00dbabe', descriptor: 'wpkh' };
const ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const COIN = {
  txid: 'a1'.repeat(32),
  vout: 0,
  value: 80_000,
  address: ADDRESS,
  path: "m/84'/0'/0'/0/0",
  keyOrigin: "f00dbabe/84'/0'/0'/0/0",
};
const OUTPOINT = `${COIN.txid}:0`;

function totals(coins: Partial<UtxoTotals>): UtxoTotals {
  return {
    confirmed: [],
    inbound: [],
    outbound: [],
    protected: [],
    dust: [],
    unspendable: [],
    available: [],
    unchecked: [],
    ...coins,
  };
}
/** The read of an electrs that has seen the spend: the coin is a pending transaction's input. */
const GONE = totals({ confirmed: [COIN], outbound: [COIN] });

/** The agent's coins over a storage in memory; `scan` is the account read. */
function agentCoins(scan: () => Promise<UtxoTotals>) {
  const items = new Map<string, unknown>();
  const clock = { ms: 1_000_000 };
  const coins = createAgentCoins({
    scan,
    area: {
      get: key => Promise.resolve(items.has(key) ? { [key]: items.get(key) } : {}),
      set: entries => {
        for (const [key, value] of Object.entries(entries)) items.set(key, value);
        return Promise.resolve();
      },
    },
    now: () => clock.ms,
    readSpend: () => Promise.reject(new Error('not asked')),
  });
  return { coins, clock };
}

describe("the agent's coins", () => {
  it('a spent coin the cat probe could not check is not said to pay later', async () => {
    const unchecked = [{ utxo: COIN, cause: 'HTTP 503' }];
    const { coins } = agentCoins(() =>
      Promise.resolve(totals({ confirmed: [COIN], protected: [COIN], unchecked }))
    );
    await coins.read(ACCOUNT);
    await coins.settle({ id: 'agent', outpoints: [OUTPOINT] }, 'sent');
    expect((await coins.read(ACCOUNT)).held).toEqual([]);
  });

  it('hands out no coin spent while the read ran, though another read has released it', async () => {
    const scans: ((read: UtxoTotals) => void)[] = [];
    const { coins } = agentCoins(() => new Promise(resolve => void scans.push(resolve)));
    const early = coins.read(ACCOUNT);
    await vi.waitFor(() => expect(scans).toHaveLength(1));
    await coins.settle({ id: 'popup', outpoints: [OUTPOINT] }, 'sent');
    // Another descriptor, since a second read of this one waits for the first.
    const late = coins.read({ ...ACCOUNT, descriptor: 'other' });
    await vi.waitFor(() => expect(scans).toHaveLength(2));
    scans[1](GONE);
    await late;
    expect(await coins.startCall().spentAmong([OUTPOINT])).toEqual(new Map());
    scans[0](totals({ confirmed: [COIN], available: [COIN] }));
    expect(await early).toMatchObject({ available: [], held: [{ utxo: COIN, outcome: 'sent' }] });
  });

  it('tells a page of a coin spent since it opened, though a read has released it', async () => {
    const { coins, clock } = agentCoins(() => Promise.resolve(GONE));
    const opened = clock.ms;
    await coins.settle({ id: 'popup', outpoints: [OUTPOINT] }, 'sent');
    await coins.read(ACCOUNT);
    expect(await coins.spentSince(OUTPOINT, opened)).toBe('sent');
    expect(await coins.spentSince(OUTPOINT, opened + 1)).toBeNull();
    expect(await coins.spentSince(`${COIN.txid}:1`, opened)).toBeNull();
  });
});
