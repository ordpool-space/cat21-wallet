// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { useDispatch } from 'react-redux';
import { Route, Routes, useNavigationType } from 'react-router';

import { bytesToHex } from '@noble/hashes/utils';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import * as btc from '@scure/btc-signer';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import {
  type EsploraAnswer,
  esploraTransaction,
  esploraTxFetch,
} from '@tests/unit/esplora-tx-fetch';
import {
  fingerprint,
  foreignKey,
  psbtOf,
  segwitPayment,
  switchToSecondAccount,
  walletWrapper,
} from '@tests/unit/psbt-signing-wallet';
import { requestWindow } from '@tests/unit/request-window';

import { createMoney } from '@leather.io/utils';

import { keepAnswerOnClose } from '@shared/messaging/answer-on-window-close';

import { cleanScan } from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import { useRpcSendTransferActions } from '@app/pages/rpc-send-transfer/use-rpc-send-transfer-actions';
import { RpcSignPsbt } from '@app/pages/rpc-sign-psbt/rpc-sign-psbt';
import { answerClosedRequests } from '@background/messaging/answer-closed-request';
import { sendErrorResponseOnUserPopupClose } from '@background/messaging/rpc-request-utils';

/**
 * What the site hears when the window of its signPsbt or sendTransfer closes:
 * the real page, signer and broadcast on one side, the real background on the
 * other. The bitcoin API is answered at `fetch` and at the client's broadcast.
 */

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams(),
  post: vi.fn(),
  holdsTaproot: vi.fn(),
}));
vi.mock('@app/common/initial-search-params', () => ({
  get initialSearchParams() {
    return mocks.params;
  },
}));
vi.mock('@background/popup', () => ({ popup: () => undefined }));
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
vi.mock('@app/query/bitcoin/clients/bitcoin-client', () => {
  const client = { transactionsApi: { broadcastTransaction: mocks.post } };
  return { useBitcoinClient: () => client };
});
vi.mock('@app/query/bitcoin/transaction/use-check-taproot-utxos', () => ({
  useCheckTaprootUtxos: () => ({ checkIfInputsIncludeTaproot: mocks.holdsTaproot }),
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ refetchUtxos: vi.fn() }),
}));
vi.mock('@app/features/fee-editor/fee-editor.context', () => ({
  useFeeEditorContext: () => ({
    availableBalance: createMoney(100_000, 'BTC'),
    selectedFee: { feeRate: 2 },
  }),
}));
vi.mock('@app/pages/rpc-send-transfer/rpc-send-transfer.context', () => ({
  useRpcSendTransferContext: () => sendTransferContext,
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@shared/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  closeWindow: () => undefined,
}));

