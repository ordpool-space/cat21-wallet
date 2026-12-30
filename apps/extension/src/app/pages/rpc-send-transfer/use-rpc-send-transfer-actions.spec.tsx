// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';
// Without it the window has not read what is stored, and signs nothing.
import '@tests/unit/window-reads-wallet';

import { useEffect } from 'react';
import { useStore } from 'react-redux';

import { bytesToHex } from '@noble/hashes/utils';
import type { Store } from '@reduxjs/toolkit';
import * as btc from '@scure/btc-signer';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  type EsploraAnswer,
  esploraTransaction,
  esploraTxFetch,
  sentTransaction,
} from '@tests/unit/esplora-tx-fetch';
import {
  fingerprint,
  foreignKey,
  segwitPayment,
  switchToSecondAccount,
  walletWrapper,
} from '@tests/unit/psbt-signing-wallet';
import { requestWindow } from '@tests/unit/request-window';
import { openWindow, scrollToEnd, scrollUp, setContentHeight } from '@tests/unit/scrolled-window';
import { followSendRecords } from '@tests/unit/send-records';
import { keepLog } from '@tests/unit/stored-log';
import { walletOfSend } from '@tests/unit/wallet-of-send';
import { AxiosError, AxiosHeaders } from 'axios';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';

import { BITCOIN_API_BASE_URL_TESTNET3, type BitcoinNetworkModes } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { SendRefusedError } from '@shared/cat21/send-refusals';
import { keepRequest, requestKeyParam } from '@shared/messaging/answer-on-window-close';
import { RouteUrls } from '@shared/route-urls';
import { RpcErrorMessage } from '@shared/rpc/methods/validation.utils';

import { readAgainInterval } from '@app/common/hooks/use-read-again-while-held';
import type { Fee } from '@app/features/fee-editor/fee-editor.context';
import { shownWallet } from '@app/routes/page-after-unlock';
import type { RootState } from '@app/store';
import { answerClosedRequests } from '@background/messaging/answer-closed-request';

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
  rates: { current: { low: { rate: 1 }, standard: { rate: 2 }, high: { rate: 3 } } },
  areFeesCurrent: true,
  setSelectedFee: vi.fn(),
  declinesTaproot: vi.fn(() => Promise.resolve(false)),
  touched: vi.fn(),
  openSends: vi.fn(),
  triesTo: vi.fn(),
}));
vi.mock('pino', async () => (await import('@tests/unit/stored-log')).pinoOfTheBrowser());
vi.mock('@shared/cat21/send-messages', async importOriginal => ({
  ...(await importOriginal<object>()),
  askTouchedAmong: (_connect: unknown, outpoints: string[]) => mocks.touched(outpoints),
  askOpenSends: () => mocks.openSends(),
  askTriesTo: () => mocks.triesTo(),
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
    fees: { standard: standardFee },
    selectedFee: mocks.context().selectedFee,
    onSetSelectedFee: mocks.setSelectedFee,
  }),
}));
// What the network answers now; null while the answer is too old.
vi.mock('@app/query/bitcoin/fees/current-fee-rates', async importOriginal => {
  function peek() {
    return mocks.areFeesCurrent ? mocks.rates.current : null;
  }
  return {
    ...(await importOriginal<object>()),
    useCurrentFeeRates: () => ({ rates: peek() ?? undefined }),
    useFeeRatesAtClick: () => ({ peek, readNow: peek }),
  };
});
vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBitcoinBroadcastTransaction: () => ({ broadcastTx: mocks.broadcast }),
}));
vi.mock('@app/query/bitcoin/transaction/use-check-taproot-utxos', () => ({
  useCheckTaprootUtxos: () => ({ checkIfInputsIncludeTaproot: mocks.declinesTaproot }),
}));
vi.mock('./rpc-send-transfer.context', () => ({ useRpcSendTransferContext: mocks.context }));

function fee(priority: Fee['priority'], feeRate: number): Fee {
  return { priority, feeRate, txFee: createMoney(0, 'BTC'), time: '' };
}
const standardFee = fee('standard', 2);

const requestKey = 'request-key';
const value = 50_000;
const apis = {
  mainnet: 'https://api.ordpool.space/api',
  testnet: BITCOIN_API_BASE_URL_TESTNET3,
};

function networkRates(low: number, standard: number, high: number) {
  return { low: { rate: low }, standard: { rate: standard }, high: { rate: high } };
}

function output(mode: BitcoinNetworkModes) {
  return {
    scriptpubkey: bytesToHex(segwitPayment().script),
    scriptpubkey_address: segwitPayment(mode).address,
    value,
  };
}

/** The script and the amount are the same on each network, so the txid is too. */
const txid = sentTransaction('ab'.repeat(32), [output('mainnet')]);

function coinOn(mode: 'mainnet' | 'testnet') {
  return {
    txid,
    vout: 0,
    value,
    address: segwitPayment(mode).address,
    path: "m/84'/0'/0'/0/0",
    keyOrigin: `${fingerprint}/84'/0'/0'/0/0`,
  };
}

