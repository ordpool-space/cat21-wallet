import type { Page } from '@playwright/test';

import { TEST_ACCOUNT_1_STX_ADDRESS } from './constants';

/* HACK -- Cat21: no raw Stacks transaction is served. */

const mockedStacksConfirmedTransactions = [
  {
    tx: {
      tx_id: '0xae98b9512a5a196ea0f1566101d21a6e7230ff822489fc42920c9cfb5d3b0c1c',
      nonce: 15,
      fee_rate: '1082754',
      sender_address: 'SPWECF3XYVRBRCN23CJJCX9XKSF8RFWQPAQMWXT',
      sponsored: false,
      post_condition_mode: 'allow',
      post_conditions: [],
      anchor_mode: 'on_chain_only',
      block_hash: '0x420f7e5227a366554d1c8032c0c7d8de730a45a8e662038d6eff43db6beaa0cc',
      block_height: 148809,
      block_time: 1714836180,
      block_time_iso: '2024-05-04T15:23:00.000Z',
      burn_block_time: 1714836115,
      burn_block_height: 842073,
      burn_block_time_iso: '2024-05-04T15:21:55.000Z',
      parent_burn_block_time: 1714835943,
      parent_burn_block_time_iso: '2024-05-04T15:19:03.000Z',
      canonical: true,
      tx_index: 50,
      tx_status: 'success',
      tx_result: {
        hex: '0x0703',
        repr: '(ok true)',
      },
      event_count: 5000,
      parent_block_hash: '0xb7a831ee14dfc833c43789b47de1b4b0c14474736cfeec751eef5243bceeec8f',
      is_unanchored: false,
      microblock_hash: '0x',
      microblock_sequence: 2147483647,
      microblock_canonical: true,
      execution_cost_read_count: 10101,
      execution_cost_read_length: 65601,
      execution_cost_runtime: 109032754,
      execution_cost_write_count: 10002,
      execution_cost_write_length: 476286,
      events: [],
      tx_type: 'smart_contract',
      smart_contract: {
        clarity_version: 2,
        contract_id: 'SPWECF3XYVRBRCN23CJJCX9XKSF8RFWQPAQMWXT.Alex-is-the-next-Uniswap',
        source_code: '',
      },
    },
    stx_sent: '0',
    stx_received: '0',
    stx_transfers: [],
    ft_transfers: [
      {
        amount: '30000000000',
        asset_identifier: 'SPWECF3XYVRBRCN23CJJCX9XKSF8RFWQPAQMWXT.blockstack::BLOCKSTACK',
        sender: 'SPWECF3XYVRBRCN23CJJCX9XKSF8RFWQPAQMWXT',
        recipient: 'SPS8CKF63P16J28AYF7PXW9E5AACH0NZNTEFWSFE',
      },
    ],
    nft_transfers: [],
  },
];

const mockedStacksPendingTransaction = {
  tx_id: '0x2fd347fd2f775db6bec23e566a1d1d4914f10502f6a0d44692e93aa80cf047e4',
  nonce: 14,
  fee_rate: '3000',
  sender_address: TEST_ACCOUNT_1_STX_ADDRESS,
  sponsored: false,
  post_condition_mode: 'deny',
  post_conditions: [],
  anchor_mode: 'any',
  tx_status: 'pending',
  receipt_time: 1729168336,
  receipt_time_iso: '2024-10-17T12:32:16.000Z',
  tx_type: 'token_transfer',
  token_transfer: {
    recipient_address: 'ST3WSKSKGNFCDGJN9EXF6AC9NFF69XNNFXN2DQA7E',
    amount: '1000000',
    memo: '0x00000000000000000000000000000000000000000000000000000000000000000000',
  },
};

const mockedStacksTxsRequestWithPendingTx = {
  limit: 50,
  offset: 0,
  total: 1,
  results: [mockedStacksPendingTransaction],
};

const emptyTxsResponse = { limit: 50, offset: 0, total: 0, results: [] };

const transactionWithTransfersUrl = `**/api.hiro.so/extended/v1/address/${TEST_ACCOUNT_1_STX_ADDRESS}/transactions_with_transfers?limit=50`;
const mempoolUrl = `**/api.hiro.so/extended/v1/tx/mempool?address=${TEST_ACCOUNT_1_STX_ADDRESS}&limit=50`;

export async function mockMainnetTestAccountStacksTxsRequests(page: Page) {
  await Promise.all([
    page.route(transactionWithTransfersUrl, route =>
      route.fulfill({
        json: emptyTxsResponse,
      })
    ),

    page.route(mempoolUrl, route =>
      route.fulfill({
        json: emptyTxsResponse,
      })
    ),
  ]);
}

export async function mockWildcardStacksTxsRequests(page: Page) {
  await Promise.all([
    page.route('**/api.hiro.so/extended/v1/address/*/transactions_with_transfers?limit=50', route =>
      route.fulfill({ json: emptyTxsResponse })
    ),
    page.route('**/api.hiro.so/extended/v2/addresses/*/transactions**', route =>
      route.fulfill({ json: emptyTxsResponse })
    ),
    page.route('**/api.hiro.so/extended/v1/tx/mempool?address=*', route =>
      route.fulfill({ json: emptyTxsResponse })
    ),
    page.route('**/api.hiro.so/extended/v1/address/*/assets**', route =>
      route.fulfill({ json: { limit: 100, offset: 0, total: 0, results: [] } })
    ),
  ]);
}

export async function mockMainnetTestAccountStacksConfirmedTxsRequests(page: Page) {
  await page.route(transactionWithTransfersUrl, route =>
    route.fulfill({
      json: {
        limit: 50,
        offset: 0,
        total: 0,
        results: mockedStacksConfirmedTransactions,
      },
    })
  );
}

export async function mockTestAccountStacksTxsRequestsWithPendingTx(page: Page) {
  await page.route(mempoolUrl, route =>
    route.fulfill({
      json: mockedStacksTxsRequestWithPendingTx,
    })
  );
}
