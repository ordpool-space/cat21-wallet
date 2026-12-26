// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { useDispatch } from 'react-redux';
import { Route, Routes, useNavigationType } from 'react-router';

import { bytesToHex } from '@noble/hashes/utils';
import * as RadixTooltip from '@radix-ui/react-tooltip';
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
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { hold } from '@tests/unit/approve-without-hold';
import {
  type EsploraAnswer,
  esploraTransaction,
  esploraTxFetch,
  sentTransaction,
} from '@tests/unit/esplora-tx-fetch';
import {
  fingerprint,
  foreignKey,
  psbtOf,
  segwitKey,
  segwitPayment,
  switchToSecondAccount,
  walletWrapper,
} from '@tests/unit/psbt-signing-wallet';
import { requestWindow } from '@tests/unit/request-window';
import { openWindow } from '@tests/unit/scrolled-window';
import { sendingWorker } from '@tests/unit/sending-worker';
import { givePagesTime } from '@tests/unit/whole-page';
import { it as vitestIt } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { errorPageState } from '@shared/cat21/outcome-unknown';
import {
  deliverKeptAnswer,
  forgetRequest,
  keepAnswerOnClose,
  requestKeyParam,
  takeAnswer,
  takeApproval,
} from '@shared/messaging/answer-on-window-close';
import { RouteUrls } from '@shared/route-urls';
import { OWN_SENDS_KEY } from '@shared/storage/own-sends-keys';

import { EarlierTryNotice } from '@app/components/earlier-try-notice';
import { cleanScan } from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import { useRpcSendTransferActions } from '@app/pages/rpc-send-transfer/use-rpc-send-transfer-actions';
import { RpcSignPsbt } from '@app/pages/rpc-sign-psbt/rpc-sign-psbt';
import { useBitcoinBroadcastTransaction } from '@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction';
import { answerClosedRequests } from '@background/messaging/answer-closed-request';
import { openRequestToApprove } from '@background/messaging/rpc-request-utils';

/**
 * What the site hears when the window of its signPsbt or sendTransfer closes:
 * the real page, signer and broadcast on one side, the real background on the
 * other. The bitcoin API is answered at `fetch` and at the client's broadcast.
 */

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams(),
  popup: vi.fn(),
  post: vi.fn(),
  holdsTaproot: vi.fn(),
  closeWindow: vi.fn(),
}));
// No scan ran yet: the wallet knows its addresses from its keys alone.
vi.mock('@leather.io/services', async importOriginal => ({
  ...(await importOriginal<object>()),
  getAddressScanService: () => ({ highestUsedIndices: () => ({ receive: -1, change: -1 }) }),
}));
vi.mock('@app/common/initial-search-params', () => ({
  get initialSearchParams() {
    return mocks.params;
  },
}));
vi.mock('@background/popup', () => ({ popup: mocks.popup }));
vi.mock('@app/features/plain-send-coins/classify-coin', () => ({
  classifyOutpointAt: () => Promise.resolve(cleanScan),
}));
vi.mock('@app/features/container/headers/popup.header', () => ({
  PopupHeader: ({ isSwitchAccountOff }: { isSwitchAccountOff?: boolean }) => (
    <output data-testid="switch-account">{isSwitchAccountOff ? 'off' : 'on'}</output>
  ),
}));
vi.mock('@app/query/common/compliance-checker/compliance-checker.query', () => ({
  useBreakOnNonCompliantEntity: () => undefined,
}));
vi.mock('@app/routes/hooks/use-on-tab-closed', () => ({ useOnOriginTabClose: () => undefined }));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => undefined,
  useCalculateBitcoinFiatValue: () => () => undefined,
}));
vi.mock('@app/query/bitcoin/transaction/use-check-taproot-utxos', () => ({
  useCheckTaprootUtxos: () => ({ checkIfInputsIncludeTaproot: mocks.holdsTaproot }),
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ refetchUtxos: vi.fn() }),
}));
vi.mock('@app/features/fee-editor/fee-editor.context', () => ({
  useFeeEditorContext: () => ({
    availableBalance: createMoney(100_000, 'BTC'),
    fees: { standard: standardFee },
    selectedFee: standardFee,
    onSetSelectedFee: () => undefined,
  }),
}));
// Without the first second in which the page takes no press, unless a test is about it.
vi.mock(
  '@app/features/shown-fee/use-deliberate-press',
  () => import('@tests/unit/approve-without-hold')
);
// The network's rates are current and stay the same.
vi.mock('@app/query/bitcoin/fees/current-fee-rates', async importOriginal => {
  function peek() {
    return { low: { rate: 1 }, standard: { rate: 2 }, high: { rate: 3 } };
  }
  return {
    ...(await importOriginal<object>()),
    useCurrentFeeRates: () => ({ rates: peek() }),
    useFeeRatesAtClick: () => ({ peek, readNow: peek }),
  };
});
vi.mock('@app/pages/rpc-send-transfer/rpc-send-transfer.context', () => ({
  useRpcSendTransferContext: () => sendTransferContext,
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@shared/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  closeWindow: mocks.closeWindow,
}));

givePagesTime();

const api = 'https://api.ordpool.space/api';
const value = 50_000;
const own = segwitPayment();
const ownOutput = {
  scriptpubkey: bytesToHex(own.script),
  scriptpubkey_address: own.address,
  value,
};
/** How another network lists it: the wallet refuses it. */
const differingOutput = { ...ownOutput, scriptpubkey_address: 'another' };
const txid = sentTransaction('ab'.repeat(32), [ownOutput]);
const recipient = btc.p2wpkh(foreignKey.publicKey).address;
const requestId = 'request';
/** How every PSBT begins, in hex. */
const psbtMagic = '70736274ff';
const documentId = 'DOC';
const tabId = 7;
const standardFee = { priority: 'standard', feeRate: 2 };
const sendTransferContext = {
  amount: createMoney(10_000, 'BTC'),
  documentId,
  isLoadingBalance: false,
  // What the window holds; every test opens its own.
  get kept() {
    return { selectedFee: null, customFee: null, beforeEdit: null, shown: null };
  },
  recipients: [{ address: recipient, amount: createMoney(10_000, 'BTC') }],
  requestId,
  tabId,
  utxos: [
    {
      txid,
      vout: 0,
      value,
      address: own.address,
      path: "m/84'/0'/0'/0/0",
      keyOrigin: `${fingerprint}/84'/0'/0'/0/0`,
    },
  ],
};
/** Leaves a usual fee. */
const paid = { script: btc.p2wpkh(foreignKey.publicKey).script, amount: BigInt(value) - 1_000n };
const foreignInput = {
  txid: 'cd'.repeat(32),
  index: 0,
  witnessUtxo: { script: btc.p2wpkh(foreignKey.publicKey).script, amount: 5_000n },
};

type Body<T extends unknown[]> = (...args: T) => Promise<void>;
/** The test that is under way; it goes on when it ran out of time. */
let running: Promise<void> = Promise.resolve();
function tracked<T extends unknown[]>(body: Body<T>): Body<T> {
  return (...args) => {
    running = body(...args);
    return running;
  };
}
/**
 * The tests of this file share the page, the browser and the network, so each
 * one starts after the one before it has ended, also when that ran out of time.
 */
const it = Object.assign((name: string, body: Body<[]>) => vitestIt(name, tracked(body)), {
  each:
    <T extends unknown[]>(cases: T[]) =>
    (name: string, body: Body<T>) =>
      vitestIt.each(cases)(name, tracked<T>(body)),
});

