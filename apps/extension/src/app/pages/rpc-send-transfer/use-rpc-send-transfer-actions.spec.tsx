// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  type EsploraAnswer,
  esploraTransaction,
  esploraTxFetch,
} from '@tests/unit/esplora-tx-fetch';
import {
  fingerprint,
  foreignKey,
  segwitPayment,
  walletWrapper,
} from '@tests/unit/psbt-signing-wallet';
import { requestWindow } from '@tests/unit/request-window';

import { BITCOIN_API_BASE_URL_TESTNET3, type BitcoinNetworkModes } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { keepRequest, requestKeyParam } from '@shared/messaging/answer-on-window-close';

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
  cancel: { current: (): unknown => undefined },
  closeWindow: vi.fn(),
  context: vi.fn(),
  actions: vi.fn(),
  areFeesCurrent: true,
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
vi.mock('@shared/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  closeWindow: mocks.closeWindow,
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@app/components/rpc-transaction-request/get-transaction-actions', () => ({
  getTransactionActions: ({
    onApprove,
    onCancel,
    ...state
  }: Record<'onApprove' | 'onCancel', () => unknown>) => {
    mocks.approve.current = onApprove;
    mocks.cancel.current = onCancel;
    mocks.actions(state);
    return [];
  },
}));
vi.mock('@app/features/fee-editor/fee-editor.context', () => ({
  useFeeEditorContext: () => ({
    availableBalance: createMoney(100_000, 'BTC'),
    selectedFee: { feeRate: 2 },
    areFeesCurrent: mocks.areFeesCurrent,
  }),
}));
vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBitcoinBroadcastTransaction: () => ({ broadcastTx: mocks.broadcast }),
}));
vi.mock('@app/query/bitcoin/transaction/use-check-taproot-utxos', () => ({
  useCheckTaprootUtxos: () => ({ checkIfInputsIncludeTaproot: () => Promise.resolve(false) }),
}));
vi.mock('./rpc-send-transfer.context', () => ({ useRpcSendTransferContext: mocks.context }));

const requestKey = 'request-key';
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

/** Opens the page of a request on the network `mode` names. */
function openPage(mode: 'mainnet' | 'testnet', fetchTx: typeof fetch) {
  mocks.params = new URLSearchParams({ network: mode, [requestKeyParam]: requestKey });
  vi.stubGlobal('fetch', fetchTx);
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
  return renderHook(() => useRpcSendTransferActions(), { wrapper: walletWrapper() });
}

async function approve(mode: 'mainnet' | 'testnet', answer: EsploraAnswer | undefined) {
  const api = esploraTxFetch(answer === undefined ? {} : { [apis[mode]]: { [txid]: answer } });
  openPage(mode, api.fetch);
  mocks.approve.current();
  await waitFor(() =>
    expect(mocks.broadcast.mock.calls.length + mocks.navigate.mock.calls.length).toBe(1)
  );
  return api.calls;
}
function shownError() {
  return String(mocks.navigate.mock.calls[0]?.[1]?.state?.error);
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.areFeesCurrent = true;
  vi.stubGlobal('chrome', requestWindow().chrome);
  // The background kept the request before its window opened.
  const frame = { documentId: 'DOC', tabId: 1 };
  await keepRequest(requestKey, { frame, response: 'rejected', ifUnreadable: 'unknown' });
});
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
      'The coins in this request could not be checked, so nothing was signed. Start the request again from the site.',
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

