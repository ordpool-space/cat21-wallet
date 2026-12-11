import axios from 'axios';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { bitcoinClient } from './bitcoin-client';

vi.mock('axios');

describe('broadcastTransaction', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('that it posts the raw transaction hex with a text/plain content type', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('txid'));
    vi.stubGlobal('fetch', fetchMock);

    const client = bitcoinClient({ networkName: 'mainnet', basePath: 'https://example.com/api' });
    await client.transactionsApi.broadcastTransaction('0200000001abcdef');

    expect(fetchMock).toHaveBeenCalledWith('https://example.com/api/tx', {
      method: 'POST',
      body: '0200000001abcdef',
      headers: {
        'Content-Type': 'text/plain',
      },
    });
  });
});

/* HACK -- Cat21: the transaction count the restore lookup reads. */
describe('getAddressTransactionCount', () => {
  // Esplora's /api/address/<a> for the BIP84 reference address of the
  // all-"abandon" mnemonic, fetched from Leather's mempool instance
  // 2026-11-28: 180 transactions, every
  // output spent, so it has history and no coins.
  const USED_ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
  const USED_ADDRESS_STATS = {
    address: USED_ADDRESS,
    chain_stats: {
      funded_txo_count: 90,
      funded_txo_sum: 4083249,
      spent_txo_count: 90,
      spent_txo_sum: 4083249,
      tx_count: 180,
    },
    mempool_stats: {
      funded_txo_count: 0,
      funded_txo_sum: 0,
      spent_txo_count: 0,
      spent_txo_sum: 0,
      tx_count: 0,
    },
  };

  afterEach(() => {
    vi.clearAllMocks();
  });

  test('asks esplora `/address/<a>` and adds the confirmed and mempool counts', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      data: {
        ...USED_ADDRESS_STATS,
        mempool_stats: { ...USED_ADDRESS_STATS.mempool_stats, tx_count: 1 },
      },
    });
    const client = bitcoinClient({ networkName: 'mainnet', basePath: 'https://example.com/api' });
    await expect(client.addressApi.getAddressTransactionCount(USED_ADDRESS)).resolves.toBe(181);
    expect(vi.mocked(axios.get).mock.calls.map(([url]) => url)).toEqual([
      `https://example.com/api/address/${USED_ADDRESS}`,
    ]);
  });

  test('counts history of an address whose coins are all spent', async () => {
    vi.mocked(axios.get).mockResolvedValue({ data: USED_ADDRESS_STATS });
    const client = bitcoinClient({ networkName: 'mainnet', basePath: 'https://example.com/api' });
    await expect(client.addressApi.getAddressTransactionCount(USED_ADDRESS)).resolves.toBe(180);
  });

  test('throws on an answer without both counts rather than guess a zero', async () => {
    vi.mocked(axios.get).mockResolvedValue({ data: { address: USED_ADDRESS, chain_stats: {} } });
    const client = bitcoinClient({ networkName: 'mainnet', basePath: 'https://example.com/api' });
    await expect(client.addressApi.getAddressTransactionCount(USED_ADDRESS)).rejects.toThrow(
      `No transaction counts in https://example.com/api/address/${USED_ADDRESS}`
    );
  });
});

/* HACK -- Cat21: the precise fee rates of mobile's fee estimates. */
describe('getFeeEstimatesFromMempoolSpaceApi', () => {
  // A real answer of https://api.ordpool.space/api/v1/fees/precise,
  // captured 2026-12-08T15:06:23Z with curl.
  const CAPTURED_PRECISE_FEES = {
    fastestFee: 1.501,
    halfHourFee: 0.834,
    hourFee: 0.373,
    economyFee: 0.2,
    minimumFee: 0.1,
  };

  afterEach(() => {
    vi.clearAllMocks();
  });

  test.each([
    ['main', 'https://api.ordpool.space/api/v1/fees/precise'],
    ['test3', 'https://mempool.space/testnet/api/v1/fees/precise'],
    ['test4', 'https://mempool.space/testnet4/api/v1/fees/precise'],
  ] as const)('asks %s for the precise rates and keeps every fraction', async (network, url) => {
    vi.mocked(axios.get).mockResolvedValue({ data: CAPTURED_PRECISE_FEES });
    const client = bitcoinClient({ networkName: 'mainnet', basePath: 'https://example.com/api' });
    await expect(
      client.feeEstimatesApi.getFeeEstimatesFromMempoolSpaceApi(network)
    ).resolves.toEqual({ fast: 1.501, medium: 0.834, slow: 0.373 });
    expect(vi.mocked(axios.get).mock.calls.map(([requested]) => requested)).toEqual([url]);
  });
});