const api = 'https://api.ordpool.space/api';
const txid = 'ab'.repeat(32);
const value = 50_000;
const own = segwitPayment();
const recipient = btc.p2wpkh(foreignKey.publicKey).address;
const requestId = 'request';
const documentId = 'DOC';
const tabId = 7;
const sendTransferContext = {
  amount: createMoney(10_000, 'BTC'),
  documentId,
  isLoadingBalance: false,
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
const ownOutput = {
  scriptpubkey: bytesToHex(own.script),
  scriptpubkey_address: own.address,
  value,
};
const foreignInput = {
  txid: 'cd'.repeat(32),
  index: 0,
  witnessUtxo: { script: btc.p2wpkh(foreignKey.publicKey).script, amount: 5_000n },
};

type Method = 'signPsbt' | 'sendTransfer';
const network: Record<string, EsploraAnswer> = {};
let browser: ReturnType<typeof requestWindow>;

/** Switches the wallet to its second account, as another window can. */
function SwitchAccount() {
  const dispatch = useDispatch();
  return <button onClick={() => dispatch(switchToSecondAccount)}>Second account</button>;
}

function SendTransfer() {
  const { approverActions, endReason } = useRpcSendTransferActions();
  return (
    <>
      {endReason}
      {approverActions}
    </>
  );
}

/** The page after the request, with the way it was reached. */
function NextPage() {
  return <output data-testid="next-page">{useNavigationType()}</output>;
}

/** The background opens the request, and its page shows it. */
function openRequest(
  method: Method,
  {
    isComplete = true,
    broadcast = true,
    type = 'software',
  }: { isComplete?: boolean; broadcast?: boolean; type?: 'software' | 'ledger' } = {}
) {
  answerClosedRequests();
  sendErrorResponseOnUserPopupClose({
    documentId,
    tabId,
    id: browser.windowId,
    request: { jsonrpc: '2.0', id: requestId, method: 'getInfo' },
  });
  const inputs = [{ txid, index: 0, witnessUtxo: { script: own.script, amount: BigInt(value) } }];
  const psbt = psbtOf(isComplete ? inputs : [...inputs, foreignInput]);
  mocks.params = new URLSearchParams({
    origin: 'https://site.example',
    tabId: String(tabId),
    documentId,
    requestId,
    hex: bytesToHex(psbt.toPSBT()),
    broadcast: String(broadcast),
  });
  showPage(method, type);
}

/** Loads the page of the request; what the window kept of it stays. */
function showPage(method: Method, type: 'software' | 'ledger' = 'software') {
  cleanup();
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
function settle() {
  return act(() => new Promise(resolve => setTimeout(resolve)));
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
const refused = answered({ code: -32600, message: 'The wallet did not sign this request.' });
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
const closedWhileSending =
  'The wallet window was closed while the transaction was being sent. It is not known whether it was sent.';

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
  browser = requestWindow();
  vi.stubGlobal('chrome', browser.chrome);
  vi.stubGlobal('fetch', esploraTxFetch({ [api]: network }).fetch);
  mocks.post.mockReset();
  mocks.holdsTaproot.mockReset();
  mocks.holdsTaproot.mockResolvedValue(false);
});
afterEach(() => {
  if (browser.isClosed()) expectNothingStored();
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
  vi.unstubAllGlobals();
});

describe.each<Method>(['signPsbt', 'sendTransfer'])('the window of a %s request', method => {
  it('is closed by the person before the approval: rejected', async () => {
    openRequest(method);
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
  });

  it('is closed while sending, and the network has the transaction: its txid', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    openRequest(method);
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
    openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    await closeWindow();
    expect(browser.answers).toEqual([]);
    network[sent] = [];
    await waitFor(() => expect(browser.answers).toHaveLength(1), { timeout: 5_000 });
    expect(browser.answers).toEqual([
      { jsonrpc: '2.0', id: requestId, result: expect.objectContaining({ txid: sent }) },
    ]);
  });

  it.each<[string, EsploraAnswer | undefined]>([
    ['does not list it', undefined],
    ['does not answer', 'offline'],
  ])('is closed while sending, and the network %s: not known', async (_, answer) => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    openRequest(method);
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

  it('is closed while sending, and the answer is about another transaction: not known', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    openRequest(method);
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
    openRequest(method);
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
    openRequest(method);
    await readable(method);
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    await approve(method);
    await closeWindow();
    expect(browser.answers).toEqual([notSigned]);
    expect(browser.stored()).toEqual([]);
  });

  it('hears at once that nothing was sent when the signature cannot be recorded', async () => {
    openRequest(method);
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
    openRequest(method);
    await readable(method);
    browser.failWrites(1);
    await approve(method);
    await screen.findByTestId('next-page');
    expect(browser.answers).toEqual([refused]);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('is closed while the background is stopped: answered once after its start', async () => {
    openRequest(method);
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
    openRequest(method);
    await settle();
    browser.stopBackground();
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual([]);
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
  });

  it('is answered once when its close starts the background', async () => {
    openRequest(method);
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
    openRequest(method);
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
    openRequest(method);
    await approve(method);
    const sent = await postedTxid();
    expect(storedAtPost).toContainEqual(
      expect.objectContaining({ answer: expect.objectContaining({ kind: 'look-up', txid: sent }) })
    );
  });

  it('is closed after the background restarted while sending: its txid', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    openRequest(method);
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
    openRequest(method);
    await approve(method);
    await waitFor(() => expect(browser.answers).toHaveLength(1), { timeout: 3_000 });
    await closeWindow();
    expect(browser.answers).toEqual([
      expect.objectContaining({ result: expect.objectContaining({ txid: 'ef'.repeat(32) }) }),
    ]);
  });

  it('tells the site that the node refused the transaction', async () => {
    mocks.post.mockResolvedValue(new Response('min relay fee not met', { status: 400 }));
    openRequest(method);
    await approve(method);
    await screen.findByTestId('next-page');
    await closeWindow();
    expect(browser.answers).toEqual([
      expect.objectContaining({
        error: expect.objectContaining({ code: 4002, message: 'Failed to broadcast transaction' }),
      }),
    ]);
  });

  it('tells the site that the outcome is not known when the broadcast got no answer', async () => {
    mocks.post.mockRejectedValue(new TypeError('Failed to fetch'));
    openRequest(method);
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

  it('refuses after the approval: the site hears it at once, and nothing of the reason', async () => {
    openRequest(method);
    if (method === 'signPsbt') {
      await waitFor(() =>
        expect(screen.getByText('Confirm').closest('button')).toHaveProperty('disabled', false)
      );
    }
    network[txid] = [{ ...ownOutput, value: 1 }];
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

describe('the dialog of a signPsbt request', () => {
  it('switches no account once the signing started', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    openRequest('signPsbt');
    expect((await screen.findByTestId('switch-account')).textContent).toBe('on');
    await approve('signPsbt');
    await postedTxid();
    expect(screen.getByTestId('switch-account').textContent).toBe('off');
  });

  it('gives its signature, and nothing more when the window closes', async () => {
    openRequest('signPsbt', { broadcast: false });
    await approve('signPsbt');
    await waitFor(() => expect(browser.answers).toHaveLength(1));
    await closeWindow();
    expect(browser.answers).toEqual([
      { jsonrpc: '2.0', id: requestId, result: { hex: expect.any(String) } },
    ]);
  });

  it('is closed while a Ledger is asked for the signature: nothing was signed', async () => {
    openRequest('signPsbt', { type: 'ledger' });
    await approve('signPsbt');
    await screen.findByTestId('next-page');
    await closeWindow();
    expect(browser.answers).toEqual([notSigned]);
  });
});

describe('a kept answer that cannot be read', () => {
  it('is told as not known, and removed', async () => {
    openRequest('signPsbt');
    await settle();
    await browser.chrome.storage.session.set({
      [`answer-on-close-${browser.windowId}`]: { stage: 'later' },
    });
    await closeWindow();
    expect(browser.answers).toEqual([
      answered({ code: -32603, message: 'It is not known whether the transaction was sent.' }),
    ]);
  });
});

describe('a signPsbt request the person cancelled', () => {
  it('is not signed any more, also when Confirm is pressed before the window is gone', async () => {
    openRequest('signPsbt');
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

describe('a transaction that is signed and not sent', () => {
  it('is told as not sent when the window closes before a sendTransfer sends', async () => {
    mocks.holdsTaproot.mockReturnValue(new Promise(() => undefined));
    openRequest('sendTransfer');
    await approve('sendTransfer');
    await waitFor(() => expect(mocks.holdsTaproot).toHaveBeenCalledTimes(1));
    await closeWindow();
    expect(browser.answers).toEqual([notSent]);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('is told as not sent when a signed sendTransfer cannot be completed', async () => {
    vi.spyOn(btc.Transaction.prototype, 'finalize').mockImplementationOnce(() => {
      throw new Error('Not enough partial sign');
    });
    openRequest('sendTransfer');
    await approve('sendTransfer');
    await screen.findByTestId('next-page');
    expect(browser.answers).toEqual([]);
    await closeWindow();
    expect(browser.answers).toEqual([notSent]);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('is told as not sent when a signPsbt lacks a signature of somebody else', async () => {
    openRequest('signPsbt', { isComplete: false });
    await approve('signPsbt');
    await screen.findByTestId('next-page');
    await closeWindow();
    expect(browser.answers).toEqual([notSent]);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe('a dialog that shows a refusal', () => {
  async function openRefused() {
    network[txid] = 503;
    openRequest('signPsbt');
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
    expect(browser.answers).toEqual([refused]);
    await closeWindow();
    expect(browser.answers).toEqual([refused]);
  });

  it('is closed after Retry lifted the refusal: the person rejected', async () => {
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
    openRequest('signPsbt');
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
    openRequest(method);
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

  it('takes no approval while it is read whether it ended', async () => {
    const { session } = browser.chrome.storage;
    const read = Promise.withResolvers<void>();
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      storage: {
        session: {
          ...session,
          async get(key: string | null) {
            await read.promise;
            return session.get(key);
          },
        },
      },
    });
    openRequest(method);
    // The coins are read and their contents known: nothing else holds Confirm back.
    if (method === 'signPsbt') await screen.findByText('Transaction fee');
    await settle();
    const button = screen.getByText(method === 'signPsbt' ? 'Confirm' : 'Approve');
    expect(button.closest('button')).toHaveProperty('disabled', true);
    if (method === 'signPsbt') {
      expect(screen.getByText('Cancel').closest('button')).toHaveProperty('disabled', true);
    }
    read.resolve();
    await readable(method);
  });

  it('is not on the way back from the page of its refusal', async () => {
    await refuseAfterTheApproval();
    expect(screen.getByTestId('next-page').textContent).toBe('REPLACE');
  });

  it('is not on the way back from the page of a failed broadcast', async () => {
    mocks.post.mockResolvedValue(new Response('min relay fee not met', { status: 400 }));
    openRequest(method);
    await approve(method);
    expect((await screen.findByTestId('next-page')).textContent).toBe('REPLACE');
  });

  it('while its dialog is open is neither read, signed nor answered again', async () => {
    openRequest(method);
    await readable(method);
    await keepAnswerOnClose('answered', { documentId, tabId }, { kind: 'answered' });
    const read = vi.fn(fetch);
    vi.stubGlobal('fetch', read);
    await approve(method);
    await expectNoApproval(alreadyAnswered);
    expect(read).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
    expect(browser.answers).toEqual([]);
  });

  it('takes no approval when its answer could not be recorded', async () => {
    // A window of its own, because the page remembers this one until it is closed.
    browser = requestWindow(method === 'signPsbt' ? 12 : 13);
    vi.stubGlobal('chrome', browser.chrome);
    openRequest(method);
    await readable(method);
    // The approval is stored; the answer after it is not.
    vi.stubGlobal('fetch', () => {
      browser.failWrites(1);
      return Promise.resolve(Response.json({}, { status: 503 }));
    });
    await approve(method);
    await screen.findByTestId('next-page');
    showPage(method);
    await expectNoApproval(alreadyAnswered);
    expect(browser.answers).toEqual([refused]);
  });

  it('is approved once: loaded again while it is sent, it is not sent twice', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    openRequest(method);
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
    openRequest(method);
    await readable(method);
    await browser.chrome.storage.session.set({
      [`answer-on-close-${browser.windowId}`]: { stage: 'later' },
    });
    await approve(method);
    await expectNoApproval(alreadyApproved);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe('a request the person cancelled', () => {
  it('of signPsbt is not signed when its page is loaded again', async () => {
    openRequest('signPsbt');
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
    openRequest('signPsbt');
    await readable('signPsbt');
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByText('Cancel'));
    await settle();
    expect(browser.answers).toHaveLength(1);
  });

  it('of signPsbt offers no Retry any more', async () => {
    network[txid] = 503;
    openRequest('signPsbt');
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtReadAgain);
    fireEvent.click(screen.getByText('Cancel'));
    await screen.findByText(alreadyAnswered);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtReadAgain)).toBeNull();
    expect(screen.getByText('Confirm').closest('button')).toHaveProperty('disabled', true);
  });

  it('of sendTransfer is not approved before the window is gone', async () => {
    openRequest('sendTransfer');
    await readable('sendTransfer');
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByText('Approve'));
    await closeWindow();
    expect(browser.answers).toEqual([rejected]);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});