let endOfPage: HTMLElement;
/** Opens the page of a request on the network `mode` names. */
let wallet: Store<RootState>;
/** The wallet, account and network each of these windows opens with. */
const sentFrom = walletOfSend();
type OpenPage = ReturnType<typeof openPage>;

function openPage(mode: 'mainnet' | 'testnet', fetchTx: typeof fetch, selectedFee = standardFee) {
  mocks.params = new URLSearchParams({ network: mode, [requestKeyParam]: requestKey });
  vi.stubGlobal('fetch', fetchTx);
  const recipient = btc.p2wpkh(
    foreignKey.publicKey,
    mode === 'mainnet' ? btc.NETWORK : btc.TEST_NETWORK
  ).address;
  mocks.context.mockReturnValue({
    amount: createMoney(10_000, 'BTC'),
    kept: { selectedFee: null, customFee: null, beforeEdit: null, shown: null },
    selectedFee,
    documentId: 'DOC',
    isLoadingBalance: false,
    recipients: [{ address: recipient, amount: createMoney(10_000, 'BTC') }],
    requestId: 'request',
    tabId: 1,
    utxos: [coinOn(mode)],
  });
  const nothing = { keptOut: 'nothing' };
  const page = renderHook(
    ({ keptOut }) => {
      wallet = useStore<RootState>();
      const actions = useRpcSendTransferActions({ keptOut });
      const { setContent, setEnd } = actions;
      useEffect(() => {
        setEnd(endOfPage);
        setContent(document.createElement('div'));
      }, [setContent, setEnd]);
      return actions;
    },
    { initialProps: nothing, wrapper: walletWrapper() }
  );
  return { ...page, rerender: (props = nothing) => page.rerender(props) };
}

/** The fee on the screen, in sats. */
function shownSats(page: ReturnType<typeof openPage>) {
  return page.result.current.shownFee?.amount.toNumber() ?? 0;
}

/** What the window's buttons were last made from. */
function lastActions() {
  return mocks.actions.mock.lastCall?.[0];
}
/** Gives the open page other coins, by their transaction ids, and renders it again. */
function changeCoins(page: ReturnType<typeof openPage>, txids: string[]) {
  mocks.context.mockReturnValue({
    ...mocks.context(),
    utxos: txids.map(id => ({ ...coinOn('mainnet'), txid: id })),
  });
  page.rerender();
}
function untilApproveIsOn() {
  return vi.waitFor(() => expect(lastActions().isApproveOff).toBe(false));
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

let site: ReturnType<typeof requestWindow>;
beforeEach(async () => {
  vi.clearAllMocks();
  openWindow();
  endOfPage = document.createElement('div');
  mocks.areFeesCurrent = true;
  mocks.touched.mockResolvedValue({ held: new Map(), freed: new Set() });
  // No earlier transaction; closed-request.spec.tsx has those.
  mocks.openSends.mockReset().mockResolvedValue([]);
  mocks.triesTo.mockReset().mockResolvedValue({ open: [], ended: [] });
  mocks.rates.current = networkRates(1, 2, 3);
  site = requestWindow();
  vi.stubGlobal('chrome', site.chrome);
  // The background kept the request before its window opened.
  const frame = { documentId: 'DOC', tabId: 1 };
  await keepRequest(requestKey, { frame, response: 'rejected', ifUnreadable: 'unknown' });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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
      'The coins in this request could not be checked just now, so nothing was signed. Start the request again from the site.',
    ],
  ])('signs nothing when a picked coin %s', async (_, answer, sentence) => {
    await approve('testnet', answer);
    expect(shownError()).toContain(sentence);
    expect(mocks.navigate.mock.calls[0][1].state).toMatchObject({
      title: 'Nothing was sent',
      body: 'The transaction was not signed.',
    });
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });

  it('signs nothing on mainnet when a picked coin differs', async () => {
    await approve('mainnet', [{ ...output('mainnet'), scriptpubkey_address: 'another' }]);
    expect(shownError()).toContain('describes a coin differently than the network does');
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });
});

