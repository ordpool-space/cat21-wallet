import { FINGERPRINT, storedRoot } from '@tests/unit/key-access-fixtures';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import type { Cat21OrdApiClient, OrdCat21 } from '@leather.io/services';

import type { AccountPublic, ExpectedAccount } from './background-signer';
import { makeReadOnlyProbeWires } from './make-read-only-probe-wires';

const ACCOUNT_ID = `${FINGERPRINT}:0`;
const ACCOUNT: AccountPublic = {
  network: 'mainnet',
  paymentAddress: 'bc1q-payment',
  paymentPublicKey: '02aa',
  ordinalsAddress: 'bc1p-ordinals',
  ordinalsPublicKey: '03bb',
  nativeSegwitDescriptor: 'wpkh(xpub-of-the-account)',
};
const POLICY: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 1_000,
  allowedCounterparties: [],
};

function cat(id: string, number: number, satpoint: string, value: number): OrdCat21 {
  return {
    id,
    number,
    satpoint,
    address: ACCOUNT.ordinalsAddress,
    content_type: null,
    height: 1,
    fee: 1,
    weight: 1,
    value,
    block_hash: null,
    timestamp: 0,
  };
}

async function wires(
  opts: {
    unlocked?: boolean;
    policy?: AgentPolicy | null;
    spentToday?(): Promise<number>;
    root?: unknown;
  } = {}
) {
  const policy = opts.policy === undefined ? POLICY : opts.policy;
  const root = opts.root ?? {
    ...(await storedRoot()),
    agentPolicy: { policies: policy ? { [ACCOUNT_ID]: policy } : {}, spentToday: {} },
  };
  const readAccount = vi.fn((_expected: ExpectedAccount) => Promise.resolve(ACCOUNT));
  const availableUtxos = vi.fn(() =>
    Promise.resolve([
      { txid: 'aa'.repeat(32), vout: 0, value: 30_000 },
      { txid: 'bb'.repeat(32), vout: 1, value: 12_000 },
    ])
  );
  const cat21OrdClient = {
    fetchAddressCat21s: vi.fn<Cat21OrdApiClient['fetchAddressCat21s']>(() =>
      Promise.resolve({ cats: ['cat-a', 'cat-b'] })
    ),
    fetchCat21: vi.fn<Cat21OrdApiClient['fetchCat21']>((id: string) =>
      Promise.resolve(
        id === 'cat-a'
          ? cat('cat-a', 7, `${'cc'.repeat(32)}:0:0`, 546)
          : cat('cat-b', 8, `${'dd'.repeat(32)}:2:0`, 3_000)
      )
    ),
    fetchStatus: vi.fn<Cat21OrdApiClient['fetchStatus']>(() =>
      Promise.resolve({
        height: 900_000,
        cats: 1_234,
        chain: 'mainnet',
        cat_index: true,
        address_index: true,
        sat_index: true,
      })
    ),
  };
  const probes = makeReadOnlyProbeWires({
    isUnlocked: () => Promise.resolve(opts.unlocked ?? true),
    readRoot: () => Promise.resolve(root),
    readAccount,
    spentToday: opts.spentToday ?? (() => Promise.resolve(120_000)),
    availableUtxos,
    cat21OrdClient,
    feeRates: () =>
      Promise.resolve({ high: { rate: 12.5 }, standard: { rate: 6 }, low: { rate: 1.2 } }),
  });
  return { probes, readAccount, availableUtxos, cat21OrdClient };
}

describe('wallet_status: what the agent needs before it acts', () => {
  it('unlocked with agent mode on: network, addresses, spendable sats, limits and what to do next', async () => {
    const { probes, readAccount, availableUtxos } = await wires();
    expect(await probes.readWalletStatus()).toEqual({
      connected: true,
      unlocked: true,
      network: 'mainnet',
      agentMode: 'active',
      paymentAddress: 'bc1q-payment',
      ordinalsAddress: 'bc1p-ordinals',
      spendableSats: 42_000,
      limits: { perActionSats: 100_000, remainingTodaySats: 380_000 },
      next: expect.stringMatching(/^Ready/u),
    });
    expect(readAccount).toHaveBeenCalledWith({ accountId: ACCOUNT_ID, network: 'mainnet' });
    expect(availableUtxos).toHaveBeenCalledWith(FINGERPRINT, 'wpkh(xpub-of-the-account)');
  });

  it('locked: no keys read, no addresses, and the answer says to unlock', async () => {
    const { probes, readAccount } = await wires({ unlocked: false });
    const status = await probes.readWalletStatus();
    expect(status).toMatchObject({
      unlocked: false,
      paymentAddress: null,
      ordinalsAddress: null,
      spendableSats: null,
      limits: { perActionSats: 100_000, remainingTodaySats: 380_000 },
    });
    expect(status.next).toMatch(/locked/u);
    expect(readAccount).not.toHaveBeenCalled();
  });

  it('agent mode off: says only the person can turn it on', async () => {
    const { probes } = await wires({ policy: { ...POLICY, enabled: false } });
    const status = await probes.readWalletStatus();
    expect(status.agentMode).toBe('off');
    expect(status.next).toMatch(/Agent mode is off/u);
  });

  it('no policy: no limits', async () => {
    const { probes } = await wires({ policy: null });
    expect((await probes.readWalletStatus()).limits).toBeNull();
  });
});