type Method = 'signPsbt' | 'sendTransfer';
const network: Record<string, EsploraAnswer> = {};
let browser: ReturnType<typeof requestWindow>;
let worker: ReturnType<typeof sendingWorker>;

/** Switches the wallet to its second account, as another window can. */
function SwitchAccount() {
  const dispatch = useDispatch();
  return <button onClick={() => dispatch(switchToSecondAccount)}>Second account</button>;
}

function SendTransfer() {
  const { approverActions, earlierPayment, endReason, setEnd } = useRpcSendTransferActions({
    keptOut: 'nothing',
  });
  return (
    <>
      <div ref={setEnd} />
      {endReason}
      <EarlierTryNotice earlier={earlierPayment} next="payment" />
      {approverActions}
    </>
  );
}

/** The page after the request, with the way it was reached. */
function NextPage() {
  return <output data-testid="next-page">{useNavigationType()}</output>;
}

/** The background opens the request, and its page shows it. */
async function openRequest(
  method: Method,
  {
    isComplete = true,
    broadcast = true,
    type = 'software',
  }: { isComplete?: boolean; broadcast?: boolean; type?: 'software' | 'ledger' } = {}
) {
  answerClosedRequests();
  const inputs = [{ txid, index: 0, witnessUtxo: { script: own.script, amount: BigInt(value) } }];
  const psbt = psbtOf(isComplete ? inputs : [...inputs, foreignInput], [paid]);
  const opened = Promise.withResolvers<string>();
  mocks.popup.mockImplementation(({ url }: { url: string }) => {
    opened.resolve(url);
    return Promise.resolve({ id: browser.windowId });
  });
  void openRequestToApprove({
    path: method === 'signPsbt' ? RouteUrls.RpcSignPsbt : RouteUrls.RpcSendTransfer,
    urlParams: new URLSearchParams({
      origin: 'https://site.example',
      tabId: String(tabId),
      documentId,
      requestId,
      hex: bytesToHex(psbt.toPSBT()),
      broadcast: String(broadcast),
    }),
    documentId,
    tabId,
    request: { jsonrpc: '2.0', id: requestId, method: 'getInfo' },
  });
  // The page may load before the browser has named the window to the background.
  mocks.params = new URLSearchParams((await opened.promise).split('?')[1]);
  showPage(method, type);
}
function requestKey() {
  return mocks.params.get(requestKeyParam) ?? '';
}

/** Loads the page of the request; what the window kept of it stays. */
function showPage(
  method: Method,
  type: 'software' | 'ledger' = 'software',
  { isSecond = false } = {}
) {
  if (!isSecond) cleanup();
  const Wrapper = walletWrapper({ type });
  render(
    <Wrapper>
      <SwitchAccount />
      <RadixTooltip.Provider>
        <Routes>
          <Route path="/" element={method === 'signPsbt' ? <RpcSignPsbt /> : <SendTransfer />} />
          <Route path="*" element={<NextPage />} />
        </Routes>
      </RadixTooltip.Provider>
    </Wrapper>
  );
}
async function approve(method: Method) {
  await readable(method);
  fireEvent.click(screen.getByText(method === 'signPsbt' ? 'Confirm' : 'Approve'));
}
/** Waits until the dialog has read the coin; a sendTransfer reads it after the approval only. */
async function readable(method: Method) {
  const button = await screen.findByText(method === 'signPsbt' ? 'Confirm' : 'Approve');
  await waitFor(() => expect(button.closest('button')).toHaveProperty('disabled', false));
}
let settling = Promise.resolve();
/**
 * One after the other: a test that ran out of time still goes on beside the
 * next one, and React renders nothing any more once two open `act` overlapped.
 * One that failed does not hold the next one.
 */
function settle() {
  function run() {
    return act(() => new Promise<void>(resolve => setTimeout(resolve)));
  }
  settling = settling.then(run, run);
  return settling;
}
/** Closes the window, once what the page has kept for it is stored. */
async function closeWindow() {
  await settle();
  browser.close();
  await settle();
}
/** Nothing is kept of a request whose window is gone. */
function expectNothingStored() {
  expect(browser.stored()).toEqual([]);
}
/** The posted transaction's txid. */
async function postedTxid() {
  await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
  return btc.Transaction.fromRaw(Buffer.from(mocks.post.mock.calls[0][0], 'hex')).id;
}
function answered(error: { code: number; message: string; data?: object }) {
  return { jsonrpc: '2.0', id: requestId, error };
}
const rejected = answered({ code: 4001, message: 'User rejected request' });
const refused = answered({
  code: -32600,
  message: 'The wallet returned no signature for this request.',
});
const notSigned = answered({
  code: 4002,
  message: 'The wallet window was closed before the transaction was signed. Nothing was signed.',
});
const notSent = answered({
  code: 4002,
  message:
    'The wallet window was closed before the transaction was sent. The transaction was not sent.',
});
const alreadyAnswered =
  'This request was already answered. Close this window and start again on the site.';
const alreadyApproved =
  'This request was already approved. Close this window, and the site hears how it ended.';
const noLongerOpen = 'This request is no longer open. Start again on the site.';
const openElsewhere = 'This request is open in another window. Continue there.';
const closedWhileSending =
  'The wallet window was closed while the transaction was being sent. It is not known whether it was sent.';

/** A new window, connected to the service worker. */
function openBrowser() {
  browser = requestWindow();
  Object.assign(browser.chrome.runtime, { connect: worker.connect });
  vi.stubGlobal('chrome', browser.chrome);
}

beforeEach(() => {
  for (const key of Object.keys(network)) delete network[key];
  network[txid] = [ownOutput];
  network[foreignInput.txid] = [
    {
      scriptpubkey: bytesToHex(foreignInput.witnessUtxo.script),
      scriptpubkey_address: recipient,
      value: 5_000,
    },
  ];
  openWindow();
  // The service worker sends what a window hands it.
  worker = sendingWorker(rawTx => mocks.post(rawTx));
  openBrowser();
  vi.stubGlobal('fetch', esploraTxFetch({ [api]: network }).fetch);
  hold.isReal = false;
  mocks.post.mockReset();
  mocks.holdsTaproot.mockReset();
  mocks.closeWindow.mockReset();
  mocks.holdsTaproot.mockResolvedValue(false);
});
afterEach(async () => {
  // First, because a test that waits for a stopped clock never ends.
  vi.useRealTimers();
  try {
    // Its own failure is told by the runner.
    await running.catch(() => undefined);
    if (browser.isClosed()) expectNothingStored();
  } finally {
    vi.restoreAllMocks();
    cleanup();
    vi.unstubAllGlobals();
  }
});