describe('the error page of a sendTransfer', () => {
  function shownState() {
    return mocks.navigate.mock.calls[0][1].state;
  }

  it('says that nothing was sent, not that it was not signed, when a signed transaction stops in the wallet', async () => {
    const error = new Error('Not finalized');
    vi.spyOn(btc.Transaction.prototype, 'finalize').mockImplementationOnce(() => {
      throw error;
    });
    await approve('mainnet', [output('mainnet')]);
    expect(shownState()).toEqual({ error, title: 'Nothing was sent', body: '' });
    expect(mocks.broadcast).not.toHaveBeenCalled();
    // The site hears it when the window closes, and no refusal before.
    expect(site.answers).toEqual([]);
    expect(site.stored()).toContainEqual(
      expect.objectContaining({
        stage: 'signed',
        answer: {
          kind: 'answer',
          response: expect.objectContaining({
            error: expect.objectContaining({ message: RpcErrorMessage.ClosedBeforeSending }),
          }),
        },
      })
    );
  });

  it('sends the person back to the site when the wallet was locked after signing', async () => {
    const error = new SendRefusedError('locked');
    mocks.broadcast.mockImplementationOnce((args: { onError(e: Error): void }) =>
      Promise.resolve(args.onError(error))
    );
    openPage('mainnet', esploraTxFetch({ [apis.mainnet]: { [txid]: [output('mainnet')] } }).fetch);
    await act(async () => {
      await mocks.approve.current();
    });
    expect(shownState().error.message).toBe(
      'The wallet was locked or reloaded after this was signed, so nothing was sent. Start the request again from the site.'
    );
    await waitFor(() => expect(site.answers).toHaveLength(1));
    expect(site.answers[0]).toHaveProperty('error');
  });

  it('says the same when the signer fails, and the site hears at once that nothing is signed', async () => {
    const signer = vi.spyOn(btc.Transaction.prototype, 'signIdx').mockImplementation(() => {
      throw new Error('The signer failed');
    });
    await approve('mainnet', [output('mainnet')]);
    signer.mockRestore();
    expect(shownState()).toEqual({
      error: expect.any(Error),
      title: 'Nothing was sent',
      body: '',
    });
    expect(shownError()).toContain('could not be signed: The signer failed');
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(site.answers).toEqual([
      expect.objectContaining({
        error: expect.objectContaining({ message: RpcErrorMessage.RefusedByWallet }),
      }),
    ]);
  });

  it.each<[string, (error: Error) => (args: { onError(e: Error): void }) => Promise<void>]>([
    ['is told', error => args => Promise.resolve(args.onError(error))],
    ['ends with an error', error => () => Promise.reject(error)],
  ])('says neither once sending began, when it %s', async (_, failing) => {
    const error = new Error('No answer');
    mocks.broadcast.mockImplementationOnce(failing(error));
    openPage('mainnet', esploraTxFetch({ [apis.mainnet]: { [txid]: [output('mainnet')] } }).fetch);
    await act(async () => {
      await mocks.approve.current();
    });
    expect(shownState()).toEqual({ error });
  });

  /** Approves, and the sending ends with `error`. The lines of the stored log after it. */
  async function linesOfFailed(error: Error) {
    const lines = keepLog();
    mocks.broadcast.mockImplementationOnce((args: { onError(e: Error): void }) =>
      Promise.resolve(args.onError(error))
    );
    openPage('mainnet', esploraTxFetch({ [apis.mainnet]: { [txid]: [output('mainnet')] } }).fetch);
    await act(async () => {
      await mocks.approve.current();
    });
    function ofSending() {
      return lines().filter(([, message]) => message === 'Error broadcasting tx');
    }
    await waitFor(() => expect(ofSending()).toHaveLength(1));
    return ofSending();
  }

  const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  it.each<[string, Error, object]>([
    [
      'the outcome is unknown',
      new BroadcastOutcomeUnknownError(`broadcast HTTP 502: ${address} got 51000`),
      { error: 'BroadcastOutcomeUnknownError', status: 502, kind: 'broadcast-outcome-unknown' },
    ],
    [
      'the server answers with a list of coins',
      new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, null, {
        status: 400,
        statusText: '',
        data: { [address]: 51_000 },
        headers: {},
        config: { headers: new AxiosHeaders() },
      }),
      { error: 'AxiosError', status: 400, kind: 'unknown' },
    ],
    [
      'the fee is too low',
      new Error(`broadcast HTTP 400: min relay fee not met, 51000 < 141, ${address}`),
      { error: 'Error', status: 400, kind: 'fee-below-relay-minimum' },
    ],
    [
      'the coin is spent',
      new Error(`broadcast HTTP 400: bad-txns-inputs-missingorspent, ${address} 51000`),
      { error: 'Error', status: 400, kind: 'inputs-missing-or-spent' },
    ],
    [
      'the wallet was locked',
      new SendRefusedError('locked'),
      { error: 'SendRefusedError', reason: 'locked', kind: 'unknown' },
    ],
  ])(
    'leaves why in the stored log when %s, and no address and no amount',
    async (_, error, kept) => {
      expect(await linesOfFailed(error)).toEqual([['error', 'Error broadcasting tx', kept]]);
    }
  );

  it.each<[string, Error, string]>([
    [
      'the wallet',
      new SendRefusedError('locked'),
      'The wallet was locked or reloaded after this was signed, so nothing was sent. Start the request again from the site.',
    ],
    [
      'the node',
      new Error('broadcast HTTP 400: min relay fee not met'),
      'broadcast HTTP 400: min relay fee not met',
    ],
  ])(
    'has fixed words for a refusal of %s, and so has the answer to the site',
    async (_, error, shown) => {
      await linesOfFailed(error);
      expect(shownState().error.message).toBe(shown);
      await waitFor(() => expect(site.answers).toHaveLength(1));
      const told = { code: 4002, message: 'Failed to broadcast transaction' };
      expect(site.answers).toEqual([{ jsonrpc: '2.0', id: 'request', error: told }]);
    }
  );

  it('is told when the outcome of the sending is unknown', async () => {
    const error = new BroadcastOutcomeUnknownError('broadcast HTTP 502: bad gateway');
    mocks.broadcast.mockImplementationOnce((args: { onError(e: Error): void }) =>
      Promise.resolve(args.onError(error))
    );
    openPage('mainnet', esploraTxFetch({ [apis.mainnet]: { [txid]: [output('mainnet')] } }).fetch);
    await act(async () => {
      await mocks.approve.current();
    });
    expect(shownState()).toEqual({ error, isOutcomeUnknown: true, of: sentFrom });
  });

  /** Approves, and has `meanwhile` happen before the sending ends with `error`. */
  async function approveUntil(error: Error, meanwhile: (page: OpenPage) => void) {
    const sending = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    mocks.broadcast.mockImplementationOnce(async (args: { onError(e: Error): void }) => {
      sending.resolve();
      await answer.promise;
      args.onError(error);
    });
    const page = openPage(
      'mainnet',
      esploraTxFetch({ [apis.mainnet]: { [txid]: [output('mainnet')] } }).fetch
    );
    await act(async () => {
      void mocks.approve.current();
      await sending.promise;
    });
    act(() => meanwhile(page));
    await act(() => {
      answer.resolve();
      return answer.promise;
    });
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(1));
  }

  it('names the account and network of the click when the window is switched while it sends', async () => {
    const error = new BroadcastOutcomeUnknownError('no answer');
    let shownNow = sentFrom;
    await approveUntil(error, () => {
      wallet.dispatch(switchToSecondAccount);
      shownNow = shownWallet(wallet.getState());
    });
    expect(shownNow).not.toBe(sentFrom);
    expect(shownState()).toEqual({ error, isOutcomeUnknown: true, of: sentFrom });
  });

  it.each([
    [new BroadcastOutcomeUnknownError('no answer'), { isOutcomeUnknown: true }],
    [new Error('any other answer'), { isOutcomeUnknown: true }],
    [new SendRefusedError('locked'), { late: 'failed' }],
  ])('says it in few words once the page is gone: %s', async (error, told) => {
    await approveUntil(error, page => page.unmount());
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.SendBtcError, {
      replace: true,
      state: {
        ...told,
        of: sentFrom,
        ...('late' in told ? {} : { txid: expect.stringMatching(/^[0-9a-f]{64}$/u) }),
      },
    });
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
  const otherTxid = sentTransaction('cd'.repeat(32), [output('mainnet')]);
  const api = esploraTxFetch({
    [apis.mainnet]: { [txid]: [output('mainnet')], [otherTxid]: [output('mainnet')] },
  });

  function approveOnce() {
    return act(async () => void (await mocks.approve.current()));
  }

  it('is shown again when other coins give the same fee, and signed at the next approval', async () => {
    const page = openPage('mainnet', api.fetch);
    const fee = page.result.current.shownFee;
    changeCoins(page, [otherTxid]);
    await approveOnce();
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(page.result.current.change).toBe('coins');
    expect(page.result.current.shownFee).toEqual(fee);

    await approveOnce();
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
    const signed = btc.Transaction.fromRaw(Buffer.from(mocks.broadcast.mock.calls[0][0].tx, 'hex'));
    expect(bytesToHex(signed.getInput(0).txid ?? new Uint8Array())).toBe(otherTxid);
  });

  it('is approved once it is known which of its coins were signed for before', async () => {
    const read = Promise.withResolvers<unknown>();
    mocks.touched.mockReturnValue(read.promise);
    const page = openPage('mainnet', api.fetch);
    await waitFor(() => expect(mocks.touched).toHaveBeenCalled(), { timeout: 3_000 });
    // The first second of the page is over, and the read still holds the approval.
    await act(() => new Promise(resolve => setTimeout(resolve, 1_200)));
    expect(lastActions().isApproveOff).toBe(true);
    expect(mocks.touched.mock.calls).toEqual([[[`${txid}:0`]]]);
    await act(async () => {
      read.resolve({ held: new Map(), freed: new Set([`${txid}:0`]) });
      await read.promise;
    });
    await untilApproveIsOn();
    expect(page.result.current.isSignedBefore).toBe(true);
  });

  it('is gone when the coins no longer cover the send, and back when they do', async () => {
    const page = openPage('mainnet', api.fetch);
    changeCoins(page, []);
    await approveOnce();
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(page.result.current).toMatchObject({ change: null, isNotCovered: true });
    expect(lastActions()).toMatchObject({ isError: true });

    changeCoins(page, [otherTxid]);
    expect(page.result.current.isNotCovered).toBe(false);
    await untilApproveIsOn();
    expect(lastActions()).toMatchObject({ isError: false });
  });

  it('names the change that is part of its fee', () => {
    function pageWithACoinOf(coinValue: number) {
      const page = openPage('mainnet', api.fetch);
      const context = mocks.context();
      const [coin] = context.utxos;
      page.unmount();
      mocks.context.mockReturnValue({
        ...context,
        kept: { selectedFee: null, customFee: null, beforeEdit: null, shown: null },
        utxos: [{ ...coin, value: coinValue }],
      });
      const { shownFee, droppedChange } = renderHook(
        () => useRpcSendTransferActions({ keptOut: 'nothing' }),
        {
          wrapper: walletWrapper(),
        }
      ).result.current;
      return { fee: shownFee?.amount.toNumber() ?? 0, droppedChange };
    }
    const { fee, droppedChange } = pageWithACoinOf(50_000);
    expect(droppedChange).toBe(0);
    expect(pageWithACoinOf(10_000 + fee + 293)).toEqual({ fee: fee + 293, droppedChange: 293 });
    expect(pageWithACoinOf(10_000 + fee + 294)).toEqual({ fee, droppedChange: 0 });
  });
});