describe('an approval of a sendTransfer', () => {
  /** Approves, with the answer of the network held back. */
  function approveWhileTheCoinIsRead(also: () => unknown) {
    const held = Promise.withResolvers<Response>();
    const reads = vi.fn(() => held.promise);
    const { unmount } = openPage('mainnet', reads);
    act(() => {
      void mocks.approve.current();
      also();
    });
    async function answer() {
      const response = Response.json(esploraTransaction(txid, [output('mainnet')]));
      held.resolve(response);
      await waitFor(() => expect(response.bodyUsed).toBe(true));
      await act(() => new Promise(resolve => setTimeout(resolve)));
    }
    return { reads, unmount, answer };
  }

  it('makes one transaction for two clicks', async () => {
    const { reads, answer } = approveWhileTheCoinIsRead(() => mocks.approve.current());
    await answer();
    expect(reads).toHaveBeenCalledTimes(1);
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
  });

  it('goes on when Cancel is pressed after it', async () => {
    const { answer } = approveWhileTheCoinIsRead(() => mocks.cancel.current());
    await answer();
    expect(mocks.closeWindow).not.toHaveBeenCalled();
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
  });

  it('signs nothing when the page was closed during the read', async () => {
    const { reads, unmount, answer } = approveWhileTheCoinIsRead(() => undefined);
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
    unmount();
    await answer();
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('ends with Cancel before it', () => {
    openPage('mainnet', () => Promise.reject(new Error('not asked')));
    mocks.cancel.current();
    expect(mocks.closeWindow).toHaveBeenCalledTimes(1);
  });
});

describe('the transaction a sendTransfer shows', () => {
  const otherTxid = 'cd'.repeat(32);
  const api = esploraTxFetch({
    [apis.mainnet]: { [txid]: [output('mainnet')], [otherTxid]: [output('mainnet')] },
  });

  /** Gives the open page other coins, by their transaction ids, and renders it again. */
  function changeCoins(page: ReturnType<typeof openPage>, txids: string[]) {
    const context = mocks.context();
    const [coin] = context.utxos;
    mocks.context.mockReturnValue({
      ...context,
      utxos: txids.map(id => ({ ...coin, txid: id })),
    });
    page.rerender();
  }
  function approveOnce() {
    return act(async () => void (await mocks.approve.current()));
  }
  function lastActions() {
    return mocks.actions.mock.lastCall?.[0];
  }

  it('is shown again when other coins give the same fee, and signed at the next approval', async () => {
    const page = openPage('mainnet', api.fetch);
    const fee = page.result.current.shownFee;
    changeCoins(page, [otherTxid]);
    await approveOnce();
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(page.result.current.isChanged).toBe(true);
    expect(page.result.current.shownFee).toEqual(fee);

    await approveOnce();
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
    const signed = btc.Transaction.fromRaw(Buffer.from(mocks.broadcast.mock.calls[0][0].tx, 'hex'));
    expect(bytesToHex(signed.getInput(0).txid ?? new Uint8Array())).toBe(otherTxid);
  });

  it('is gone when the coins no longer cover the send, and back when they do', async () => {
    const page = openPage('mainnet', api.fetch);
    changeCoins(page, []);
    await approveOnce();
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(page.result.current).toMatchObject({ isChanged: false, isNotCovered: true });
    expect(lastActions()).toMatchObject({ isError: true });

    changeCoins(page, [otherTxid]);
    expect(page.result.current.isNotCovered).toBe(false);
    expect(lastActions()).toMatchObject({ isError: false, isApproveOff: false });
  });

  it('names the change that is part of its fee', () => {
    function pageWithACoinOf(coinValue: number) {
      const page = openPage('mainnet', api.fetch);
      const context = mocks.context();
      const [coin] = context.utxos;
      page.unmount();
      mocks.context.mockReturnValue({ ...context, utxos: [{ ...coin, value: coinValue }] });
      const { shownFee, droppedChange } = renderHook(() => useRpcSendTransferActions(), {
        wrapper: walletWrapper(),
      }).result.current;
      return { fee: shownFee?.amount.toNumber() ?? 0, droppedChange };
    }
    const { fee, droppedChange } = pageWithACoinOf(50_000);
    expect(droppedChange).toBe(0);
    expect(pageWithACoinOf(10_000 + fee + 293)).toEqual({ fee: fee + 293, droppedChange: 293 });
    expect(pageWithACoinOf(10_000 + fee + 294)).toEqual({ fee, droppedChange: 0 });
  });

  it('takes no approval while the fee rates are too old', async () => {
    const page = openPage('mainnet', api.fetch);
    await waitFor(() => expect(lastActions()).toMatchObject({ isApproveOff: false }));
    mocks.areFeesCurrent = false;
    page.rerender();
    expect(lastActions()).toMatchObject({ isError: false, isApproveOff: true });
    mocks.areFeesCurrent = true;
    page.rerender();
    expect(lastActions()).toMatchObject({ isApproveOff: false });
  });
});
