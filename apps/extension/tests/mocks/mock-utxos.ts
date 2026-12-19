// HACK -- Cat21: the mainnet Bitcoin API is api.ordpool.space
// (BITCOIN_API_BASE_URL_MAINNET), so the routes match that host.
import type { BrowserContext, Page } from '@playwright/test';

import { BITCOIN_API_BASE_URL_TESTNET4 } from '@leather.io/models';

import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_1_TAPROOT_ADDRESS,
  TEST_ACCOUNT_2_TAPROOT_ADDRESS,
} from './constants';

/**
 * An output of the mocked funding transaction below a coin's vout that pays
 * someone else: test account 2, at 330 sats, the dust threshold of a P2TR
 * output at Bitcoin Core's default dust relay fee (`GetDustThreshold`).
 */
const FILLER_OUTPUT = { scriptpubkey_address: TEST_ACCOUNT_2_TAPROOT_ADDRESS, value: 330 };

export const mockUtxos = [
  {
    txid: '58d44000884f0ba4cdcbeb1ac082e6c802d300c16b0d3251738e8cf6a57397ce',
    vout: 0,
    status: {
      confirmed: true,
      block_height: 810183,
      block_hash: '000000000000000000040caf3f438bb15731f6dc0f5ce1eaa6cd2ee8213d72dd',
      block_time: 1696185309,
    },
    value: 546,
  },
];

export const mockMainnetNsTransactionsTestAccount = [
  {
    txid: '58d44000884f0ba4cdcbeb1ac082e6c802d300c16b0d3251738e8cf6a57397ce',
    version: 2,
    locktime: 0,
    vin: [
      {
        txid: 'a5ab63799f0bbd2571d1b90de9ebff815f7526787e27263d2f604e22f9118d0c',
        vout: 0,
        prevout: {
          scriptpubkey: '5120286626028a2d352bae8dcdfa750025d04ce7f5eb6649a4ddb9ef98eba6315f47',
          scriptpubkey_asm:
            'OP_PUSHNUM_1 OP_PUSHBYTES_32 286626028a2d352bae8dcdfa750025d04ce7f5eb6649a4ddb9ef98eba6315f47',
          scriptpubkey_type: 'v1_p2tr',
          scriptpubkey_address: 'bc1p9pnzvq52956jht5deha82qp96pxw0a0tvey6fhdea7vwhf33tarskqq3nr',
          value: 546,
        },
        scriptsig: '',
        scriptsig_asm: '',
        witness: [
          '839f120447cb677dbd06a2a9b69134be8d38918ee5a2e8ba3e6a3079315401a58b240edcefbbb1b16b5c036194c7c7ceb21d1f647ee352092115f1a8bb56ba53',
        ],
        is_coinbase: false,
        sequence: 0,
      },
      {
        txid: '5c3206e2d7655758e4db05a251571bbc902db7e5c1a1e6f99ca7d6e71bde450b',
        vout: 6,
        prevout: {
          scriptpubkey: '001466124290d2fc62f8cb83c0e15836a548e43dcade',
          scriptpubkey_asm: 'OP_0 OP_PUSHBYTES_20 66124290d2fc62f8cb83c0e15836a548e43dcade',
          scriptpubkey_type: 'v0_p2wpkh',
          scriptpubkey_address: 'bc1qvcfy9yxjl3303jurcrs4sd49frjrmjk7x045r6',
          value: 317348,
        },
        scriptsig: '',
        scriptsig_asm: '',
        witness: [
          '3045022100c70352f1beed3b7e38550a679bec8fe9318654080ad7808f06c7118ca775d77302202e6b7859f7305b90d542591fdbd719f59e38a29a5204f726b66cc9227aba329701',
          '039aa0f222ca60f0a4d03ae8047d5972856af82ff186d1b99186fc7b44f0d737c6',
        ],
        is_coinbase: false,
        sequence: 0,
      },
    ],
    vout: [
      {
        scriptpubkey: '0014a45ed156e77d9df111dfb99409beda635695b4b1',
        scriptpubkey_asm: 'OP_0 OP_PUSHBYTES_20 a45ed156e77d9df111dfb99409beda635695b4b1',
        scriptpubkey_type: 'v0_p2wpkh',
        scriptpubkey_address: 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq',
        value: 546,
      },
      {
        scriptpubkey: '001466124290d2fc62f8cb83c0e15836a548e43dcade',
        scriptpubkey_asm: 'OP_0 OP_PUSHBYTES_20 66124290d2fc62f8cb83c0e15836a548e43dcade',
        scriptpubkey_type: 'v0_p2wpkh',
        scriptpubkey_address: 'bc1qvcfy9yxjl3303jurcrs4sd49frjrmjk7x045r6',
        value: 314656,
      },
    ],
    size: 330,
    weight: 792,
    fee: 2692,
    status: {
      confirmed: true,
      block_height: 810183,
      block_hash: '000000000000000000040caf3f438bb15731f6dc0f5ce1eaa6cd2ee8213d72dd',
      block_time: 1696185309,
    },
  },
];