describe('a sendTransfer whose transaction cannot be built', () => {
  const api = esploraTxFetch({ [apis.mainnet]: { [txid]: [output('mainnet')] } });
  const noAnswer = new AxiosError('Network Error');
  const lasting = new Error('No input');
  function failBuilds(error: Error) {
    return vi.spyOn(btc.Transaction.prototype, 'addInput').mockImplementation(() => {
      throw error;
    });
  }
  function expectHeld(page: ReturnType<typeof openPage>, isPassing: boolean) {
    expect(page.result.current).toMatchObject({ buildFailure: { isPassing }, shownFee: null });
    expect(lastActions()).toMatchObject({ isApproveOff: true, isError: false });
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  }
  afterEach(() => void vi.restoreAllMocks());

  it.each([
    ['by itself', noAnswer],
    ['at "Try again"', noAnswer],
    ['with other coins', lasting],
  ])('shows no fee and holds Approve, and works again %s', async (how, error) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const failing = failBuilds(error);
    const page = openPage('mainnet', api.fetch);
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 1_100)));
    expectHeld(page, error === noAnswer);

    failing.mockRestore();
    if (how === 'by itself') await act(() => vi.advanceTimersByTimeAsync(readAgainInterval));
    else if (how === 'with other coins') changeCoins(page, ['cd'.repeat(32)]);
    else act(() => page.result.current.buildAgain());
    await untilApproveIsOn();
    expect(page.result.current.buildFailure).toBeNull();
    expect(shownSats(page)).toBeGreaterThan(0);
  });

  it('is not built again by itself for a lasting cause', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const failing = failBuilds(lasting);
    const page = openPage('mainnet', api.fetch);
    const builds = failing.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(2 * readAgainInterval));
    expect(failing).toHaveBeenCalledTimes(builds);
    expectHeld(page, false);
  });

  it('at the click: it is held, and Cancel gives the site its one refusal', async () => {
    const page = openPage('mainnet', api.fetch);
    await untilApproveIsOn();
    changeCoins(page, ['cd'.repeat(32)]);
    failBuilds(lasting);
    await act(async () => void (await mocks.approve.current()));
    expectHeld(page, false);
    expect(site.answers).toEqual([]);

    await expectOneRefusal('Cancel');
  });

  /** The person ends the request, and the site hears one refusal of it, also from a background that starts again. */
  async function expectOneRefusal(how: 'Cancel' | 'the frame of the window') {
    mocks.closeWindow.mockImplementationOnce(() => site.close());
    if (how === 'Cancel') mocks.cancel.current();
    else site.close();
    expect(site.isClosed()).toBe(true);
    // The background answers for a window that closed.
    answerClosedRequests();
    await waitFor(() => expect(site.answers).toEqual(['rejected']));
    answerClosedRequests();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(site.answers).toEqual(['rejected']);
  }

  it.each(['Cancel', 'the frame of the window'] as const)(
    'whose coins do not cover it keeps Cancel, and %s gives the site its one refusal',
    async how => {
      const page = openPage('mainnet', api.fetch);
      changeCoins(page, []);
      await act(async () => void (await mocks.approve.current()));
      expect(page.result.current.isNotCovered).toBe(true);
      expect(lastActions()).toMatchObject({ isError: true, isCancelKept: true });
      expect(site.answers).toEqual([]);
      await expectOneRefusal(how);
    }
  );

  it('shows no fee either while the coins do not cover the send', () => {
    const page = openPage('mainnet', api.fetch);
    page.unmount();
    mocks.context.mockReturnValue({
      ...mocks.context(),
      kept: { selectedFee: null, customFee: null, beforeEdit: null, shown: null },
      selectedFee: { ...standardFee, txFee: createMoney(300, 'BTC') },
      utxos: [],
    });
    const { result } = renderHook(() => useRpcSendTransferActions({ keptOut: 'nothing' }), {
      wrapper: walletWrapper(),
    });
    expect(result.current).toMatchObject({ isNotCovered: true, shownFee: null });
  });
});

