import type { Page } from '@playwright/test';

import { TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS, TEST_ACCOUNT_1_TAPROOT_ADDRESS } from './constants';
// HACK -- Cat21: the coins are answered on the Esplora address routes.
import { mockMixedUtxoRequests } from './mock-utxos';

export const mockNativeSegwitUtxo = {
  txid: 'aabb1122334455667788990011223344aabb5566778899aabbccddeeff001122',
  vout: 0,
  value: '200000',
  height: 810300,
  address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  path: "m/84'/0'/0'/0/0",
};

export const mockTaprootUtxo = {
  txid: 'ccdd3344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
  vout: 0,
  value: '300000',
  height: 810300,
  address: TEST_ACCOUNT_1_TAPROOT_ADDRESS,
  path: "m/86'/0'/0'/0/0",
};

export async function mockMixedUtxosForSend(page: Page) {
  await mockMixedUtxoRequests(page, [mockTaprootUtxo, mockNativeSegwitUtxo]);
}