export const mockTaprootUtxosE2e = [
  {
    txid: 'a5ab63799f0bbd2571d1b90de9ebff815f7526787e27263d2f604e22f9118d0c',
    vout: 1,
    status: {
      confirmed: true,
      block_height: 810200,
      block_hash: '00000000000000000002a7c4c1e48d76c5a37902165a270156b7a8d72f8804b6',
      block_time: 1696200000,
    },
    value: 50000,
  },
];

export async function mockMainnetTestAccountBitcoinRequests(page: Page) {
  await Promise.all([
    page.route('**/api.ordpool.space/api/address/**/utxo', route =>
      route.fulfill({
        json: [],
      })
    ),
    page.route(`**/api.ordpool.space/api/address/${TEST_ACCOUNT_1_TAPROOT_ADDRESS}/utxo`, route =>
      route.fulfill({
        json: mockTaprootUtxosE2e,
      })
    ),
    page.route(
      `**/api.ordpool.space/api/address/${TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS}/txs`,
      route =>
        route.fulfill({
          json: mockMainnetNsTransactionsTestAccount,
        })
    ),
  ]);
}

export async function mockWildcardBitcoinTxsRequests(page: Page) {
  await page.route('**/api.ordpool.space/api/address/*/txs', route => route.fulfill({ json: [] }));
}

export async function mockTestnetTestAccountEmptyUtxosRequests(page: Page) {
  await page.route(`${BITCOIN_API_BASE_URL_TESTNET4}/address/**/utxo`, route =>
    route.fulfill({ json: [] })
  );
}

export async function mockMainnetTestAccountEmptyUtxosRequests(page: Page) {
  await page.unroute(`**/api.ordpool.space/api/address/${TEST_ACCOUNT_1_TAPROOT_ADDRESS}/utxo`);
  await mockEsploraAddressCoins(page, []);
}

/* HACK -- Cat21: the wallet reads its coins address by address from the
   network's Esplora API: it derives each address, asks `/address/<a>/txs` to
   learn whether the address is used, and asks `/address/<a>/utxo` only for a
   used one. A mocked coin therefore comes with the transaction that created
   it, on its address's history. */
export interface AddressCoinMock {
  txid: string;
  vout: number;
  value: number;
  height: number;
  address: string;
}

function fundingTxOf(coins: AddressCoinMock[]) {
  const [first] = coins;
  const outputs = Array.from({ length: Math.max(...coins.map(c => c.vout)) + 1 }, (_, n) => {
    const coin = coins.find(c => c.vout === n);
    return coin ? { scriptpubkey_address: coin.address, value: coin.value } : FILLER_OUTPUT;
  });
  return {
    txid: first.txid,
    status: { confirmed: true, block_height: first.height },
    vin: [],
    vout: outputs,
  };
}

const esploraAddressLookup = /\/address\/([^/?]+)\/(txs|utxo)(?:\?|$)/u;

/**
 * Answers every Esplora address lookup on `target`: the addresses holding
 * `coins` with their coins and the transactions that created them, every
 * other address as unused.
 */
export async function mockEsploraAddressCoins(
  target: Page | BrowserContext,
  coins: AddressCoinMock[]
) {
  await target.route(
    url => esploraAddressLookup.test(url.href),
    route => {
      const url = new URL(route.request().url());
      const [, address, kind] = esploraAddressLookup.exec(url.href) ?? [];
      const own = coins.filter(c => c.address === address);
      if (kind === 'utxo') {
        return route.fulfill({
          json: own.map(c => ({
            txid: c.txid,
            vout: c.vout,
            value: c.value,
            status: { confirmed: true, block_height: c.height },
          })),
        });
      }
      if (url.searchParams.has('after_txid') || own.length === 0)
        return route.fulfill({ json: [] });
      const byTx = new Map<string, AddressCoinMock[]>();
      for (const c of own) byTx.set(c.txid, [...(byTx.get(c.txid) ?? []), c]);
      return route.fulfill({ json: [...byTx.values()].map(fundingTxOf) });
    }
  );
}

/** A coin as the specs write it: the value as a decimal string, and its derivation path. */
interface UtxoMock {
  txid: string;
  vout: number;
  value: string;
  height: number;
  address: string;
  path: string;
}

export async function mockMixedUtxoRequests(page: Page, utxos: UtxoMock[]) {
  // The wallet derives the path itself; the mock answers by address.
  await mockEsploraAddressCoins(
    page,
    utxos.map(({ txid, vout, value, height, address }) => ({
      txid,
      vout,
      value: Number(value),
      height,
      address,
    }))
  );
}