describe('the age of the fee a sendTransfer shows', () => {
  const MINUTE = 60_000;
  const START = new Date('2026-12-22T12:00:00Z').getTime();
  const api = esploraTxFetch({ [apis.mainnet]: { [txid]: [output('mainnet')] } });

  function openAt(selectedFee?: Fee) {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    return openPage('mainnet', api.fetch, selectedFee);
  }
  function approveAt(ms: number) {
    vi.setSystemTime(START + ms);
    return act(async () => void (await mocks.approve.current()));
  }
  /** The fee the posted transaction pays, which has a change output. */
  function postedFee() {
    const [{ tx }] = mocks.broadcast.mock.calls[0];
    const { outputsLength, ...signed } = readSigned(tx);
    expect(outputsLength).toBe(2);
    return signed.fee;
  }
  function readSigned(tx: string) {
    const signed = btc.Transaction.fromRaw(Buffer.from(tx, 'hex'));
    let sent = 0;
    for (let i = 0; i < signed.outputsLength; i++) sent += Number(signed.getOutput(i).amount);
    return { fee: value - sent, outputsLength: signed.outputsLength };
  }

  it('is ten minutes at the most: the first approval within it signs what is shown', async () => {
    const page = openAt();
    const shown = shownSats(page);
    mocks.rates.current = networkRates(10, 20, 30);
    page.rerender();
    expect(page.result.current.shownRate).toBe(2);
    await approveAt(10 * MINUTE);
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
    expect(postedFee()).toBe(shown);
  });

  it.each([
    ['after ten minutes', 10 * MINUTE + 1],
    ['when the clock was set back', -MINUTE],
  ])('%s the approval shows the fee at the present rate, valid from then', async (_, at) => {
    const page = openAt();
    const before = shownSats(page);
    mocks.rates.current = networkRates(10, 20, 30);
    await approveAt(at);
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(page.result.current).toMatchObject({ change: 'rates', shownRate: 20 });
    const shown = shownSats(page);
    expect(shown).toBeGreaterThan(before);

    mocks.rates.current = networkRates(11, 21, 31);
    await approveAt(at + 9 * MINUTE);
    expect(postedFee()).toBe(shown);
  });

  it('asks for no second approval when the rate is the same after it', async () => {
    openAt();
    await approveAt(60 * MINUTE);
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
  });

  it('starts anew when it is calculated again without a change', async () => {
    const page = openAt();
    // The warning about taproot coins is declined, so the request stays open.
    mocks.declinesTaproot.mockResolvedValueOnce(true);
    await approveAt(60 * MINUTE);
    mocks.rates.current = networkRates(10, 20, 30);
    await approveAt(69 * MINUTE);
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
    expect(page.result.current.change).toBeNull();
  });

  it('names something else to approve with every new fee, and only then', async () => {
    const page = openAt();
    const seen = [lastActions().shown];
    for (const [index, at] of [11, 22].entries()) {
      mocks.rates.current = networkRates(10 + index, 20 + index, 30 + index);
      page.rerender();
      expect(lastActions().shown).toBe(seen[index]);
      await approveAt(at * MINUTE);
      seen.push(lastActions().shown);
    }
    expect(new Set(seen).size).toBe(3);
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });

  it('takes no approval in the first second of the page and of a new fee, and then only a new press', async () => {
    const { getTransactionActions } = await vi.importActual<
      typeof import('@app/components/rpc-transaction-request/get-transaction-actions')
    >('@app/components/rpc-transaction-request/get-transaction-actions');
    function buttons() {
      return (
        <>
          {getTransactionActions({
            ...lastActions(),
            onApprove: () => mocks.approve.current(),
            onCancel: () => undefined,
          })}
        </>
      );
    }
    function button() {
      return screen.getByRole<HTMLButtonElement>('button', { name: 'Approve' });
    }
    async function click(detail: number) {
      await act(async () => {
        fireEvent.click(button(), { detail });
        await Promise.resolve();
      });
    }
    openAt();
    await untilApproveIsOn();
    const row = render(buttons());
    // A new fee at each of the first two, and none at the third.
    for (const [index, at] of [11, 22, 23].entries()) {
      expect(button().disabled).toBe(true);
      await waitFor(() => expect(button().disabled).toBe(false), { timeout: 3_000 });
      mocks.rates.current = networkRates(10 + index, 20 + index, 30 + index);
      vi.setSystemTime(START + at * MINUTE);
      await click(2);
      expect(mocks.broadcast).not.toHaveBeenCalled();
      const { shown } = lastActions();
      await click(1);
      if (index === 2) break;
      await vi.waitFor(() => expect(lastActions().shown).not.toBe(shown));
      await untilApproveIsOn();
      row.rerender(buttons());
    }
    await vi.waitFor(() => expect(mocks.broadcast).toHaveBeenCalledTimes(1));
    // It waits for the second before a press three times.
  }, 20_000);

  it.each([
    ['slow', 10],
    ['fast', 30],
  ] as const)('keeps the option %s', async (priority, rate) => {
    const page = openAt(fee(priority, 5));
    mocks.rates.current = networkRates(10, 20, 30);
    await approveAt(11 * MINUTE);
    expect(page.result.current).toMatchObject({ change: 'rates', shownRate: rate });
    expect(mocks.setSelectedFee).not.toHaveBeenCalled();
  });

  it('keeps a typed rate, up to its present bound', async () => {
    const page = openAt(fee('custom', 5));
    mocks.rates.current = networkRates(0.1, 0.1, 0.1);
    await approveAt(11 * MINUTE);
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
    expect(page.result.current).toMatchObject({ change: null, shownRate: 5 });
  });

  it('counts a typed rate above its present bound as not chosen', async () => {
    const page = openAt(fee('custom', 6));
    mocks.rates.current = networkRates(0.1, 0.1, 0.1);
    await approveAt(11 * MINUTE);
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(page.result.current).toMatchObject({ change: 'rates', shownRate: 0.1 });
    expect(mocks.setSelectedFee).toHaveBeenCalledWith(standardFee);
  });

  it('takes no approval after it while the fee rates are too old', async () => {
    const page = openAt();
    await untilApproveIsOn();
    mocks.areFeesCurrent = false;
    vi.setSystemTime(START + 10 * MINUTE + 1);
    page.rerender();
    expect(lastActions()).toMatchObject({ isError: false, isApproveOff: true });
    expect(page.result.current.isWaitingForRates).toBe(true);
    await approveAt(11 * MINUTE);
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(page.result.current).toMatchObject({ change: null, shownRate: 2 });

    mocks.areFeesCurrent = true;
    page.rerender();
    expect(lastActions()).toMatchObject({ isApproveOff: false });
  });

  it('takes an approval within it, also when the fee rates are too old by then', async () => {
    const page = openAt();
    await untilApproveIsOn();
    mocks.areFeesCurrent = false;
    vi.setSystemTime(START + 9 * MINUTE);
    page.rerender();
    expect(lastActions()).toMatchObject({ isApproveOff: false });
    expect(page.result.current.isWaitingForRates).toBe(false);
    await approveAt(10 * MINUTE);
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
  });

  it('has the present rate whenever the coins change', async () => {
    const page = openAt();
    for (let i = 1; i <= 5; i++) {
      mocks.rates.current = networkRates(i, 10 * i, 20 * i);
      changeCoins(page, [`${i}`.repeat(64)]);
      await approveAt(i * 9.9 * MINUTE);
      expect(page.result.current).toMatchObject({ change: 'both', shownRate: 10 * i });
    }
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });

  it('is not extended by a change of the coins without current fee rates', async () => {
    const page = openAt();
    mocks.areFeesCurrent = false;
    changeCoins(page, ['cd'.repeat(32)]);
    await approveAt(9 * MINUTE);
    expect(page.result.current).toMatchObject({ change: 'coins', shownRate: 2 });
    expect(page.result.current.isWaitingForRates).toBe(false);
    vi.setSystemTime(START + 10 * MINUTE + 1);
    page.rerender();
    expect(page.result.current.isWaitingForRates).toBe(true);
    await approveAt(11 * MINUTE);
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });

  it('keeps a typed rate when the coins change', async () => {
    const page = openAt(fee('custom', 5));
    mocks.rates.current = networkRates(10, 20, 30);
    changeCoins(page, ['cd'.repeat(32)]);
    await approveAt(9 * MINUTE);
    expect(page.result.current).toMatchObject({ change: 'coins', shownRate: 5 });
  });

  it('says so when the coins changed too', async () => {
    const page = openAt();
    changeCoins(page, ['cd'.repeat(32)]);
    mocks.rates.current = networkRates(10, 20, 30);
    await approveAt(11 * MINUTE);
    expect(page.result.current.change).toBe('both');
  });

  it('goes on while the window checks the coins again', async () => {
    const page = openAt();
    page.unmount();
    vi.setSystemTime(START + 5 * MINUTE);
    mocks.rates.current = networkRates(10, 20, 30);
    const again = renderHook(() => useRpcSendTransferActions({ keptOut: 'nothing' }), {
      wrapper: walletWrapper(),
    });
    expect(again.result.current.shownRate).toBe(2);
    await approveAt(11 * MINUTE);
    expect(again.result.current).toMatchObject({ change: 'rates', shownRate: 20 });
  });

  it('begins anew with another choice, at the present rate of it', () => {
    openAt().unmount();
    mocks.rates.current = networkRates(10, 20, 30);
    mocks.context.mockReturnValue({ ...mocks.context(), selectedFee: fee('fast', 29) });
    const again = renderHook(() => useRpcSendTransferActions({ keptOut: 'nothing' }), {
      wrapper: walletWrapper(),
    });
    expect(again.result.current).toMatchObject({ change: null, shownRate: 30 });
  });
});