describe.each<Method>(['signPsbt', 'sendTransfer'])('the window of a %s request', method => {
  it('is closed by the person before the approval: rejected', async () => {
    await openRequest(method);
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
  });

  it('is closed while sending, and the network has the transaction: its txid', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    network[sent] = [];
    await closeWindow();
    expect(browser.answers).toEqual([
      { jsonrpc: '2.0', id: requestId, result: expect.objectContaining({ txid: sent }) },
    ]);
  });

  it('is closed while sending, and the network lists the transaction a moment later: its txid', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    await closeWindow();
    expect(browser.answers).toEqual([]);
    network[sent] = [];
    await waitFor(() => expect(browser.answers).toHaveLength(1));
    expect(browser.answers).toEqual([
      { jsonrpc: '2.0', id: requestId, result: expect.objectContaining({ txid: sent }) },
    ]);
  });

  it.each<[string, EsploraAnswer | undefined]>([
    ['does not list it', undefined],
    ['does not answer', 'offline'],
  ])('is closed while sending, and the network %s: not known', async (_, answer) => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    if (answer) network[sent] = answer;
    vi.useFakeTimers();
    browser.close();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(browser.answers).toEqual([
      answered({ code: -32603, message: closedWhileSending, data: { txid: sent } }),
    ]);
  });

  // The address of a sendTransfer loses the request once its fee page was open, and a page
  // without a request closes its window.
  it('is loaded again without the request in its address while sending, and closes: not known', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    cleanup();
    mocks.params = new URLSearchParams();
    vi.useFakeTimers();
    browser.close();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(browser.answers).toEqual([
      answered({ code: -32603, message: closedWhileSending, data: { txid: sent } }),
    ]);
  });

  it('is closed while sending, and the answer is about another transaction: not known', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json(esploraTransaction(txid, [ownOutput])))
    );
    vi.useFakeTimers();
    browser.close();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(browser.answers).toEqual([
      answered({ code: -32603, message: closedWhileSending, data: { txid: sent } }),
    ]);
  });

  it('is closed after the account was switched while sending: its txid', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    network[sent] = [];
    fireEvent.click(screen.getByText('Second account'));
    await closeWindow();
    expect(browser.answers).toEqual([
      expect.objectContaining({ result: expect.objectContaining({ txid: sent }) }),
    ]);
  });

  it('is closed after the approval, while the coin is read: nothing was signed', async () => {
    await openRequest(method);
    await readable(method);
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    await approve(method);
    await closeWindow();
    expect(browser.answers).toEqual([notSigned]);
    expect(browser.stored()).toEqual([]);
  });

  it('hears at once that nothing was sent when the signature cannot be recorded', async () => {
    await openRequest(method);
    await readable(method);
    // The approval is stored; what comes after it is not.
    const answer = Response.json(esploraTransaction(txid, [ownOutput]));
    vi.stubGlobal('fetch', () => {
      browser.failWrites(1);
      return Promise.resolve(answer);
    });
    await approve(method);
    await screen.findByTestId('next-page');
    expect(browser.answers).toEqual([
      answered({ code: 4002, message: 'The transaction was not sent.' }),
    ]);
    expect(mocks.post).not.toHaveBeenCalled();
    await closeWindow();
    expect(browser.answers).toHaveLength(1);
  });

  it('is not signed when the approval cannot be recorded', async () => {
    await openRequest(method);
    await readable(method);
    browser.failWrites(1);
    await approve(method);
    await screen.findByTestId('next-page');
    expect(browser.answers).toEqual([refused]);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('is closed while the background is stopped: answered once after its start', async () => {
    await openRequest(method);
    browser.stopBackground();
    await closeWindow();
    expect(browser.answers).toEqual([]);
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual([rejected]);
    expect(browser.stored()).toEqual([]);
    browser.stopBackground();
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual([rejected]);
  });

  it('is not answered by a start of the background while it is open', async () => {
    await openRequest(method);
    await settle();
    browser.stopBackground();
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual([]);
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
  });

  it('is answered once when its close starts the background', async () => {
    await openRequest(method);
    await settle();
    browser.stopBackground();
    browser.close();
    answerClosedRequests();
    // The event that started the service worker reaches it, too.
    browser.close();
    await settle();
    expect(browser.answers).toEqual([rejected]);
  });

  it('keeps its note until the answer is out', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    const look = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', () => look.promise);
    await closeWindow();
    expect(browser.answers).toEqual([]);
    expect(browser.stored()).toHaveLength(2);
    look.resolve(Response.json(esploraTransaction(sent, [])));
    await waitFor(() => expect(browser.stored()).toEqual([]));
    expect(browser.answers).toHaveLength(1);
  });

  it('is known to the background as sending before the transaction leaves', async () => {
    const storedAtPost: unknown[] = [];
    mocks.post.mockImplementation(() => {
      storedAtPost.push(...browser.stored());
      return new Promise(() => undefined);
    });
    await openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    expect(storedAtPost).toContainEqual(
      expect.objectContaining({ answer: expect.objectContaining({ kind: 'look-up', txid: sent }) })
    );
  });

  it('is closed after the background restarted while sending: its txid', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    browser.stopBackground();
    answerClosedRequests();
    network[sent] = [];
    await closeWindow();
    expect(browser.answers).toEqual([
      expect.objectContaining({ result: expect.objectContaining({ txid: sent }) }),
    ]);
  });

  it('is closed after the site got the txid: nothing more', async () => {
    mocks.post.mockResolvedValue(new Response('ef'.repeat(32), { status: 200 }));
    await openRequest(method);
    await approve(method);
    await waitFor(() => expect(browser.answers).toHaveLength(1));
    await closeWindow();
    expect(browser.answers).toEqual([
      expect.objectContaining({
        result: expect.objectContaining({ txid: await postedTxid() }),
      }),
    ]);
  });

  it('is closed while sending, which then fails, and the network has it: its txid', async () => {
    const sending = Promise.withResolvers<Response>();
    mocks.post.mockReturnValue(sending.promise);
    await openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    await closeWindow();
    // The page ends before its own answer leaves.
    browser.loseMessages(1);
    sending.reject(new TypeError('Failed to fetch'));
    await waitFor(() =>
      expect(browser.stored()).toContainEqual(expect.objectContaining({ stage: 'answered' }))
    );
    network[sent] = [];
    await waitFor(() => expect(browser.stored()).toEqual([]));
    expect(browser.answers).toEqual([
      { jsonrpc: '2.0', id: requestId, result: expect.objectContaining({ txid: sent }) },
    ]);
  });

  it('tells the site that the node refused the transaction', async () => {
    mocks.post.mockResolvedValue(new Response('min relay fee not met', { status: 400 }));
    await openRequest(method);
    await approve(method);
    await screen.findByTestId('next-page');
    await closeWindow();
    expect(browser.answers).toEqual([
      answered({ code: 4002, message: 'Failed to broadcast transaction' }),
    ]);
  });

  it('tells the site that the outcome is not known when the broadcast got no answer', async () => {
    mocks.post.mockRejectedValue(new TypeError('Failed to fetch'));
    await openRequest(method);
    await approve(method);
    await screen.findByTestId('next-page');
    await closeWindow();
    expect(browser.answers).toEqual([
      answered({
        code: -32603,
        message: 'It is not known whether the transaction was sent.',
        data: { txid: await postedTxid() },
      }),
    ]);
  });

  it('tells the site the same when the node turns down only a later try', async () => {
    mocks.post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await openRequest(method);
    await approve(method);
    await screen.findByTestId('next-page');
    await closeWindow();
    const { answers } = browser;
    openBrowser();
    mocks.post.mockResolvedValueOnce(new Response('min relay fee not met', { status: 400 }));
    await openRequest(method);
    // The window of a sendTransfer asks for a tick, since the address had a payment before.
    if (method === 'sendTransfer') {
      for (const box of await screen.findAllByRole('checkbox')) fireEvent.click(box);
    }
    await approve(method);
    await screen.findByTestId('next-page');
    await closeWindow();
    const sent = mocks.post.mock.calls.map(
      ([rawTx]) => btc.Transaction.fromRaw(Buffer.from(rawTx, 'hex')).id
    );
    expect(new Set(sent).size).toBe(1);
    expect(sent).toHaveLength(2);
    expect(browser.answers).toEqual(answers);
    expect(answers).toEqual([
      answered({
        code: -32603,
        message: 'It is not known whether the transaction was sent.',
        data: { txid: sent[0] },
      }),
    ]);
  });

  it('refuses after the approval: the site hears it at once, and nothing of the reason', async () => {
    await openRequest(method);
    if (method === 'signPsbt') {
      await waitFor(() =>
        expect(screen.getByText('Confirm').closest('button')).toHaveProperty('disabled', false)
      );
    }
    network[txid] = [differingOutput];
    await approve(method);
    await screen.findByTestId('next-page');
    expect(browser.answers).toEqual([refused]);
    await closeWindow();
    expect(browser.answers).toEqual([refused]);
    const answer = JSON.stringify(browser.answers);
    for (const detail of [txid, own.address, recipient, 'coin', 'differently', 'network']) {
      expect(answer).not.toContain(detail);
    }
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe.each<Method>(['signPsbt', 'sendTransfer'])(
  'a %s request answered and not told',
  method => {
    const sentTxid = 'ef'.repeat(32);
    const cancelled = answered({ code: 4001, message: 'User rejected signing PSBT request' });
    async function sent() {
      const result = expect.objectContaining({ txid: await postedTxid() });
      return expect.objectContaining({ result });
    }

    // The page ends after it stored its answer, and before the message to the site leaves.
    const endings: [string, () => unknown, () => Promise<void>][] = [
      [
        'that was sent',
        sent,
        async () => {
          mocks.post.mockImplementation(() => Promise.resolve(new Response(sentTxid)));
          await approve(method);
        },
      ],
      [
        'the wallet refused',
        () => refused,
        async () => {
          await readable(method);
          network[txid] = 503;
          await approve(method);
        },
      ],
    ];
    // Cancel of a sendTransfer gives no answer itself: closing the window gives the rejection that
    // is kept from the start.
    if (method === 'signPsbt')
      endings.push([
        'the person cancelled',
        () => cancelled,
        async () => {
          await readable(method);
          fireEvent.click(screen.getByText('Cancel'));
        },
      ]);

    async function openAndEnd(end: () => Promise<void>) {
      await openRequest(method);
      await settle();
      browser.loseMessages(1);
      await end();
      await waitFor(() => expect(browser.lostMessages()).toBe(1));
      expect(browser.stored()).toContainEqual(expect.objectContaining({ stage: 'answered' }));
      expect(browser.answers).toEqual([]);
    }

    it.each(endings)(
      '%s is told by the background once its window is gone',
      async (_, told, end) => {
        await openAndEnd(end);
        await closeWindow();
        expect(browser.answers).toEqual([await told()]);
      }
    );

    it.each(endings)('%s is told by the next start of the background', async (_, told, end) => {
      await openAndEnd(end);
      browser.stopBackground();
      await closeWindow();
      expect(browser.answers).toEqual([]);
      answerClosedRequests();
      await settle();
      expect(browser.answers).toEqual([await told()]);
      browser.stopBackground();
      answerClosedRequests();
      await settle();
      expect(browser.answers).toEqual([await told()]);
    });

    it.each(endings)('%s is told to no other document of the tab', async (_, _told, end) => {
      await openAndEnd(end);
      browser.navigateSite('ANOTHER');
      await closeWindow();
      expect(browser.answers).toEqual([]);
      // The browser may still show the document again, until its tab is closed.
      expect(browser.stored()).toHaveLength(1);
      browser.endSite();
      browser.stopBackground();
      answerClosedRequests();
      await settle();
      expect(browser.answers).toEqual([]);
      expect(browser.stored()).toEqual([]);
    });

    it.each(endings)('%s takes no approval when its page is loaded again', async (_, told, end) => {
      await openAndEnd(end);
      const posted = mocks.post.mock.calls.length;
      showPage(method);
      await screen.findByText(alreadyAnswered);
      fireEvent.click(screen.getByText(method === 'signPsbt' ? 'Confirm' : 'Approve'));
      await settle();
      expect(mocks.post).toHaveBeenCalledTimes(posted);
      await closeWindow();
      expect(browser.answers).toEqual([await told()]);
    });

    it('is told when neither the answer nor the message got out: what was kept for it', async () => {
      mocks.post.mockImplementation(rawTx => {
        network[btc.Transaction.fromRaw(Buffer.from(rawTx, 'hex')).id] = [];
        browser.failWrites(1);
        return Promise.resolve(new Response(sentTxid));
      });
      await openRequest(method);
      await settle();
      browser.loseMessages(1);
      await approve(method);
      const lookedUp = await postedTxid();
      await waitFor(() => expect(browser.lostMessages()).toBe(1));
      expect(browser.answers).toEqual([]);
      await closeWindow();
      expect(browser.answers).toEqual([
        expect.objectContaining({ result: expect.objectContaining({ txid: lookedUp }) }),
      ]);
    });
  }
);

describe('the dialog of a signPsbt request', () => {
  it('switches no account once the signing started', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest('signPsbt');
    expect((await screen.findByTestId('switch-account')).textContent).toBe('on');
    await approve('signPsbt');
    await postedTxid();
    expect(screen.getByTestId('switch-account').textContent).toBe('off');
  });

  it('gives its signature, and nothing more when the window closes', async () => {
    await openRequest('signPsbt', { broadcast: false });
    await approve('signPsbt');
    await waitFor(() => expect(browser.answers).toHaveLength(1));
    await closeWindow();
    expect(browser.answers).toEqual([
      { jsonrpc: '2.0', id: requestId, result: { hex: expect.any(String) } },
    ]);
  });

  it('is closed while a Ledger is asked for the signature: nothing was signed', async () => {
    await openRequest('signPsbt', { type: 'ledger' });
    await approve('signPsbt');
    await screen.findByTestId('next-page');
    await closeWindow();
    expect(browser.answers).toEqual([notSigned]);
  });
});

describe('a kept answer that cannot be read', () => {
  it('is told as not known, and removed', async () => {
    await openRequest('signPsbt');
    await settle();
    await browser.chrome.storage.session.set({
      [`request-note-${requestKey()}`]: { stage: 'later' },
    });
    await closeWindow();
    expect(browser.answers).toEqual([
      answered({ code: -32603, message: 'It is not known whether the transaction was sent.' }),
    ]);
  });
});

describe('a signPsbt request the person cancelled', () => {
  it('is not signed any more, also when Confirm is pressed before the window is gone', async () => {
    await openRequest('signPsbt');
    await waitFor(() =>
      expect(screen.getByText('Confirm').closest('button')).toHaveProperty('disabled', false)
    );
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByText('Confirm'));
    await screen.findByText(alreadyAnswered);
    await settle();
    await closeWindow();
    expect(browser.answers).toEqual([
      answered({ code: 4001, message: 'User rejected signing PSBT request' }),
    ]);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe('the taproot warning of a sendTransfer', () => {
  async function expectUnsigned() {
    expect(browser.stored()).not.toContainEqual(expect.objectContaining({ stage: 'approved' }));
    expect(browser.stored()).not.toContainEqual(expect.objectContaining({ stage: 'signed' }));
    expect(mocks.post).not.toHaveBeenCalled();
    await settle();
  }

  it('leaves the request open as before when the person declines it', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    mocks.holdsTaproot.mockResolvedValueOnce(true);
    await openRequest('sendTransfer');
    await approve('sendTransfer');
    await waitFor(() => expect(mocks.holdsTaproot).toHaveBeenCalledTimes(1));
    await settle();
    await expectUnsigned();
    expect(browser.answers).toEqual([]);

    await approve('sendTransfer');
    await postedTxid();
    expect(mocks.holdsTaproot).toHaveBeenCalledTimes(2);
    // It asks about the coin the transaction spends.
    const [[[input]]] = mocks.holdsTaproot.mock.calls;
    expect([bytesToHex(input.txid), input.index]).toEqual([txid, 0]);
  });

  it('is open when the window closes: rejected, and nothing is signed', async () => {
    const asked = Promise.withResolvers<boolean>();
    mocks.holdsTaproot.mockReturnValue(asked.promise);
    await openRequest('sendTransfer');
    await approve('sendTransfer');
    await waitFor(() => expect(mocks.holdsTaproot).toHaveBeenCalledTimes(1));
    await expectUnsigned();
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
    asked.resolve(false);
    await settle();
    expect(browser.answers).toEqual([rejected]);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('approves nothing when the page is left meanwhile', async () => {
    const asked = Promise.withResolvers<boolean>();
    mocks.holdsTaproot.mockReturnValue(asked.promise);
    await openRequest('sendTransfer');
    await approve('sendTransfer');
    await waitFor(() => expect(mocks.holdsTaproot).toHaveBeenCalledTimes(1));
    cleanup();
    asked.resolve(false);
    await settle();
    await expectUnsigned();
    expect(browser.answers).toEqual([]);
  });
});

describe('a transaction that is signed and not sent', () => {
  it('is told as not sent when a signed sendTransfer cannot be completed', async () => {
    vi.spyOn(btc.Transaction.prototype, 'finalize').mockImplementationOnce(() => {
      throw new Error('Not enough partial sign');
    });
    await openRequest('sendTransfer');
    await approve('sendTransfer');
    await screen.findByTestId('next-page');
    expect(browser.answers).toEqual([]);
    await closeWindow();
    expect(browser.answers).toEqual([notSent]);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('is told as not sent when a signPsbt lacks a signature of somebody else', async () => {
    await openRequest('signPsbt', { isComplete: false });
    await approve('signPsbt');
    await screen.findByTestId('next-page');
    await closeWindow();
    expect(browser.answers).toEqual([notSent]);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('is stored for the site without a signature, also by the next worker', async () => {
    await openRequest('signPsbt', { isComplete: false });
    await approve('signPsbt');
    await screen.findByTestId('next-page');
    await settle();
    expect(browser.stored()).toContainEqual(
      expect.objectContaining({ stage: 'signed', answer: { kind: 'answer', response: notSent } })
    );
    expect(JSON.stringify(browser.stored())).not.toContain(psbtMagic);
    browser.stopBackground();
    answerClosedRequests();
    browser.leaveSite();
    await closeWindow();
    expect(browser.stored()).toEqual([expect.objectContaining({ response: notSent })]);
    expect(JSON.stringify(browser.stored())).not.toContain(psbtMagic);
    browser.returnToSite();
    browser.stopBackground();
    answerClosedRequests();
    await waitFor(() => expect(browser.stored()).toEqual([]));
    expect(browser.answers).toEqual([notSent]);
  });
});

describe('a dialog that shows a refusal', () => {
  it('in another window leaves the request with its own: the person rejected', async () => {
    await openRequest('signPsbt');
    await readable('signPsbt');
    network[txid] = [differingOutput];
    browser.showIn(12);
    showPage('signPsbt');
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    await settle();
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
  });

  async function openRefused() {
    network[txid] = 503;
    await openRequest('signPsbt');
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    expect(browser.answers).toEqual([]);
  }

  it('is closed: the wallet refused', async () => {
    await openRefused();
    await closeWindow();
    expect(browser.answers).toEqual([refused]);
  });

  it('is cancelled: the wallet refused, and closing the window changes nothing', async () => {
    await openRefused();
    fireEvent.click(screen.getByText('Cancel'));
    await waitFor(() => expect(browser.answers).toEqual([refused]));
    await closeWindow();
    expect(browser.answers).toEqual([refused]);
  });

  it('is closed after another read lifted the refusal: the person rejected', async () => {
    await openRefused();
    network[txid] = [ownOutput];
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain));
    await waitFor(() =>
      expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toBeNull()
    );
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
  });

  it('never opened, because the PSBT cannot be read: the wallet refused', async () => {
    await openRequest('signPsbt');
    cleanup();
    mocks.params.set('hex', '70736274ff00');
    const Wrapper = walletWrapper();
    render(
      <Wrapper>
        <Routes>
          <Route path="/" element={<RpcSignPsbt />} />
          <Route path="*" element={<output data-testid="next-page" />} />
        </Routes>
      </Wrapper>
    );
    await screen.findByTestId('next-page');
    await closeWindow();
    expect(browser.answers).toEqual([refused]);
  });
});

describe.each<Method>(['signPsbt', 'sendTransfer'])('a %s request that ended', method => {
  /** The dialog says why, and its button for the approval does nothing. */
  async function expectNoApproval(sentence: string) {
    await screen.findByText(sentence);
    const button = screen.getByText(method === 'signPsbt' ? 'Confirm' : 'Approve');
    expect(button.closest('button')).toHaveProperty('disabled', true);
    const told = browser.answers.length;
    const posted = mocks.post.mock.calls.length;
    fireEvent.click(button);
    await settle();
    expect(browser.answers).toHaveLength(told);
    expect(mocks.post).toHaveBeenCalledTimes(posted);
  }
  async function refuseAfterTheApproval() {
    await openRequest(method);
    await readable(method);
    network[txid] = 503;
    await approve(method);
    await screen.findByTestId('next-page');
    expect(browser.answers).toEqual([refused]);
    network[txid] = [ownOutput];
  }

  it('with a refusal takes no approval, also when its page is loaded again', async () => {
    await refuseAfterTheApproval();
    showPage(method);
    await expectNoApproval(alreadyAnswered);
    await closeWindow();
    expect(browser.answers).toEqual([refused]);
  });

  it.each<[string, string, unknown[], () => Promise<void>]>([
    [
      'was answered',
      alreadyAnswered,
      [rejected],
      async () => {
        await takeAnswer(requestKey(), rejected);
        await deliverKeptAnswer(requestKey());
      },
    ],
    ['ran out', noLongerOpen, [], () => forgetRequest(requestKey())],
    [
      'was approved',
      alreadyApproved,
      [],
      async () => void (await takeApproval(requestKey(), { kind: 'answer', response: notSigned })),
    ],
  ])(
    'and %s while the password was asked for takes no approval after it',
    async (_, sentence, told, end) => {
      await openRequest(method);
      await readable(method);
      // The password page takes the place of the page, which is drawn anew once the wallet is open.
      cleanup();
      await end();
      showPage(method);
      await expectNoApproval(sentence);
      expect(browser.answers).toEqual(told);
    }
  );

  it('takes no approval while it is read whether it ended', async () => {
    const { session } = browser.chrome.storage;
    const read = Promise.withResolvers<void>();
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      storage: {
        ...browser.chrome.storage,
        session: {
          ...session,
          async get(key: string | null) {
            await read.promise;
            return session.get(key);
          },
        },
      },
    });
    await openRequest(method);
    // The coins are read and their contents known: nothing else holds Confirm back.
    if (method === 'signPsbt') await screen.findByText('Transaction fee');
    await settle();
    const button = screen.getByText(method === 'signPsbt' ? 'Confirm' : 'Approve');
    expect(button.closest('button')).toHaveProperty('disabled', true);
    expect(screen.getByText('Cancel').closest('button')).toHaveProperty('disabled', false);
    read.resolve();
    await readable(method);
  });

  it('is not on the way back from the page of its refusal', async () => {
    await refuseAfterTheApproval();
    expect(screen.getByTestId('next-page').textContent).toBe('REPLACE');
  });

  it('is not on the way back from the page of a failed broadcast', async () => {
    mocks.post.mockResolvedValue(new Response('min relay fee not met', { status: 400 }));
    await openRequest(method);
    await approve(method);
    expect((await screen.findByTestId('next-page')).textContent).toBe('REPLACE');
  });

  it('is not on the way back from the page of an unknown outcome, and takes no approval', async () => {
    mocks.post.mockResolvedValue(new Response('an error', { status: 502 }));
    await openRequest(method);
    await approve(method);
    expect((await screen.findByTestId('next-page')).textContent).toBe('REPLACE');
    await waitFor(() => expect(browser.answers).toHaveLength(1));
    showPage(method);
    await expectNoApproval(alreadyAnswered);
  });

  it('while its dialog is open is neither read, signed nor answered again', async () => {
    await openRequest(method);
    await readable(method);
    await keepAnswerOnClose(requestKey(), 'answered', { kind: 'answered' });
    const read = vi.fn(fetch);
    vi.stubGlobal('fetch', read);
    await approve(method);
    await expectNoApproval(alreadyAnswered);
    expect(read).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
    expect(browser.answers).toEqual([]);
  });

  it('takes no approval when its answer could not be recorded', async () => {
    await openRequest(method);
    await readable(method);
    // The approval is stored; the answer after it is not.
    vi.stubGlobal('fetch', () => {
      browser.failWrites(1);
      return Promise.resolve(Response.json({}, { status: 503 }));
    });
    await approve(method);
    await screen.findByTestId('next-page');
    showPage(method);
    await expectNoApproval(noLongerOpen);
    expect(browser.answers).toEqual([refused]);
  });

  it('is over before its answer leaves', async () => {
    const storedAtAnswer: unknown[] = [];
    const { sendMessage } = browser.chrome.tabs;
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      tabs: {
        sendMessage(tab: number, message: unknown) {
          storedAtAnswer.push(...browser.stored());
          return sendMessage(tab, message);
        },
      },
    });
    await refuseAfterTheApproval();
    expect(storedAtAnswer).toContainEqual(expect.objectContaining({ stage: 'answered' }));
  });

  it('takes no approval once it was removed', async () => {
    await openRequest(method);
    await readable(method);
    await forgetRequest(requestKey());
    await approve(method);
    await expectNoApproval(noLongerOpen);
    showPage(method);
    await expectNoApproval(noLongerOpen);
    expect(browser.answers).toEqual([]);
  });

  it('is not sent when it was removed after the approval', async () => {
    await openRequest(method);
    await readable(method);
    const held = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', () => held.promise);
    await approve(method);
    await waitFor(() =>
      expect(browser.stored()).toContainEqual(expect.objectContaining({ stage: 'approved' }))
    );
    await forgetRequest(requestKey());
    held.resolve(Response.json(esploraTransaction(txid, [ownOutput])));
    await screen.findByText(noLongerOpen);
    await settle();
    expect(mocks.post).not.toHaveBeenCalled();
    expect(browser.answers).toEqual([]);
    expect(browser.stored()).toEqual([]);
  });

  it('takes no approval when the storage cannot be read', async () => {
    const { session } = browser.chrome.storage;
    function get() {
      return Promise.reject(new Error('No storage'));
    }
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      storage: { ...browser.chrome.storage, session: { ...session, get } },
    });
    await openRequest(method);
    await expectNoApproval(noLongerOpen);
  });

  it('takes no approval after its window was closed', async () => {
    await openRequest(method);
    await readable(method);
    await closeWindow();
    browser.showIn(12);
    showPage(method);
    await expectNoApproval(noLongerOpen);
    expect(browser.answers).toEqual([rejected]);
  });

  it('takes no approval when the browser keeps nothing of it', async () => {
    await openRequest(method);
    await settle();
    mocks.params.delete(requestKeyParam);
    showPage(method);
    await expectNoApproval(noLongerOpen);
  });

  it('takes no approval when the background could not keep it', async () => {
    browser.failWrites(1);
    await openRequest(method);
    await expectNoApproval(noLongerOpen);
    fireEvent.click(screen.getByText('Cancel'));
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
  });

  it('takes no approval in another window, and goes on in its own', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest(method);
    await settle();
    browser.showIn(12);
    showPage(method);
    await expectNoApproval(openElsewhere);
    fireEvent.click(screen.getByText('Cancel'));
    await settle();
    expect(browser.answers).toEqual([]);
    browser.showIn(browser.windowId);
    showPage(method);
    await approve(method);
    await postedTxid();
  });

  it('is signed and sent once when two pages of it approve at the same moment', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest(method);
    await readable(method);
    showPage(method, 'software', { isSecond: true });
    const label = method === 'signPsbt' ? 'Confirm' : 'Approve';
    const buttons = screen.getAllByText(label);
    expect(buttons).toHaveLength(2);
    await waitFor(() =>
      expect(buttons.map(button => button.closest('button')?.disabled)).toEqual([false, false])
    );
    act(() => buttons.forEach(button => button.click()));
    await postedTxid();
    await screen.findByText(alreadyApproved);
    await settle();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(browser.answers).toEqual([]);
  });

  it.each([
    ['before the approval is stored', 'approval'],
    ['before the approval is read', 'close'],
  ])('is answered once and not sent when its window closes %s', async (_, first) => {
    await openRequest(method);
    await readable(method);
    // The coin is never read, so the approval is the last step the page takes.
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    const { session } = browser.chrome.storage;
    const written = Promise.withResolvers<void>();
    const isWriting = vi.fn();
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      storage: {
        ...browser.chrome.storage,
        session: {
          ...session,
          async set(items: Record<string, unknown>) {
            isWriting();
            await written.promise;
            await session.set(items);
          },
        },
      },
    });
    if (first === 'close') browser.close();
    await approve(method);
    if (first === 'approval') {
      await waitFor(() => expect(isWriting).toHaveBeenCalledTimes(1));
      browser.close();
    }
    await settle();
    written.resolve();
    await settle();
    expect(browser.answers).toEqual([first === 'approval' ? notSigned : rejected]);
    expect(browser.stored()).toEqual([]);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('is approved once: loaded again while it is sent, it is not sent twice', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    showPage(method);
    await expectNoApproval(alreadyApproved);
    // Cancel closes the window only; what the site hears is kept already.
    fireEvent.click(screen.getByText('Cancel'));
    await settle();
    expect(browser.answers).toEqual([]);
    network[sent] = [];
    await closeWindow();
    expect(browser.answers).toEqual([
      expect.objectContaining({ result: expect.objectContaining({ txid: sent }) }),
    ]);
  });

  it('takes no approval when nobody can read how far it is', async () => {
    await openRequest(method);
    await readable(method);
    await browser.chrome.storage.session.set({
      [`request-note-${requestKey()}`]: { stage: 'later' },
    });
    await approve(method);
    await expectNoApproval(alreadyApproved);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe.each<Method>(['signPsbt', 'sendTransfer'])(
  'Cancel of a %s request while it is read whether it ended',
  method => {
    /** Loads the page of the request again; the storage gives it nothing before `answer`. */
    async function showUnread() {
      await settle();
      cleanup();
      browser.endLocks();
      const { session } = browser.chrome.storage;
      const read = Promise.withResolvers<void>();
      vi.stubGlobal('chrome', {
        ...browser.chrome,
        storage: {
          ...browser.chrome.storage,
          session: {
            ...session,
            async get(key: string | null) {
              await read.promise;
              return session.get(key);
            },
          },
        },
      });
      showPage(method);
      await waitFor(() => expect(cancelButton()).toHaveProperty('disabled', false));
      await settle();
      return { answer: () => read.resolve() };
    }
    function cancelButton() {
      return screen.getByText('Cancel').closest('button');
    }
    /** The page is gone with its window, its reads and its locks; the background goes on. */
    async function endPage() {
      cleanup();
      browser.endLocks();
      vi.stubGlobal('chrome', browser.chrome);
      await closeWindow();
    }
    function sentAnswer(sent: string) {
      return expect.objectContaining({ result: expect.objectContaining({ txid: sent }) });
    }

    it('closes the window, and the site hears one rejection', async () => {
      await openRequest(method);
      await showUnread();
      fireEvent.click(screen.getByText('Cancel'));
      expect(mocks.closeWindow).toHaveBeenCalledTimes(1);
      await settle();
      expect(browser.answers).toEqual([]);
      await endPage();
      expect(browser.answers).toEqual([rejected]);
      expect(mocks.post).not.toHaveBeenCalled();
    });

    it('signs nothing when the read answers before the window is gone', async () => {
      await openRequest(method);
      const { answer } = await showUnread();
      fireEvent.click(screen.getByText('Cancel'));
      answer();
      await approve(method);
      await settle();
      expect(browser.stored()).not.toContainEqual(expect.objectContaining({ stage: 'approved' }));
      await endPage();
      expect(browser.answers).toEqual([rejected]);
      expect(mocks.post).not.toHaveBeenCalled();
    });

    it('leaves the site the txid that an earlier page of the request kept', async () => {
      mocks.post.mockImplementation(hex =>
        Promise.resolve(new Response(btc.Transaction.fromRaw(Buffer.from(hex, 'hex')).id))
      );
      await openRequest(method);
      await settle();
      browser.loseMessages(1);
      await approve(method);
      const sent = await postedTxid();
      await waitFor(() => expect(browser.lostMessages()).toBe(1));
      await showUnread();
      fireEvent.click(screen.getByText('Cancel'));
      expect(mocks.closeWindow).toHaveBeenCalled();
      await settle();
      expect(browser.answers).toEqual([]);
      await endPage();
      expect(browser.answers).toEqual([sentAnswer(sent)]);
      expect(mocks.post).toHaveBeenCalledTimes(1);
    });

    it('leaves the site the txid when an earlier page of the request was sending', async () => {
      mocks.post.mockReturnValue(new Promise(() => undefined));
      await openRequest(method);
      await approve(method);
      const sent = await postedTxid();
      network[sent] = [];
      await showUnread();
      fireEvent.click(screen.getByText('Cancel'));
      await endPage();
      expect(browser.answers).toEqual([sentAnswer(sent)]);
      expect(mocks.post).toHaveBeenCalledTimes(1);
    });

    /** Cancel closes the window at once. A page of another test can close its own a moment later. */
    function cancelClosesWindow() {
      mocks.closeWindow.mockClear();
      fireEvent.click(screen.getByText('Cancel'));
      expect(mocks.closeWindow).toHaveBeenCalledTimes(1);
    }
    /** The page of the request goes this far, and no further. */
    async function stopAt(stage: 'approved' | 'signed') {
      const { session } = browser.chrome.storage;
      vi.stubGlobal('chrome', {
        ...browser.chrome,
        storage: {
          ...browser.chrome.storage,
          session: {
            ...session,
            set: (items: Record<string, unknown>) =>
              JSON.stringify(items).includes('"stage":"sending"')
                ? new Promise<void>(() => undefined)
                : session.set(items),
          },
        },
      });
      await openRequest(method);
      await readable(method);
      if (stage === 'approved') vi.stubGlobal('fetch', () => new Promise(() => undefined));
      await approve(method);
      await waitFor(() =>
        expect(browser.stored()).toContainEqual(expect.objectContaining({ stage }))
      );
    }

    it.each<['approved' | 'signed', ReturnType<typeof answered>]>([
      ['approved', notSigned],
      ['signed', notSent],
    ])('leaves the site the one answer kept when an earlier page %s it', async (stage, kept) => {
      await stopAt(stage);
      await showUnread();
      cancelClosesWindow();
      await settle();
      expect(browser.answers).toEqual([]);
      await endPage();
      expect(browser.answers).toEqual([kept]);
      expect(mocks.post).not.toHaveBeenCalled();
    });

    it('leaves the site the one answer kept when it is pressed again after the read', async () => {
      await stopAt('approved');
      const { answer } = await showUnread();
      cancelClosesWindow();
      answer();
      await screen.findByText(alreadyApproved);
      cancelClosesWindow();
      await settle();
      expect(browser.answers).toEqual([]);
      await endPage();
      expect(browser.answers).toEqual([notSigned]);
      expect(mocks.post).not.toHaveBeenCalled();
    });
  }
);

describe('a request the person cancelled', () => {
  it('of signPsbt is not signed when its page is loaded again', async () => {
    await openRequest('signPsbt');
    await readable('signPsbt');
    fireEvent.click(screen.getByText('Cancel'));
    await screen.findByText(alreadyAnswered);
    showPage('signPsbt');
    await screen.findByText(alreadyAnswered);
    expect(screen.getByText('Confirm').closest('button')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByText('Cancel'));
    await closeWindow();
    expect(browser.answers).toEqual([
      answered({ code: 4001, message: 'User rejected signing PSBT request' }),
    ]);
  });

  it('of signPsbt is answered once for two clicks', async () => {
    await openRequest('signPsbt');
    await readable('signPsbt');
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByText('Cancel'));
    await settle();
    expect(browser.answers).toHaveLength(1);
  });

  it('of signPsbt offers no Retry any more', async () => {
    network[txid] = 503;
    await openRequest('signPsbt');
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtReadAgain);
    fireEvent.click(screen.getByText('Cancel'));
    await screen.findByText(alreadyAnswered);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtReadAgain)).toBeNull();
    expect(screen.getByText('Confirm').closest('button')).toHaveProperty('disabled', true);
  });

  it('of sendTransfer is not approved before the window is gone', async () => {
    await openRequest('sendTransfer');
    await readable('sendTransfer');
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByText('Approve'));
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe('the first second of a sendTransfer request, in which Approve is off', () => {
  beforeEach(() => {
    hold.isReal = true;
  });
  function approveButton() {
    return screen.getByText('Approve').closest('button');
  }
  async function pressInFirstSecond() {
    await screen.findByText('Approve');
    await settle();
    expect(approveButton()).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByText('Approve'));
    await settle();
  }

  it('is no approval: a window closed in it gives the rejection', async () => {
    await openRequest('sendTransfer');
    await pressInFirstSecond();
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('ends, and the press after it sends', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    await openRequest('sendTransfer');
    await pressInFirstSecond();
    expect(mocks.post).not.toHaveBeenCalled();
    await waitFor(() => expect(approveButton()).toHaveProperty('disabled', false), {
      timeout: 3_000,
    });
    fireEvent.click(screen.getByText('Approve'));
    await postedTxid();
  });

  it('does not give Approve back when the request was approved before', async () => {
    await openRequest('sendTransfer');
    await screen.findByText('Approve');
    await settle();
    await browser.chrome.storage.session.set({
      [`request-note-${requestKey()}`]: { stage: 'later' },
    });
    showPage('sendTransfer');
    await screen.findByText(alreadyApproved);
    await act(() => new Promise(resolve => setTimeout(resolve, 1_200)));
    expect(approveButton()).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByText('Approve'));
    await settle();
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe('a sendTransfer after a transaction whose outcome is not known', () => {
  const other = btc.p2wpkh(segwitKey.publicKey).address ?? '';
  const mayBeSent = 'The transaction may have been sent. Check your activity before you try again.';
  const boxText = 'I know that this may be a second payment';

  /** A signed transaction over another coin of the account. */
  function signedPaymentTo(address: string) {
    const tx = psbtOf(
      [{ txid: 'ef'.repeat(32), index: 0, witnessUtxo: { script: own.script, amount: 9_000n } }],
      [{ script: btc.OutScript.encode(btc.Address(btc.NETWORK).decode(address)), amount: 7_000n }]
    );
    tx.sign(segwitKey.privateKey);
    tx.finalize();
    return tx.hex;
  }
  /** The person sends in the wallet, as its review page does. */
  async function sendByHand(address: string, onError?: (error: Error) => void) {
    mocks.params = new URLSearchParams();
    const { result, unmount } = renderHook(() => useBitcoinBroadcastTransaction(), {
      wrapper: walletWrapper(),
    });
    await act(async () => {
      const tx = signedPaymentTo(address);
      await result.current.broadcastTx({ tx, skipTaprootWarning: true, delayTime: 0, onError });
    });
    unmount();
  }
  async function sendForSite() {
    await openRequest('sendTransfer');
    await approve('sendTransfer');
    await screen.findByTestId('next-page');
    await closeWindow();
    openBrowser();
  }
  /** The connection breaks before the bitcoin API answers `send`. */
  async function unclear(send: () => Promise<void>) {
    mocks.post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await send();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    mocks.post.mockReset();
  }
  function notice() {
    return screen.queryByTestId(SharedComponentsSelectors.EarlierTry)?.textContent ?? null;
  }
  function box() {
    return screen.queryByRole<HTMLInputElement>('checkbox', { name: boxText });
  }
  function approveButton() {
    return screen.getByText('Approve').closest('button');
  }

  // A sending agent has the same record: background-agent-call.spec.ts.
  it.each<[string, () => Promise<void>]>([
    ['by hand', () => sendByHand(recipient ?? '')],
    ['by a site', sendForSite],
  ])('to the same recipient, sent %s, waits for the box', async (_, send) => {
    await unclear(send);
    await openRequest('sendTransfer');
    await waitFor(() => expect(notice()).toBe(`${mayBeSent}${boxText}`));
    await settle();
    expect(approveButton()).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByText('Approve'));
    await settle();
    expect(mocks.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: boxText }));
    expect(approveButton()).toHaveProperty('disabled', false);
  });

  it('by hand ends as open again when the node turns down only a later try', async () => {
    const ends: unknown[] = [];
    function keepEnd(error: Error) {
      ends.push(errorPageState(error, 'this wallet'));
    }
    mocks.post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await sendByHand(other, keepEnd);
    mocks.post.mockResolvedValueOnce(new Response('min relay fee not met', { status: 400 }));
    await sendByHand(other, keepEnd);
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
    expect(ends).toEqual([
      expect.objectContaining({ isOutcomeUnknown: true }),
      expect.objectContaining({ isOutcomeUnknown: true }),
    ]);
  });

  it('to one of its recipients waits for the box', async () => {
    const [first] = sendTransferContext.recipients;
    sendTransferContext.recipients = [{ ...first, address: other }, first];
    try {
      await unclear(() => sendByHand(recipient ?? ''));
      await openRequest('sendTransfer');
      await waitFor(() => expect(box()).not.toBeNull());
      expect(approveButton()).toHaveProperty('disabled', true);
    } finally {
      sendTransferContext.recipients = [first];
    }
  });

  it('to another recipient says so, and waits for nothing', async () => {
    await unclear(() => sendByHand(other));
    await openRequest('sendTransfer');
    await waitFor(() => expect(notice()).toBe(mayBeSent));
    await readable('sendTransfer');
  });

  it('says nothing after one that was sent', async () => {
    mocks.post.mockImplementationOnce((rawTx: string) =>
      Promise.resolve(new Response(btc.Transaction.fromRaw(Buffer.from(rawTx, 'hex')).id))
    );
    await sendByHand(recipient ?? '');
    await openRequest('sendTransfer');
    await readable('sendTransfer');
    expect(notice()).toBeNull();
  });

  it('waits for the box when the records cannot be read', async () => {
    worker.session.set(OWN_SENDS_KEY, 'no records');
    await openRequest('sendTransfer');
    await waitFor(() =>
      expect(notice()).toBe(
        `The wallet could not check whether an earlier transaction was sent.${boxText}`
      )
    );
    expect(approveButton()).toHaveProperty('disabled', true);
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
  });

  describe('gives the site the answer it gets without one', () => {
    /** What the person does with the open window. */
    const ends = {
      async approved() {
        mocks.post.mockImplementationOnce((rawTx: string) =>
          Promise.resolve(new Response(btc.Transaction.fromRaw(Buffer.from(rawTx, 'hex')).id))
        );
        await approve('sendTransfer');
        await waitFor(() => expect(browser.answers).toHaveLength(1));
        await closeWindow();
      },
      async cancelled() {
        mocks.closeWindow.mockImplementationOnce(() => browser.close());
        fireEvent.click(screen.getByText('Cancel'));
        await settle();
      },
      closed: closeWindow,
    };

    /** The answers to a request, and that nothing left before the person ended it. */
    async function answersTo(end: () => Promise<void>, isTicked: boolean) {
      await openRequest('sendTransfer');
      await settle();
      const kept = structuredClone(browser.stored());
      if (isTicked) {
        await waitFor(() => expect(box()).not.toBeNull());
        fireEvent.click(screen.getByRole('checkbox', { name: boxText }));
        await settle();
      }
      expect(browser.answers).toEqual([]);
      expect(browser.stored()).toEqual(kept);
      expect(mocks.post).not.toHaveBeenCalled();
      await end();
      await waitFor(() => expect(browser.answers).not.toEqual([]));
      return browser.answers;
    }

    it.each<[keyof typeof ends, boolean, unknown]>([
      ['approved', true, expect.objectContaining({ result: { txid: expect.any(String) } })],
      ['cancelled', false, rejected],
      ['cancelled', true, rejected],
      ['closed', false, rejected],
      ['closed', true, rejected],
    ])('%s (the box is ticked: %s)', async (how, isTicked, answer) => {
      const without = await answersTo(ends[how], false);
      expect(without).toEqual([answer]);

      worker = sendingWorker(rawTx => mocks.post(rawTx));
      openBrowser();
      mocks.post.mockReset();
      await unclear(() => sendByHand(recipient ?? ''));
      expect(await answersTo(ends[how], isTicked)).toEqual(without);
    });
  });
});
