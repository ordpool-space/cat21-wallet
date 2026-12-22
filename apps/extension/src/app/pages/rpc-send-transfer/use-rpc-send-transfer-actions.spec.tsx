// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { renderHook, waitFor } from '@testing-library/react';
import { type EsploraAnswer, esploraTxFetch } from '@tests/unit/esplora-tx-fetch';
import {
  fingerprint,
  foreignKey,
  segwitPayment,
  walletWrapper,
} from '@tests/unit/psbt-signing-wallet';

import { BITCOIN_API_BASE_URL_TESTNET3, type BitcoinNetworkModes } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { useRpcSendTransferActions } from './use-rpc-send-transfer-actions';

/**
 * A site's sendTransfer names the network: the coins the wallet picked are read
 * from that network's bitcoin API before they are signed. The real transaction
 * builder and the real signer run with a real account key.
 */

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams(),
  broadcast: vi.fn(),
  navigate: vi.fn(),
  approve: { current: (): unknown => undefined },
  context: vi.fn(),
}));
vi.mock('@app/common/initial-search-params', () => ({
  get initialSearchParams() {
    return mocks.params;
  },
}));
vi.mock('react-router', async importOriginal => ({
  ...(await importOriginal<object>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@app/components/rpc-transaction-request/get-transaction-actions', () => ({
  getTransactionActions: ({ onApprove }: { onApprove(): unknown }) => {
    mocks.approve.current = onApprove;
    return [];
  },
}));
vi.mock('@app/features/fee-editor/fee-editor.context', () => ({
  useFeeEditorContext: () => ({
    availableBalance: createMoney(100_000, 'BTC'),
    selectedFee: { feeRate: 2 },
  }),
}));
vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBitcoinBroadcastTransaction: () => ({ broadcastTx: mocks.broadcast }),
}));
vi.mock('./rpc-send-transfer.context', () => ({ useRpcSendTransferContext: mocks.context }));

const txid = 'ab'.repeat(32);
const value = 50_000;
const apis = {
  mainnet: 'https://api.ordpool.space/api',
  testnet: BITCOIN_API_BASE_URL_TESTNET3,
};

function output(mode: BitcoinNetworkModes) {
  return {
    scriptpubkey: bytesToHex(segwitPayment().script),
    scriptpubkey_address: segwitPayment(mode).address,
    value,
  };
}

async function approve(mode: 'mainnet' | 'testnet', answer: EsploraAnswer | undefined) {
  mocks.params = new URLSearchParams({ network: mode });
  const api = esploraTxFetch(answer === undefined ? {} : { [apis[mode]]: { [txid]: answer } });
  vi.stubGlobal('fetch', api.fetch);
  const recipient = btc.p2wpkh(
    foreignKey.publicKey,
    mode === 'mainnet' ? btc.NETWORK : btc.TEST_NETWORK
  ).address;
  mocks.context.mockReturnValue({
    amount: createMoney(10_000, 'BTC'),
    documentId: 'DOC',
    isLoadingBalance: false,
    recipients: [{ address: recipient, amount: createMoney(10_000, 'BTC') }],
    requestId: 'request',
    tabId: 1,
    utxos: [
      {
        txid,
        vout: 0,
        value,
        address: segwitPayment(mode).address,
        path: "m/84'/0'/0'/0/0",
        keyOrigin: `${fingerprint}/84'/0'/0'/0/0`,
      },
    ],
  });
  renderHook(() => useRpcSendTransferActions(), { wrapper: walletWrapper() });
  mocks.approve.current();
  await waitFor(() =>
    expect(mocks.broadcast.mock.calls.length + mocks.navigate.mock.calls.length).toBe(1)
  );
  return api.calls;
}
function shownError() {
  return String(mocks.navigate.mock.calls[0]?.[1]?.state?.error);
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('sendTransfer on the network the request names', () => {
  it.each(['mainnet', 'testnet'] as const)('signs and broadcasts coins %s has', async mode => {
    const calls = await approve(mode, [output(mode)]);
    expect(shownError()).toBe('undefined');
    expect(calls).toEqual([`${apis[mode]}/tx/${txid}`]);
    const [{ tx }] = mocks.broadcast.mock.calls[0];
    expect(btc.Transaction.fromRaw(Buffer.from(tx, 'hex')).inputsLength).toBe(1);
  });

  it.each<[string, EsploraAnswer | undefined, string]>([
    [
      'is not there',
      undefined,
      'This request is for Testnet3, but a coin in it could not be found there, so nothing was signed.',
    ],
    [
      'has an address of another network',
      [output('mainnet')],
      'This request describes a coin differently than the network does, so nothing was signed.',
    ],
    [
      'cannot be read',
      503,
      'The coins in this request could not be checked, so nothing was signed. Try again in a moment.',
    ],
  ])('signs nothing when a picked coin %s', async (_, answer, sentence) => {
    await approve('testnet', answer);
    expect(shownError()).toContain(sentence);
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });

  it('signs nothing on mainnet when a picked coin differs', async () => {
    await approve('mainnet', [{ ...output('mainnet'), value: 1 }]);
    expect(shownError()).toContain('describes a coin differently than the network does');
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });
});