describe('the end of the page of a sendTransfer', () => {
  const MINUTE = 60_000;
  const START = new Date('2026-12-22T12:00:00Z').getTime();
  const api = esploraTxFetch({ [apis.mainnet]: { [txid]: [output('mainnet')] } });
  type Page = ReturnType<typeof openPage>;

  beforeEach(() => openWindow({ isInView: false }));

  /** The page once its coins are read: "Approve" waits for the end alone. */
  async function openUnseen() {
    const page = openPage('mainnet', api.fetch);
    await waitFor(() => expect(page.result.current.isToScroll).toBe(true));
    return page;
  }
  function expectHeld(page: Page) {
    const { endId, isToScroll } = page.result.current;
    expect(isToScroll).toBe(true);
    expect(lastActions()).toMatchObject({ isApproveOff: true, approveDescribedBy: endId });
  }
  function expectFree(page: Page) {
    expect(page.result.current.isToScroll).toBe(false);
    expect(lastActions()).toMatchObject({ isApproveOff: false, approveDescribedBy: undefined });
  }

  it('is seen before anything is approved', async () => {
    const page = await openUnseen();
    expectHeld(page);
    act(scrollToEnd);
    expectFree(page);
  });

  it('is in the window at once on a short page', async () => {
    openWindow();
    const page = openPage('mainnet', api.fetch);
    await untilApproveIsOn();
    expectFree(page);
  });

  it.each([false, true])(
    'counts for the coins that are kept out, and again for others unless it is in view (%s)',
    async isInView => {
      const page = await openUnseen();
      act(scrollToEnd);
      openWindow({ isInView });
      page.rerender({ keptOut: 'nothing' });
      expectFree(page);
      page.rerender({ keptOut: 'one coin' });
      if (isInView) expectFree(page);
      else expectHeld(page);
    }
  );

  it('counts for the transaction on the page, and again for another', async () => {
    const otherTxid = sentTransaction('cd'.repeat(32), [output('mainnet')]);
    const page = await openUnseen();
    act(scrollToEnd);
    openWindow({ isInView: false });
    changeCoins(page, [otherTxid]);
    await act(async () => void (await mocks.approve.current()));
    expect(page.result.current.change).toBe('coins');
    await waitFor(() => expectHeld(page));
    act(scrollToEnd);
    expectFree(page);
  });

  it('counts again below a notice of an earlier transaction that comes later', async () => {
    const recordsChange = followSendRecords();
    const page = await openUnseen();
    act(scrollToEnd);
    expectFree(page);
    openWindow({ isInView: false });
    mocks.openSends.mockResolvedValue([{ state: 'sending', txid: 'ef'.repeat(32), at: 1 }]);
    recordsChange();
    await waitFor(() => expect(page.result.current.earlierPayment.found).toBe('elsewhere'));
    expectHeld(page);
    act(scrollToEnd);
    expectFree(page);
  });

  it('counts for nothing before the first answer about earlier transactions', async () => {
    const answer = Promise.withResolvers<object>();
    mocks.triesTo.mockReturnValue(answer.promise);
    openWindow();
    const page = openPage('mainnet', api.fetch);
    await waitFor(() => expect(mocks.touched).toHaveBeenCalled());
    await act(async () => void (await mocks.touched.mock.results[0].value));
    expect(page.result.current.earlierPayment.isReading).toBe(true);
    expect(page.result.current.isToScroll).toBe(false);
    expect(lastActions()).toMatchObject({ isApproveOff: true, approveDescribedBy: undefined });

    act(scrollUp);
    await act(async () => {
      answer.resolve({ open: [], ended: [] });
      await answer.promise;
    });
    await waitFor(() => expectHeld(page));
    act(scrollToEnd);
    expectFree(page);
  });

  it('is seen again when lines push it out of view', async () => {
    const page = await openUnseen();
    act(() => setContentHeight(endOfPage, 300));
    act(scrollToEnd);
    openWindow({ isInView: false });
    act(() => setContentHeight(endOfPage, 320));
    expectHeld(page);
  });

  it.each<[string, () => void]>([
    ['the fee rates are too old', () => vi.setSystemTime(START + 11 * MINUTE)],
    [
      'what is known of its coins is read',
      () => mocks.touched.mockReturnValue(new Promise(() => undefined)),
    ],
  ])('is not named while %s', async (_, hold) => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    hold();
    mocks.areFeesCurrent = false;
    const page = openPage('mainnet', api.fetch);
    await waitFor(() => expect(mocks.touched).toHaveBeenCalled());
    expect(lastActions()).toMatchObject({ isApproveOff: true, approveDescribedBy: undefined });
    expect(page.result.current.isToScroll).toBe(false);
  });

  it.each([
    ['the end is seen first', true],
    ['the page is open for long first', false],
  ])('comes before the second of a deliberate press: %s', async (_, isSeenFirst) => {
    const { getTransactionActions } = await vi.importActual<
      typeof import('@app/components/rpc-transaction-request/get-transaction-actions')
    >('@app/components/rpc-transaction-request/get-transaction-actions');
    await openUnseen();
    if (isSeenFirst) act(scrollToEnd);
    vi.useFakeTimers();
    function buttons() {
      return (
        <>
          {getTransactionActions({
            ...lastActions(),
            onApprove: () => mocks.approve.current(),
            onCancel: () => undefined,
          })}
        </>
      );
    }
    function isOff() {
      return screen.getByRole<HTMLButtonElement>('button', { name: 'Approve' }).disabled;
    }
    const row = render(buttons());
    if (!isSeenFirst) {
      act(() => void vi.advanceTimersByTime(5_000));
      expect(isOff()).toBe(true);
      act(scrollToEnd);
      row.rerender(buttons());
    }
    act(() => void vi.advanceTimersByTime(999));
    expect(isOff()).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(isOff()).toBe(false);
  });
});