describe('wallet_status still answers when a read it can do without fails', () => {
  it('a ledger that cannot be read: limits null, the rest answered', async () => {
    const { probes } = await wires({ spentToday: () => Promise.reject(new Error('read-failed')) });
    const status = await probes.readWalletStatus();
    expect(status.limits).toBeNull();
    expect(status.paymentAddress).toBe('bc1q-payment');
  });

  it('a coin read that fails: spendableSats null, the rest answered', async () => {
    const { probes, availableUtxos } = await wires();
    availableUtxos.mockRejectedValueOnce(new Error('HTTP 503'));
    const status = await probes.readWalletStatus();
    expect(status.spendableSats).toBeNull();
    expect(status.limits).toEqual({ perActionSats: 100_000, remainingTodaySats: 380_000 });
  });

  it('no active account: says so in next, reads no keys', async () => {
    const { probes, readAccount } = await wires({ root: {} });
    const status = await probes.readWalletStatus();
    expect(status.next).toMatch(/no active account/u);
    expect(readAccount).not.toHaveBeenCalled();
  });
});

describe('overlapping calls share one read of the account', () => {
  it('three wallet_status calls at once decrypt once', async () => {
    const { probes, readAccount } = await wires();
    // The read takes a moment, as the decryption does, so the calls overlap.
    readAccount.mockImplementation(
      () => new Promise(resolve => setTimeout(() => resolve(ACCOUNT), 20))
    );
    await Promise.all([
      probes.readWalletStatus(),
      probes.readWalletStatus(),
      probes.listCatsAtActiveAccount(),
    ]);
    expect(readAccount).toHaveBeenCalledTimes(1);
  });

  it('a later call reads again: nothing is kept between calls', async () => {
    const { probes, readAccount } = await wires();
    await probes.readWalletStatus();
    await probes.readWalletStatus();
    expect(readAccount).toHaveBeenCalledTimes(2);
  });
});

describe('list_cats: the account cats with what a trade needs', () => {
  it.each([
    ['an empty vout', `${'cc'.repeat(32)}::0`],
    ['a txid that is not 64 hex', 'cc:0:0'],
    ['a negative vout', `${'cc'.repeat(32)}:-1:0`],
    ['a vout in exponent form', `${'cc'.repeat(32)}:1e2:0`],
  ])('refuses a satpoint with %s', async (_label, satpoint) => {
    const { probes, cat21OrdClient } = await wires();
    cat21OrdClient.fetchCat21.mockResolvedValue(cat('cat-a', 7, satpoint, 546));
    await expect(probes.listCatsAtActiveAccount()).rejects.toThrow(/malformed satpoint/u);
  });

  it("asks cat21-ord for the ordinals address's cats and answers number, outpoint and value", async () => {
    const { probes, cat21OrdClient } = await wires();
    expect(await probes.listCatsAtActiveAccount()).toEqual([
      {
        catId: 'cat-a',
        catNumber: 7,
        outpoint: { txid: 'cc'.repeat(32), vout: 0 },
        valueSats: 546,
      },
      {
        catId: 'cat-b',
        catNumber: 8,
        outpoint: { txid: 'dd'.repeat(32), vout: 2 },
        valueSats: 3_000,
      },
    ]);
    expect(cat21OrdClient.fetchAddressCat21s).toHaveBeenCalledWith('bc1p-ordinals');
  });

  it('locked: refuses with the fix, asks cat21-ord nothing', async () => {
    const { probes, cat21OrdClient } = await wires({ unlocked: false });
    await expect(probes.listCatsAtActiveAccount()).rejects.toThrow(/locked/u);
    expect(cat21OrdClient.fetchAddressCat21s).not.toHaveBeenCalled();
  });

  it('a cat21-ord failure rejects, so the probe handler answers it as an error, not as no cats', async () => {
    const { probes, cat21OrdClient } = await wires();
    cat21OrdClient.fetchAddressCat21s.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(probes.listCatsAtActiveAccount()).rejects.toThrow('ECONNREFUSED');
  });
});

describe('fee_rates', () => {
  it('answers the three tiers of the wallet fee source', async () => {
    const { probes } = await wires();
    expect(await probes.readFeeRates()).toEqual({
      fastSatPerVb: 12.5,
      normalSatPerVb: 6,
      slowSatPerVb: 1.2,
    });
  });
});

describe('cat21_ord_status', () => {
  it('returns reachable:true plus height+cats when cat21-ord responds', async () => {
    const { probes } = await wires();
    expect(await probes.readCat21OrdStatus()).toEqual({
      reachable: true,
      height: 900_000,
      cats: 1_234,
    });
  });

  it('returns reachable:false when fetchStatus rejects (network down, schema mismatch, …)', async () => {
    const { probes, cat21OrdClient } = await wires();
    cat21OrdClient.fetchStatus.mockRejectedValueOnce(new Error('down'));
    expect(await probes.readCat21OrdStatus()).toEqual({ reachable: false });
  });
});
