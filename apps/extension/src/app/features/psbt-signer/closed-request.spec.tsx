// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { Route, Routes } from 'react-router';

import { bytesToHex } from '@noble/hashes/utils';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import * as btc from '@scure/btc-signer';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { type EsploraAnswer, esploraTxFetch } from '@tests/unit/esplora-tx-fetch';
import {
  fingerprint,
  foreignKey,
  psbtOf,
  segwitPayment,
  walletWrapper,
} from '@tests/unit/psbt-signing-wallet';
import { requestWindow } from '@tests/unit/request-window';

import { createMoney } from '@leather.io/utils';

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
vi.mock('@app/features/container/headers/popup.header', () => ({ PopupHeader: () => null }));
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

function SendTransfer() {
  return useRpcSendTransferActions().approverActions;
}

/** Opens the request; `heardBy` says which of the background's listeners still live. */
function openRequest(
  method: Method,
  {
    isComplete = true,
    heardBy = 'both',
  }: { isComplete?: boolean; heardBy?: 'both' | 'restarted' } = {}
) {
  if (heardBy === 'both') {
    sendErrorResponseOnUserPopupClose({
      documentId,
      tabId,
      id: browser.windowId,
      request: { jsonrpc: '2.0', id: requestId, method: 'getInfo' },
    });
  }
  answerClosedRequests();
  const inputs = [{ txid, index: 0, witnessUtxo: { script: own.script, amount: BigInt(value) } }];
  const psbt = psbtOf(isComplete ? inputs : [...inputs, foreignInput]);
  mocks.params = new URLSearchParams({
    origin: 'https://site.example',
    tabId: String(tabId),
    documentId,
    requestId,
    hex: bytesToHex(psbt.toPSBT()),
    broadcast: 'true',
  });
  const Wrapper = walletWrapper();
  render(
    <Wrapper>
      <RadixTooltip.Provider>
        <Routes>
          <Route path="/" element={method === 'signPsbt' ? <RpcSignPsbt /> : <SendTransfer />} />
          <Route path="*" element={<output data-testid="next-page" />} />
        </Routes>
      </RadixTooltip.Provider>
    </Wrapper>
  );
}
async function approve(method: Method) {
  const button = await screen.findByText(method === 'signPsbt' ? 'Confirm' : 'Approve');
  await waitFor(() => expect(button.closest('button')).toHaveProperty('disabled', false));
  fireEvent.click(button);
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
const notSent = answered({
  code: 4002,
  message:
    'The wallet window was closed before the transaction was sent. The transaction was not sent.',
});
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
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ txid })));
    vi.useFakeTimers();
    browser.close();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(browser.answers).toEqual([
      answered({ code: -32603, message: closedWhileSending, data: { txid: sent } }),
    ]);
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
    expect(storedAtPost).toEqual([
      expect.objectContaining({ answer: expect.objectContaining({ kind: 'look-up', txid: sent }) }),
    ]);
  });

  it('is closed after the background restarted while sending: its txid', async () => {
    mocks.post.mockReturnValue(new Promise(() => undefined));
    openRequest(method, { heardBy: 'restarted' });
    await approve(method);
    const sent = await postedTxid();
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

describe('a signPsbt request the person cancelled', () => {
  it('is not signed any more, also when Confirm is pressed before the window is gone', async () => {
    openRequest('signPsbt');
    await waitFor(() =>
      expect(screen.getByText('Confirm').closest('button')).toHaveProperty('disabled', false)
    );
    const read = vi.fn(fetch);
    vi.stubGlobal('fetch', read);
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() => expect(read).toHaveBeenCalled());
    await settle();
    await closeWindow();
    expect(browser.answers).toEqual([
      answered({ code: 4001, message: 'User rejected signing PSBT request' }),
      rejected,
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
