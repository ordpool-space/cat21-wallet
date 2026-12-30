// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';
// Without it the window has not read what is stored, and signs nothing.
import '@tests/unit/window-reads-wallet';

import type { ReactNode } from 'react';
import { useDispatch } from 'react-redux';
import { Route, Routes, useLocation, useNavigate } from 'react-router';

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import * as btc from '@scure/btc-signer';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PsbtSelectors } from '@tests/selectors/requests.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { hold } from '@tests/unit/approve-without-hold';
import {
  type EsploraAnswer,
  type EsploraOutput,
  esploraTransaction,
  esploraTxFetch,
  listTransaction,
  nameOfTx,
  txidNamed,
} from '@tests/unit/esplora-tx-fetch';
import { handEncodedPsbt } from '@tests/unit/hand-encoded-psbt';
import { largeScriptCoin, oversizedInputs } from '@tests/unit/oversized-inputs';
import {
  coinsSent,
  fingerprint,
  foreignKey,
  psbtOf,
  secondAccountKeys,
  segwitAccount,
  segwitKey,
  segwitPayment,
  switchToSecondAccount,
  taprootKey,
  taprootPayment,
  walletWrapper,
} from '@tests/unit/psbt-signing-wallet';
import { requestWindow } from '@tests/unit/request-window';
import { isWatched, openWindow, scrollToEnd } from '@tests/unit/scrolled-window';
import { followSendRecords } from '@tests/unit/send-records';
import { sendingWorker } from '@tests/unit/sending-worker';
import { onBuiltIn } from '@tests/unit/sent-on';
import { messageCoin, messageOutput } from '@tests/unit/signed-message';
import { givePagesTime } from '@tests/unit/whole-page';
import { type UtxoClassification, parseCatId, shortenIdentifier } from 'ordpool-sdk/core';

import { getPsbtTxInputs } from '@leather.io/bitcoin';
import {
  BITCOIN_API_BASE_URL_SIGNET,
  BITCOIN_API_BASE_URL_TESTNET3,
  BITCOIN_API_BASE_URL_TESTNET4,
  type BitcoinNetworkModes,
  type MarketData,
  WalletDefaultNetworkConfigurationIds,
  createMarketData,
  createMarketPair,
} from '@leather.io/models';
import { createMoney, truncateMiddle } from '@leather.io/utils';

import { askTouchedAmong, sendOverPort } from '@shared/cat21/send-messages';
import { type SendRefusal, SendRefusedError } from '@shared/cat21/send-refusals';
import { logger } from '@shared/logger';
import { keepRequest, requestKeyParam } from '@shared/messaging/answer-on-window-close';

import {
  assetDetails,
  cleanScan,
  hasAssets,
} from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import { RpcSignPsbt } from '@app/pages/rpc-sign-psbt/rpc-sign-psbt';
import type { CoinSpend, CoinSpender } from '@background/cat21/outspend-read';

import { PsbtSigner } from './psbt-signer';
import { signingPlanCopy } from './psbt-signing-plan';
import type { RequestApproval } from './psbt-signing.types';

// The second a button waits is of no matter here.
vi.mock(
  '@app/features/shown-fee/use-deliberate-press',
  () => import('@tests/unit/approve-without-hold')
);

/**
 * A site's signPsbt request through the real page, the real signer and a real
 * account key.
 * The bitcoin API is answered at `fetch`, the content scan at its own boundary.
 */

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams(),
  sendMessage: vi.fn(),
  broadcast: vi.fn(),
  scan: vi.fn(),
  highestUsedIndices: vi.fn(),
  /** What the check of the finished signature takes for shown; null for what the dialog showed. */
  shownInstead: { current: null as object | null },
  feeRates: vi.fn(),
  /** The price of bitcoin; null while none is known. */
  price: { current: null as MarketData | null },
}));
// The real check. A test can give it another request than the one on the screen.
vi.mock('./signed-as-shown', async importOriginal => {
  const real = await importOriginal<typeof import('./signed-as-shown')>();
  function check(
    before: btc.Transaction,
    after: btc.Transaction | undefined,
    shown: RequestApproval['shown'],
    ours: Parameters<typeof real.assertSignedAsShown>[3]
  ) {
    const assertShown: typeof real.assertSignedAsShown = real.assertSignedAsShown;
    assertShown(before, after, { ...shown, ...mocks.shownInstead.current }, ours);
  }
  return { ...real, assertSignedAsShown: check };
});
// No scan ran yet: the wallet knows its addresses from its keys alone.
vi.mock('@leather.io/services', async importOriginal => ({
  ...(await importOriginal<object>()),
  getAddressScanService: () => ({ highestUsedIndices: mocks.highestUsedIndices }),
  getOrdpoolFeeRatesClient: () => ({ fetchBitcoinFeeRates: mocks.feeRates }),
}));
vi.mock('@app/common/initial-search-params', () => ({
  get initialSearchParams() {
    return mocks.params;
  },
}));
vi.mock('@app/features/plain-send-coins/classify-coin', () => ({ classifyOutpointAt: mocks.scan }));
vi.mock('@app/features/container/headers/popup.header', () => ({ PopupHeader: () => null }));
vi.mock('@app/query/common/compliance-checker/compliance-checker.query', () => ({
  useBreakOnNonCompliantEntity: () => undefined,
}));
vi.mock('@app/routes/hooks/use-on-tab-closed', () => ({ useOnOriginTabClose: () => undefined }));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => mocks.price.current,
  useCalculateBitcoinFiatValue: () => () => undefined,
}));
vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBroadcastWithoutCoinRead: () => ({ broadcastTx: mocks.broadcast, isBroadcasting: false }),
}));
vi.mock('@app/hooks/use-user-settings', () => ({
  useUserSettings: () => ({ network: { id: 'mainnet' } }),
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@shared/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  closeWindow: () => undefined,
}));

givePagesTime();

const differently =
  'This request describes a coin differently than the network does, so nothing was signed.';
const inTwoWays = 'This request describes a coin in two different ways, so nothing was signed.';
const notChecked =
  'The coins in this request could not be checked just now, so nothing was signed. Try again in a moment.';
const notProven =
  'This request spends a coin that the network does not know yet, and does not prove what it holds, so nothing was signed. If the coin was sent just now, try again in a moment.';
const feeUnknown =
  'The fee could not be checked, because this transaction spends a coin that the network does not know yet.';
const feeNotChecked =
  'The fee could not be checked, because a coin of this transaction could not be checked just now.';
const feeConsent = 'I confirm although the fee could not be checked.';
const feeKnownNow = 'The fee is known now. Check it and approve again.';
const feeKnownAtTheEnd =
  'The fee of this request is known now, and you have not seen it yet, so nothing was signed. Start the request again from the site.';

const feeReading = 'Checking the coins of this transaction on the network…';

const txid = 'ab'.repeat(32);
const foreignTxid = 'cd'.repeat(32);
const apis = {
  mainnet: 'https://api.ordpool.space/api',
  testnet: BITCOIN_API_BASE_URL_TESTNET3,
  testnet4: BITCOIN_API_BASE_URL_TESTNET4,
  signet: BITCOIN_API_BASE_URL_SIGNET,
};

type Input = Parameters<btc.Transaction['addInput']>[0];
const amount = 5_000n;

function own(script: Uint8Array, extra: Input = {}): Input {
  return { txid, index: 0, witnessUtxo: { script, amount }, ...extra };
}
function foreign(index: number, script = btc.p2wpkh(foreignKey.publicKey).script): Input {
  return { txid: foreignTxid, index, witnessUtxo: { script, amount } };
}
const foreignSh = btc.p2sh(btc.p2wpkh(foreignKey.publicKey));
const policy = btc.p2wsh(btc.p2ms(1, [foreignKey.publicKey, segwitKey.publicKey]));
const leaf = btc.p2tr(
  foreignKey.publicKey.slice(1),
  btc.p2tr_pk(taprootKey.publicKey.slice(1)),
  undefined,
  true
);
const policyInput = own(policy.script, { witnessScript: policy.witnessScript });
const leafInput = own(leaf.script, {
  tapInternalKey: leaf.tapInternalKey,
  tapMerkleRoot: leaf.tapMerkleRoot,
  tapLeafScript: leaf.tapLeafScript,
});
const paymentInput = own(segwitPayment().script);

function addressOf(script: Uint8Array, mode: BitcoinNetworkModes) {
  const hrp = { mainnet: 'bc', testnet: 'tb', signet: 'tb', regtest: 'bcrt' }[mode];
  return btc.Address({ ...btc.NETWORK, bech32: hrp }).encode(btc.OutScript.decode(script));
}
/** What the API lists for the coin of `input` (output 0 of `txid`). */
function outputOf(input: Input, mode: BitcoinNetworkModes = 'mainnet') {
  if (!input.witnessUtxo) throw new Error('The test input has no coin');
  const { script, amount: value } = input.witnessUtxo;
  return {
    scriptpubkey: bytesToHex(script),
    scriptpubkey_address: addressOf(script, mode),
    value: Number(value),
  };
}

/** The coin was sent as `input` gives it, and the request gives it with this difference. */
function differing(input: Input, difference: { script?: Uint8Array; amount?: bigint }): Input {
  const [sent] = coinsSent([input]);
  if (!sent.witnessUtxo) throw new Error('The test input has no coin');
  return { ...sent, witnessUtxo: { ...sent.witnessUtxo, ...difference } };
}

const network: Record<string, Record<string, EsploraAnswer>> = {};
/** The bitcoin API of `mode` holds the coins of these inputs, as the inputs give them. */
function serveCoins(inputs: Input[], mode: Exclude<keyof typeof apis, 'testnet4'> = 'mainnet') {
  const answers: Record<string, EsploraOutput[]> = {};
  for (const input of inputs) {
    const outputs = (answers[String(input.txid)] ??= []);
    outputs[input.index ?? 0] = outputOf(input, mode);
  }
  network[apis[mode]] = answers;
}
let api: ReturnType<typeof esploraTxFetch>;
/** What the network says of a coin that was signed for before. */
const spend = vi.fn<() => Promise<CoinSpend>>();
/** Which transaction the network says spends each coin; null for none. */
const spenders =
  vi.fn<
    (bitcoinUrl: string, outpoints: readonly string[]) => Promise<Map<string, CoinSpender | null>>
  >();
let worker: ReturnType<typeof sendingWorker>;
/** The window of a request, connected to the service worker. */
function chromeOf(windowId?: number) {
  const { chrome } = requestWindow(windowId);
  return {
    ...chrome,
    runtime: { ...chrome.runtime, connect: worker.connect },
    tabs: { sendMessage: mocks.sendMessage },
  };
}

interface Request {
  inputs: Input[];
  /** The request as it is sent, when not the PSBT of `inputs`. */
  hex?: string;
  broadcast?: boolean;
  networkId?: string;
  signAtIndex?: number[];
  /** The sighash types the site allows. */
  allowed?: number[];
  descriptor?: string;
}

function LocationState() {
  const { state } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="error">{JSON.stringify(state)}</output>
      <button onClick={() => void navigate(-1)}>Back of the browser</button>
    </>
  );
}

const requestKey = 'request-key';

/** `beside` is on the screen next to the request. */
function openRequest(request: Request, beside?: ReactNode) {
  const { inputs, networkId, signAtIndex, descriptor, broadcast } = request;
  const hex = request.hex ?? bytesToHex(psbtOf(inputs).toPSBT());
  mocks.params = new URLSearchParams({
    origin: 'https://site.example',
    tabId: '7',
    documentId: 'DOC',
    ...(networkId ? { network: networkId } : {}),
  });
  mocks.params.set('requestId', 'request');
  mocks.params.set(requestKeyParam, requestKey);
  mocks.params.set('hex', hex);
  if (descriptor) mocks.params.set('descriptor', descriptor);
  request.allowed?.forEach(type => mocks.params.append('allowedSighash', String(type)));
  if (broadcast) mocks.params.set('broadcast', 'true');
  signAtIndex?.forEach(index => mocks.params.append('signAtIndex', String(index)));
  const Wrapper = walletWrapper();
  return render(
    <Wrapper>
      <RadixTooltip.Provider>
        <Routes>
          <Route path="/" element={<RpcSignPsbt />} />
          <Route path="*" element={<LocationState />} />
        </Routes>
        {beside}
      </RadixTooltip.Provider>
    </Wrapper>
  );
}

function confirmButton() {
  return screen.getByTestId('sign-psbt-confirm-button');
}
async function confirm() {
  await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  fireEvent.click(confirmButton());
}
function feeBox() {
  return screen.queryByRole<HTMLInputElement>('checkbox', { name: feeConsent });
}
/** Ticks the box of a fee that could not be checked. */
async function tickFee() {
  fireEvent.click(await screen.findByRole('checkbox', { name: feeConsent }));
}
/** Ticks the box of every coin whose assets leave or may leave; there is one at least. */
async function tickAssets() {
  const boxes = await screen.findAllByRole<HTMLInputElement>('checkbox', {
    name: /^I (?:give|know|understand)/u,
  });
  for (const box of boxes) {
    expect(box.checked).toBe(false);
    fireEvent.click(box);
  }
}
/** The PSBT the site gets back. */
async function signedPsbt() {
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(1));
  const answer = JSON.stringify(mocks.sendMessage.mock.calls[0]);
  const hex = /"hex":"([0-9a-f]+)"/u.exec(answer)?.[1];
  if (!hex) throw new Error(`The site got no PSBT: ${answer}`);
  return btc.Transaction.fromPSBT(hexToBytes(hex), { allowUnknownInputs: true });
}
function signatures(tx: btc.Transaction) {
  return getPsbtTxInputs(tx).map(
    input =>
      (input.partialSig?.length ?? 0) +
      (input.tapKeySig ? 1 : 0) +
      (input.tapScriptSig?.length ?? 0)
  );
}
/** After Confirm signed nothing, the site has the wallet's refusal. */
function expectNoSignature() {
  const refusal = {
    jsonrpc: '2.0',
    id: 'request',
    error: { code: -32600, message: 'The wallet returned no signature for this request.' },
  };
  expect(mocks.sendMessage.mock.calls).toEqual([[7, refusal, { documentId: 'DOC' }]]);
}
function namedCoins() {
  const section = screen.queryByTestId(SendCryptoAssetSelectors.PsbtSignedInputContent);
  return [...(section?.querySelectorAll('[title*=":"]') ?? [])].map(node => {
    const [spent, vout] = (node.getAttribute('title') ?? '').split(':');
    return `${nameOfTx(spent)}:${vout}`;
  });
}

/** The background kept the request before its window opened. */
function keepSiteRequest() {
  const frame = { documentId: 'DOC', tabId: 7 };
  return keepRequest(requestKey, { frame, response: 'rejected', ifUnreadable: 'unknown' });
}

beforeEach(async () => {
  openWindow();
  for (const key of Object.keys(network)) delete network[key];
  api = esploraTxFetch(network);
  vi.stubGlobal('fetch', api.fetch);
  spend.mockReset().mockResolvedValue('unspent');
  spenders
    .mockReset()
    .mockImplementation((_, outpoints) =>
      Promise.resolve(new Map(outpoints.map(outpoint => [outpoint, null])))
    );
  worker = sendingWorker(
    () => Promise.reject(new Error('nothing is sent here')),
    undefined,
    spend,
    spenders
  );
  vi.stubGlobal('chrome', chromeOf());
  mocks.sendMessage.mockReset();
  mocks.broadcast.mockReset();
  mocks.shownInstead.current = null;
  mocks.price.current = null;
  mocks.scan.mockReset();
  mocks.feeRates.mockReset();
  mocks.highestUsedIndices.mockReturnValue({ receive: -1, change: -1 });
  mocks.scan.mockResolvedValue(cleanScan);
  await keepSiteRequest();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a signPsbt request', () => {
  it.each([
    ['payment address', paymentInput],
    ['ordinals address', own(taprootPayment().script)],
    ['P2WSH with our key', policyInput],
    ['taproot leaf with our key', leafInput],
  ])('names and signs a coin of the %s next to foreign inputs', async (_, input) => {
    const inputs = [
      foreign(0),
      input,
      { ...foreign(1), witnessUtxo: { script: foreignSh.script, amount } },
    ];
    serveCoins(inputs);
    openRequest({ inputs });
    expect(namedCoins()).toEqual([`${txid}:0`]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([0, 1, 0]);
  });

  it('leaves a foreign taproot input as it came', async () => {
    const script = btc.p2tr(foreignKey.publicKey.slice(1)).script;
    const inputs = [paymentInput, { ...foreign(0), witnessUtxo: { script, amount } }];
    serveCoins(inputs);
    openRequest({ inputs });
    await confirm();
    const tx = await signedPsbt();
    expect(signatures(tx)).toEqual([1, 0]);
    expect(tx.getInput(1).tapInternalKey).toBeUndefined();
  });

  it('refuses an index the site named that the account has no key for', async () => {
    const inputs = [paymentInput, foreign(0)];
    serveCoins(inputs);
    openRequest({ inputs, signAtIndex: [0, 1] });
    const refusal = await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    expect(refusal.textContent).toContain('This account has no key for input 2');
    expect(confirmButton()).toHaveProperty('disabled', true);
  });

  it('signs only the index the site named', async () => {
    network[apis.mainnet] = { [txid]: [outputOf(paymentInput), outputOf(paymentInput)] };
    openRequest({
      inputs: [paymentInput, { ...paymentInput, index: 1 }],
      signAtIndex: [1],
    });
    expect(namedCoins()).toEqual([`${txid}:0`, `${txid}:1`]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([0, 1]);
  });

  it.each([
    ['testnet', 'Testnet3'],
    ['signet', 'Signet'],
  ])('refuses a request for %s whose coin is not found there', async (networkId, name) => {
    network[apis.mainnet] = { [txid]: [outputOf(paymentInput)] };
    openRequest({ inputs: [paymentInput], networkId });
    expect(screen.getByTestId(SendCryptoAssetSelectors.PsbtNetwork).textContent).toBe(
      `Network: ${name}`
    );
    const refusal = await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    expect(refusal.textContent).toContain(
      `This request is for ${name}, but a coin in it could not be found there, so nothing was signed.`
    );
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(confirmButton());
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['mainnet', 'segwit', 'withParent'],
    ['mainnet', 'taproot', 'withoutParent'],
    ['testnet', 'segwit', 'withoutParent'],
    ['testnet', 'taproot', 'withParent'],
  ] as const)(
    'refuses a message it cannot show, before Confirm: %s, %s, %s',
    async (networkId, kind, parent) => {
      const coin = messageCoin('A text of the site', kind, networkId)[parent];
      const hex = bytesToHex(psbtOf([coin], [messageOutput]).toPSBT());
      openRequest({ inputs: [], hex, networkId });
      const refusal = await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
      expect(refusal.textContent).toContain(
        'This website may be asking you to sign a message as if it were a transaction. The wallet cannot show you that message, so nothing was signed.'
      );
      expect(confirmButton()).toHaveProperty('disabled', true);
      fireEvent.click(confirmButton());
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    }
  );

  it('signs a testnet coin the testnet has, and shows the network', async () => {
    network[apis.testnet] = { [txid]: [outputOf(paymentInput, 'testnet')] };
    openRequest({ inputs: [paymentInput], networkId: 'testnet' });
    expect(screen.getByTestId(SendCryptoAssetSelectors.PsbtNetwork).textContent).toBe(
      'Network: Testnet3'
    );
    await tickAssets();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it.each([
    ['testnet', 'Testnet3', 'testnet'],
    ['testnet4', 'Testnet4', 'testnet'],
    ['signet', 'Signet', 'signet'],
  ] as const)('takes an approval for a coin that %s has', async (networkId, name, mode) => {
    network[apis[networkId]] = { [txid]: [outputOf(paymentInput, mode)] };
    openRequest({ inputs: [paymentInput], networkId });
    await tickAssets();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toBeNull();
    expect(screen.getByTestId(SendCryptoAssetSelectors.PsbtNetwork).textContent).toBe(
      `Network: ${name}`
    );
    fireEvent.click(confirmButton());
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('refuses a coin of testnet4 that its server lists at a mainnet address', async () => {
    network[apis.testnet4] = { [txid]: [outputOf(paymentInput, 'mainnet')] };
    openRequest({ inputs: [paymentInput], networkId: 'testnet4' });
    const refusal = await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    expect(refusal.textContent).toContain(differently);
    expect(confirmButton()).toHaveProperty('disabled', true);
  });

  it('shows no network line on mainnet', async () => {
    network[apis.mainnet] = { [txid]: [outputOf(paymentInput)] };
    openRequest({ inputs: [paymentInput] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtNetwork)).toBeNull();
  });

  it('refuses a mainnet coin whose amount differs from the network', async () => {
    serveCoins([paymentInput]);
    openRequest({ inputs: [differing(paymentInput, { amount: 9_999n })] });
    const refusal = await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    expect(refusal.textContent).toContain(differently);
    expect(confirmButton()).toHaveProperty('disabled', true);
  });

  it('says that a mainnet coin was not found, and signs when the signature fixes every coin', async () => {
    openRequest({ inputs: [own(taprootPayment().script)] });
    expect((await screen.findByTestId(SendCryptoAssetSelectors.PsbtCoinNotFound)).textContent).toBe(
      'This coin was not found on the network.'
    );
    await tickFee();
    await tickAssets();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('refuses a mainnet coin nobody can prove, until the network has it', async () => {
    openRequest({ inputs: [paymentInput] });
    await expectRefused(notProven);
    serveCoins([paymentInput]);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain));
    await confirm();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toBeNull();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it.each([
    ['amount', { amount: 9_999n }],
    ['owner', { script: btc.p2wpkh(foreignKey.publicKey).script }],
  ])('refuses it still when the network has it with another %s', async (_, difference) => {
    openRequest({
      inputs: [ordinalsInput, differing({ ...paymentInput, txid: foreignTxid }, difference)].map(
        input => ({ ...input, sighashType: btc.SigHash.ALL_ANYONECANPAY })
      ),
      allowed: [btc.SigHash.ALL_ANYONECANPAY],
    });
    await expectRefused(notProven);
    serveCoins([ordinalsInput, { ...paymentInput, txid: foreignTxid }]);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain));
    await waitFor(async () => expect(await refusalText()).toContain(differently));
    await expectRefused(differently);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtReadAgain)).toBeNull();
  });

  it('refuses while a mainnet coin could not be read, and signs after another read', async () => {
    network[apis.mainnet] = { [txid]: 503 };
    openRequest({ inputs: [paymentInput] });
    const refusal = await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    expect(refusal.textContent).toContain(notChecked);
    expect(confirmButton()).toHaveProperty('disabled', true);
    serveCoins([paymentInput]);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain));
    await confirm();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toBeNull();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('reads the coin again after Confirm, and signs nothing when it changed', async () => {
    network[apis.mainnet] = { [txid]: [outputOf(paymentInput)] };
    openRequest({ inputs: [paymentInput] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(api.calls).toHaveLength(1);
    network[apis.mainnet] = {
      [txid]: [{ ...outputOf(paymentInput), scriptpubkey_address: 'another' }],
    };
    fireEvent.click(confirmButton());
    const error = await screen.findByTestId('error');
    expect(JSON.parse(error.textContent ?? '')).toEqual({
      message: differently,
      title: 'Failed to sign',
    });
    expect(api.calls).toHaveLength(2);
    expectNoSignature();
  });

  it('names the way that is left when the coin cannot be read after Confirm', async () => {
    serveCoins([paymentInput]);
    openRequest({ inputs: [paymentInput] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    network[apis.mainnet] = { [txid]: 503 };
    fireEvent.click(confirmButton());
    expect((await screen.findByTestId('error')).textContent).toContain(
      'The coins in this request could not be checked just now, so nothing was signed. Start the request again from the site.'
    );
    expectNoSignature();
  });

  it('keeps Confirm disabled while the content scan runs, and live once it ended unknown', async () => {
    network[apis.mainnet] = { [txid]: [outputOf(paymentInput)] };
    const scan = Promise.withResolvers<UtxoClassification>();
    mocks.scan.mockReturnValue(scan.promise);
    openRequest({ inputs: [paymentInput] });
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(await screen.findByText('Checking…')).toBeTruthy();
    expect(confirmButton()).toHaveProperty('disabled', true);
    scan.reject(new Error('ord answered HTTP 503'));
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtSignedInputUnknown);
    await tickAssets();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  });

  it('keeps Confirm disabled and says so while the coin is read', async () => {
    const answer = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', () => answer.promise);
    openRequest({ inputs: [paymentInput] });
    const line = await screen.findByTestId(SendCryptoAssetSelectors.PsbtCoinReading);
    expect(line.textContent).toBe('Checking this coin on the network…');
    expect(confirmButton()).toHaveProperty('disabled', true);
    answer.resolve(Response.json(esploraTransaction(txidNamed(txid), [outputOf(paymentInput)])));
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtCoinReading)).toBeNull();
  });
});

describe('a request with a descriptor', () => {
  const descriptor = `wsh(multi(1,${bytesToHex(foreignKey.publicKey)},${segwitAccount.publicExtendedKey}/0/0))`;
  const locked = own(policy.script);

  it('signs the locked input only', async () => {
    const inputs = [locked, { ...paymentInput, txid: foreignTxid }];
    serveCoins(inputs);
    openRequest({ inputs, descriptor });
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
    const reads = [txid, foreignTxid].map(name => `${apis.mainnet}/tx/${txidNamed(name)}`);
    expect(api.calls).toEqual([...reads, ...reads]);
  });

  it('shows no amount of the policy when the network contradicts its coin', async () => {
    serveCoins([locked]);
    openRequest({ inputs: [differing(locked, { amount: 9_999n })], descriptor });
    expect(screen.getByText('Amount leaving policy')).toBeTruthy();
    await expectRefused(differently);
    expect(screen.queryByText('Amount leaving policy')).toBeNull();
    expectNoAmount();
  });

  it('refuses it on a test network that does not have the coin', async () => {
    openRequest({ inputs: [locked], descriptor, networkId: 'testnet' });
    const refusal = await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    expect(refusal.textContent).toContain('This request is for Testnet3');
    expect(confirmButton()).toHaveProperty('disabled', true);
  });
});

/** An unsigned transaction whose output 0 is the coin of `input`, and an input that spends it. */
function withParent(input: Input): Input {
  if (!input.witnessUtxo) throw new Error('The test input has no coin');
  const parent = new btc.Transaction({ allowUnknownOutputs: true });
  parent.addInput({ ...foreign(5), txid: 'ee'.repeat(32) });
  parent.addOutput(input.witnessUtxo);
  parent.sign(foreignKey.privateKey);
  parent.finalize();
  return { ...input, txid: parent.id, index: 0, nonWitnessUtxo: parent.extract() };
}
async function refusalText() {
  return (await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal)).textContent;
}
async function expectRefused(sentence: string) {
  expect(await refusalText()).toContain(sentence);
  expect(confirmButton()).toHaveProperty('disabled', true);
  expect(screen.queryByText('Transaction fee')).toBeNull();
  fireEvent.click(confirmButton());
  expect(mocks.sendMessage).not.toHaveBeenCalled();
}
/** No amount, and nothing to open that has one. */
function expectNoAmount() {
  expect(document.body.textContent).not.toMatch(/\d\s*(?:BTC|sats?)\b/u);
  expect(screen.queryByText('Inputs and Outputs')).toBeNull();
  expect(screen.queryByText('Raw transaction')).toBeNull();
}
const ordinalsInput = own(taprootPayment().script, { index: 1 });
/** Another coin of the wallet; where nobody knows it, the fee takes a tick. */
const secondCoin = foreign(0, taprootPayment().script);

describe('every input of a request', () => {
  it.each<[string, Parameters<typeof differing>[1]]>([
    ['amount', { amount: 9_999n }],
    ['script', { script: taprootPayment().script }],
  ])('has the %s of the network, or the request is refused', async (_, difference) => {
    serveCoins([paymentInput, foreign(0)]);
    const inputs = [paymentInput, differing(foreign(0), difference)];
    openRequest({ inputs, signAtIndex: [0] });
    await expectRefused(differently);
  });

  it('shows no amount when the network contradicts one coin of several', async () => {
    const inputs = [paymentInput, ordinalsInput, foreign(0)];
    serveCoins(inputs);
    openRequest({
      inputs: [paymentInput, ordinalsInput, differing(foreign(0), { amount: 9_999n })],
    });
    await expectRefused(differently);
    expectNoAmount();
  });

  it('shows the amounts when the network agrees with every coin', async () => {
    const inputs = [paymentInput, ordinalsInput, foreign(0)];
    serveCoins(inputs);
    openRequest({ inputs });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const transfer = screen.getByTestId(SendCryptoAssetSelectors.PsbtTransfer);
    expect(transfer.textContent?.match(/5\s000\ssats/gu)).toHaveLength(2);
    expect(screen.getByText('Inputs and Outputs')).toBeTruthy();
    expect(screen.getByText('Raw transaction')).toBeTruthy();
  });

  it.each<[string, EsploraAnswer | undefined, string]>([
    ['could not be read', 503, notChecked],
    ['is not known', undefined, notProven],
  ])('shows no amount while a coin %s, and all of them after another read', async (...given) => {
    const [, answer, sentence] = given;
    const inputs = [paymentInput, foreign(0)];
    serveCoins([paymentInput]);
    if (answer !== undefined) network[apis.mainnet][foreignTxid] = answer;
    openRequest({ inputs });
    await expectRefused(sentence);
    expectNoAmount();
    serveCoins(inputs);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain));
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const transfer = screen.getByTestId(SendCryptoAssetSelectors.PsbtTransfer);
    expect(transfer.textContent).toMatch(/5\s000\ssats/u);
    expect(screen.getByText('9 000 sats')).toBeTruthy();
    expect(screen.getByText('Inputs and Outputs')).toBeTruthy();
    expect(screen.getByText('Raw transaction')).toBeTruthy();
  });

  it.each<[string, EsploraAnswer | undefined]>([
    ['could not be read', 503],
    ['is not known', undefined],
  ])('keeps the amounts when a coin %s and the signature fixes every coin', async (_, answer) => {
    serveCoins([ordinalsInput]);
    if (answer !== undefined) network[apis.mainnet][foreignTxid] = answer;
    openRequest({ inputs: [ordinalsInput, foreign(0)] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const transfer = screen.getByTestId(SendCryptoAssetSelectors.PsbtTransfer);
    expect(transfer.textContent).toMatch(/5\s000\ssats/u);
    expect(screen.getByText('Raw transaction')).toBeTruthy();
  });

  it('refuses a coin of the wallet that the request gives as somebody else’s', async () => {
    const others = { ...ordinalsInput, txid: foreignTxid };
    serveCoins([paymentInput, others]);
    const { script } = btc.p2wpkh(foreignKey.publicKey);
    openRequest({ inputs: [paymentInput, differing(others, { script })] });
    await expectRefused(differently);
  });

  it.each([
    ['second', [0]],
    ['first', [1]],
  ])('refuses when the %s own input differs and is not named', async (_, signAtIndex) => {
    const inputs = [paymentInput, ordinalsInput];
    serveCoins(inputs);
    const given = coinsSent(inputs).map((input, position) =>
      signAtIndex.includes(position) ? input : differing(input, { amount: 1n })
    );
    openRequest({ inputs: given, signAtIndex });
    await expectRefused(differently);
  });

  it.each(['mainnet', 'testnet'] as const)('is read on %s, or refused', async mode => {
    serveCoins([paymentInput], mode);
    network[apis[mode]][foreignTxid] = 503;
    openRequest({ inputs: [paymentInput, foreign(0)], networkId: mode });
    await expectRefused(notChecked);
  });

  it.each(['mainnet', 'testnet'] as const)(
    'may be unknown to %s when it is not ours and ours fix it, and then no fee figure is shown',
    async mode => {
      serveCoins([ordinalsInput], mode);
      openRequest({ inputs: [ordinalsInput, foreign(0)], networkId: mode });
      const fee = await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown);
      expect(fee.textContent).toBe(feeUnknown);
      expect(screen.queryByText('9 000 sats')).toBeNull();
      // No index can say what a testnet coin carries.
      if (mode === 'testnet') await tickAssets();
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
    }
  );

  it.each(['mainnet', 'testnet'] as const)(
    'is refused when it is unknown to %s and nothing proves it',
    async mode => {
      serveCoins([paymentInput], mode);
      openRequest({ inputs: [paymentInput, foreign(0)], networkId: mode });
      await expectRefused(notProven);
    }
  );

  it('shows the fee once every coin is known', async () => {
    serveCoins([paymentInput, foreign(0)]);
    openRequest({ inputs: [paymentInput, foreign(0)] });
    expect(await screen.findByText('9 000 sats')).toBeTruthy();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown)).toBeNull();
  });

  it('shows the fee of an unknown coin whose whole parent the request carries', async () => {
    serveCoins([paymentInput]);
    openRequest({ inputs: [paymentInput, withParent(foreign(0))] });
    expect(await screen.findByText('9 000 sats')).toBeTruthy();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown)).toBeNull();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('shows the fee when a coin is not read whose whole parent the request carries', async () => {
    const proven = withParent(foreign(0));
    serveCoins([paymentInput]);
    network[apis.mainnet][String(proven.txid)] = 503;
    openRequest({ inputs: [paymentInput, proven] });
    expect(await screen.findByText('9 000 sats')).toBeTruthy();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown)).toBeNull();
    expect(screen.queryByText(feeReading)).toBeNull();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it.each<[string, Input[]]>([
    ['', []],
    [' and another one is not known', [{ ...foreign(0), txid: 'ef'.repeat(32) }]],
  ])('has no fee figure when one is not read%s, and the line says so', async (_, others) => {
    const inputs = [ordinalsInput, foreign(0), ...others];
    serveCoins([ordinalsInput]);
    network[apis.mainnet][foreignTxid] = 503;
    openRequest({ inputs });
    const fee = await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown);
    expect(fee.textContent).toBe(feeNotChecked);
    expect(screen.queryByText(feeReading)).toBeNull();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual(inputs.map((__, at) => (at === 0 ? 1 : 0)));
  });

  it.each<[string, EsploraAnswer | undefined, string]>([
    ['not known', undefined, 'The network did not find this coin.'],
    ['not read', 503, 'This coin could not be checked just now.'],
  ])('has a reason for its unknown content when it is %s', async (_, answer, reason) => {
    network[apis.mainnet] = answer === undefined ? {} : { [txid]: answer };
    openRequest({ inputs: [own(taprootPayment().script)] });
    const content = await screen.findByTestId(SendCryptoAssetSelectors.PsbtSignedInputUnknown);
    expect(content.getAttribute('title')).toBe(reason);
    await tickFee();
    await tickAssets();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  // The library decodes a version 0 PSBT with such copies; a version 2 one it does
  // not decode, and it does not name the copies in its error.
  it.each([0, 2])('refuses two copies of a coin that differ (PSBT version %i)', async version => {
    const input = withParent(paymentInput);
    serveCoins([input]);
    const hex = bytesToHex(psbtOf([input]).toPSBT(version));
    const coin = `881300000000000016${bytesToHex(segwitPayment().script)}`;
    const second = hex.lastIndexOf(coin);
    expect(hex.indexOf(coin)).toBeLessThan(second);
    openRequest({
      inputs: [],
      hex: `${hex.slice(0, second)}8913${hex.slice(second + 4)}`,
    });
    if (version === 0) return expectRefused(inTwoWays);
    expect(await screen.findByTestId('error')).toBeTruthy();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  describe.each([
    ['the payment key', segwitPayment().script],
    ['the ordinals key', taprootPayment().script],
  ])('tells the value of a coin of %s from its transaction', (_, script) => {
    const to = { script: foreignSh.script, amount: 0n };
    it.each([
      { told: 1n, sent: 0n, isKnown: true },
      { told: 1n, sent: 0n, isKnown: false },
      { told: 0n, sent: 1n, isKnown: true },
      { told: 0n, sent: 1n, isKnown: false },
    ])(
      'and refuses $told sats in the request for $sent sats in its parent (on the network: $isKnown)',
      async ({ told, sent, isKnown }) => {
        const { hex, txid: from } = handEncodedPsbt({ script, told, sent, hasParent: true, to });
        const listed = { ...outputOf(own(script)), value: Number(sent) };
        network[apis.mainnet] = isKnown ? { [from]: [listed] } : {};
        openRequest({ inputs: [], hex });
        await expectRefused(inTwoWays);
        expect(document.body.textContent).not.toMatch(/\d\s*(?:BTC|sats?)\b/u);
      }
    );

    // Our own coin of 0 sats without its parent looks like a message to sign.
    it.each([
      { told: 1n, sent: 0n, sentence: differently },
      { told: 10_000n, sent: 20_000n, sentence: differently },
      { told: 0n, sent: 1n, sentence: 'sign a message as if it were a transaction' },
    ])(
      'and refuses $told sats in a request without the parent for $sent sats on the network',
      async ({ told, sent, sentence }) => {
        const { hex, txid: from } = handEncodedPsbt({ script, told, sent, hasParent: false, to });
        const listed = { ...outputOf(own(script)), value: Number(sent) };
        network[apis.mainnet] = { [from]: [listed] };
        openRequest({ inputs: [], hex });
        await expectRefused(sentence);
        await waitFor(expectNoAmount);
      }
    );

    it('and keeps what the request says of a message whose coin the network has as told', async () => {
      const { hex, txid: from } = handEncodedPsbt({
        script,
        told: 0n,
        sent: 0n,
        hasParent: false,
        to,
      });
      network[apis.mainnet] = { [from]: [{ ...outputOf(own(script)), value: 0 }] };
      openRequest({ inputs: [], hex });
      await expectRefused('sign a message as if it were a transaction');
      await waitFor(() => expect(screen.queryByText('Checking…')).toBeNull());
      expect(api.calls).toEqual([`${apis.mainnet}/tx/${from}`]);
      expect(screen.getByText('Inputs and Outputs')).toBeTruthy();
      expect(screen.getByText('Raw transaction')).toBeTruthy();
    });

    it('and signs when both say the same', async () => {
      const { hex, txid: from } = handEncodedPsbt({
        script,
        told: 1n,
        sent: 1n,
        hasParent: true,
        to,
      });
      network[apis.mainnet] = { [from]: [{ ...outputOf(own(script)), value: 1 }] };
      openRequest({ inputs: [], hex });
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1]);
    });
  });

  // The network has the coin, so that only the request is at fault.
  it.each([
    {
      name: 'no coin',
      coin: { told: null, hasParent: false },
      sentence: signingPlanCopy.noCoinData,
      listed: [],
    },
    {
      name: 'a parent without that output',
      coin: { told: amount, hasParent: true, index: 7 },
      sentence: signingPlanCopy.describedTwice,
      listed: ['5 000 sats'],
    },
  ])('refuses an input that carries $name', async ({ coin, sentence, listed }) => {
    const { script } = segwitPayment();
    const to = { script: foreignScript, amount: 2_000n };
    const { hex, txid: from } = handEncodedPsbt({ script, sent: amount, to, ...coin });
    const outputs: EsploraOutput[] = [];
    outputs[coin.index ?? 0] = outputOf(own(script));
    network[apis.mainnet] = { [from]: outputs };
    openRequest({ inputs: [], hex });
    await expectRefused(sentence);
    expect(document.body.textContent).not.toMatch(/\d\s*(?:BTC|sats?)\b/u);
    // Unfolded, the list names only amounts the request gives.
    fireEvent.click(screen.getAllByText('See details')[0]);
    const amounts = document.body.textContent?.match(/\d[\d\s]*sats/gu) ?? [];
    expect(amounts.map(text => text.replaceAll('\u00a0', ' '))).toEqual([...listed, '2 000 sats']);
  });

  it('refuses a parent transaction that is not the one the input names', async () => {
    // Without signatures the library does not compare its hash with the txid.
    const parent = new btc.Transaction();
    parent.addInput({ txid: 'ee'.repeat(32), index: 0 });
    parent.addOutput({ script: segwitPayment().script, amount });
    serveCoins([paymentInput]);
    openRequest({
      inputs: [{ ...coinsSent([paymentInput])[0], nonWitnessUtxo: parent.toBytes(true, false) }],
    });
    await expectRefused(inTwoWays);
  });

  it('refuses an input without the data of its coin', async () => {
    serveCoins([paymentInput]);
    openRequest({ inputs: [paymentInput, { txid: foreignTxid, index: 0 }] });
    await expectRefused('This request does not say which coins it spends, so nothing was signed.');
  });

  it('refuses an own coin a test network does not have, also when it is not named', async () => {
    serveCoins([paymentInput], 'testnet');
    openRequest({
      inputs: [paymentInput, { ...ordinalsInput, txid: foreignTxid }],
      signAtIndex: [0],
      networkId: 'testnet',
    });
    await expectRefused(
      'This request is for Testnet3, but a coin in it could not be found there, so nothing was signed.'
    );
  });

  it('offers another read for a failed one only, not while a coin differs', async () => {
    serveCoins([paymentInput]);
    network[apis.mainnet][foreignTxid] = 503;
    openRequest({ inputs: [foreign(0), paymentInput] });
    await expectRefused(notChecked);
    expect(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain)).toBeTruthy();
    cleanup();

    openRequest({ inputs: [foreign(0), differing(paymentInput, { amount: 9_999n })] });
    await expectRefused(differently);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtReadAgain)).toBeNull();
  });

  it.each([5_000.5, -1])(
    'ends in a refusal when the network answers the amount %d',
    async value => {
      network[apis.mainnet] = { [txid]: [{ ...outputOf(paymentInput), value }] };
      openRequest({ inputs: [paymentInput] });
      await expectRefused(notChecked);
      expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtCoinReading)).toBeNull();
    }
  );

  it('leaves an own input that is final already as it came', async () => {
    const inputs = [paymentInput, ordinalsInput];
    serveCoins(inputs);
    const before = psbtOf(inputs);
    before.signIdx(segwitKey.privateKey, 0);
    before.finalizeIdx(0);
    openRequest({ inputs, hex: bytesToHex(before.toPSBT()) });
    await confirm();
    const tx = await signedPsbt();
    expect(tx.getInput(0).finalScriptWitness).toEqual(before.getInput(0).finalScriptWitness);
    expect(signatures(tx)).toEqual([0, 1]);
  });

  it('refuses a request without a coin of the wallet', async () => {
    serveCoins([foreign(0)]);
    openRequest({ inputs: [foreign(0)] });
    await expectRefused('This request has no coin this wallet can sign, so nothing was signed.');
  });

  it('refuses the same coin at two inputs', async () => {
    serveCoins([paymentInput]);
    openRequest({ inputs: [paymentInput, paymentInput] });
    await expectRefused('This request spends the same coin twice, so nothing was signed.');
  });

  it('refuses a sighash type that is not allowed, for the whole request', async () => {
    const single = { ...ordinalsInput, sighashType: btc.SigHash.SINGLE };
    serveCoins([paymentInput, ordinalsInput]);
    openRequest({ inputs: [paymentInput, single] });
    await expectRefused(
      'This request asks for a kind of signature this wallet does not give, so nothing was signed.'
    );
  });

  it('leaves a foreign input with such a sighash type alone', async () => {
    const inputs = [paymentInput, { ...foreign(0), sighashType: btc.SigHash.SINGLE }];
    serveCoins(inputs);
    openRequest({ inputs });
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });
});

describe.each([undefined, 'descriptor'])('Confirm of a request (%s)', kind => {
  const descriptor = kind && `wsh(pk(${segwitAccount.publicExtendedKey}/0/0))`;
  const input = descriptor ? own(btc.p2wsh(btc.p2pk(segwitKey.publicKey)).script) : paymentInput;

  async function clickWhileTheCoinIsRead(broadcast = false) {
    vi.stubGlobal('fetch', api.fetch);
    serveCoins([input]);
    const { unmount } = openRequest({ inputs: [input], descriptor, broadcast });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const held = Promise.withResolvers<Response>();
    const reads = vi.fn(() => held.promise);
    vi.stubGlobal('fetch', reads);
    const button = confirmButton();
    // Both within one render, before the button can turn busy.
    act(() => {
      button.click();
      button.click();
    });
    async function answer() {
      const response = Response.json(esploraTransaction(txidNamed(txid), [outputOf(input)]));
      held.resolve(response);
      await waitFor(() => expect(response.bodyUsed).toBe(true));
    }
    return { reads, unmount, answer };
  }

  it('makes one signature for two clicks', async () => {
    const { reads, answer } = await clickWhileTheCoinIsRead();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', true));
    expect(confirmButton().getAttribute('aria-busy')).toBe('true');
    await answer();
    expect(signatures(await signedPsbt())).toEqual([1]);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('signs nothing when the dialog was closed during the read', async () => {
    const { unmount, answer } = await clickWhileTheCoinIsRead();
    unmount();
    await answer();
    await new Promise(resolve => setTimeout(resolve));
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('broadcasts once, and not after the dialog closed', async () => {
    const first = await clickWhileTheCoinIsRead(true);
    await first.answer();
    await waitFor(() => expect(mocks.broadcast).toHaveBeenCalledTimes(1));
    first.unmount();
    // The second request, in a window of its own.
    vi.stubGlobal('chrome', chromeOf(12));
    await keepSiteRequest();
    const second = await clickWhileTheCoinIsRead(true);
    second.unmount();
    await second.answer();
    await new Promise(resolve => setTimeout(resolve));
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
  });

  it('goes on when Cancel is pressed after Confirm', async () => {
    const { answer } = await clickWhileTheCoinIsRead();
    const cancel = screen.getByTestId('sign-psbt-deny-button');
    expect(cancel).toHaveProperty('disabled', true);
    cancel.click();
    await answer();
    expect(signatures(await signedPsbt())).toEqual([1]);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('goes on when Cancel is pressed within the render of Confirm', async () => {
    serveCoins([input]);
    openRequest({ inputs: [input], descriptor });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const cancel = screen.getByTestId('sign-psbt-deny-button');
    act(() => {
      confirmButton().click();
      cancel.click();
    });
    expect(signatures(await signedPsbt())).toEqual([1]);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });
});

describe('a signature a request carries', () => {
  const inputs = [leafInput, ordinalsInput];
  function carrying(signatureOf: Input[]) {
    const signed = psbtOf(signatureOf);
    signed.signIdx(taprootKey.privateKey, 0);
    const tx = psbtOf(inputs);
    tx.updateInput(0, { tapScriptSig: signed.getInput(0).tapScriptSig }, true);
    return tx;
  }

  it('counts when it is ours and valid, next to the one still to make', async () => {
    serveCoins(inputs);
    const before = carrying(inputs);
    openRequest({ inputs, hex: bytesToHex(before.toPSBT()) });
    await confirm();
    const tx = await signedPsbt();
    expect(signatures(tx)).toEqual([1, 1]);
    expect(tx.getInput(0).tapScriptSig).toEqual(before.getInput(0).tapScriptSig);
  });

  it('refuses the request before Confirm when it is ours and not valid', async () => {
    serveCoins(inputs);
    const before = carrying([leafInput, foreign(0)]);
    openRequest({ inputs, hex: bytesToHex(before.toPSBT()) });
    await expectRefused(
      'Input 1 carries a signature of this wallet that is not valid, so nothing was signed.'
    );
  });
});

describe('a signPsbt with broadcast and an own input that is final already', () => {
  it('sends it as it came, next to the one the wallet signs', async () => {
    const inputs = [paymentInput, ordinalsInput];
    serveCoins(inputs);
    const before = psbtOf(inputs);
    before.signIdx(segwitKey.privateKey, 0);
    before.finalizeIdx(0);
    openRequest({ inputs, hex: bytesToHex(before.toPSBT()), broadcast: true });
    await confirm();
    await waitFor(() => expect(mocks.broadcast).toHaveBeenCalledTimes(1));
    const sent = btc.Transaction.fromRaw(hexToBytes(mocks.broadcast.mock.calls[0][0].tx));
    expect(sent.getInput(0).finalScriptWitness).toEqual(before.getInput(0).finalScriptWitness);
    expect(sent.getInput(1).finalScriptWitness).toHaveLength(1);
  });
});

describe('the amounts on the page after a signPsbt with broadcast', () => {
  const [payment, ordinals, others] = [
    segwitPayment().script,
    taprootPayment().script,
    btc.p2wpkh(foreignKey.publicKey).script,
  ];
  type Coin = [script: Uint8Array, sats: bigint];
  const secondAccount = btc.p2wpkh(secondAccountKeys.segwit.publicKey).script;
  const further = segwitAccount.deriveChild(0).deriveChild(1);
  if (!further.publicKey || !further.privateKey) throw new Error('The test key is not complete');
  const furtherAddress = btc.p2wpkh(further.publicKey).script;
  /** Whose key has signed for these coins before the wallet does. */
  const signedBefore = new Map([
    [others, foreignKey.privateKey],
    [secondAccount, secondAccountKeys.segwit.privateKey],
    [furtherAddress, further.privateKey],
  ]);
  interface Steps {
    ticks?: (() => Promise<void>)[];
    descriptor?: string;
  }

  /** Has the wallet send a transaction, whose other coins are signed, and reads its page. */
  async function pageAfter(spent: Coin[], paid: Coin[], { ticks = [], descriptor }: Steps = {}) {
    knowPrice(59_273);
    const inputs = spent.map(([script, value], index) =>
      own(script, {
        index,
        witnessUtxo: { script, amount: value },
        ...(script === policy.script && { witnessScript: policy.witnessScript }),
      })
    );
    if (ticks.length === 0) serveCoins(inputs);
    const tx = psbtOf(
      inputs,
      paid.map(([script, value]) => ({ script, amount: value }))
    );
    spent.forEach(([script], index) => {
      const key =
        descriptor && script === payment ? segwitKey.privateKey : signedBefore.get(script);
      if (!key) return;
      tx.signIdx(key, index);
      tx.finalizeIdx(index);
    });
    openRequest({ inputs, hex: bytesToHex(tx.toPSBT()), broadcast: true, descriptor });
    for (const tick of ticks) await tick();
    mocks.broadcast.mockImplementationOnce((args: { onSuccess(id: string): Promise<void> }) =>
      args.onSuccess(txid)
    );
    await confirm();
    const page = await screen.findByTestId('error');
    const { txId, txLink, ...amounts } = JSON.parse(
      (page.textContent ?? '').replaceAll('\u00a0', ' ')
    );
    expect(txId).toBe(txid);
    expect(txLink).toEqual({ blockchain: 'bitcoin', txId: txid });
    return amounts;
  }

  it('count the fee once when every coin is of this wallet', async () => {
    const spent: Coin[] = [
      [payment, 7_000n],
      [ordinals, 3_000n],
    ];
    const paid: Coin[] = [
      [others, 5_000n],
      [payment, 2_500n],
      [ordinals, 2_000n],
    ];
    expect(await pageAfter(spent, paid)).toEqual({
      txValue: '5 000 sats',
      txFiatValue: '$2.96',
      txFiatValueSymbol: 'USD',
      totalSpend: '5 500 sats ($3.26)',
      sendingValue: '5 000 sats ($2.96)',
      fee: '500 sats ($0.30)',
    });
  });

  it('are what leaves alone when others spend coins too', async () => {
    // Buys a coin of 600 sats for 5 000, of which 54 go to the fee.
    const spent: Coin[] = [
      [payment, 10_000n],
      [others, 600n],
    ];
    const paid: Coin[] = [
      [ordinals, 546n],
      [others, 5_000n],
      [payment, 4_500n],
    ];
    expect(await pageAfter(spent, paid)).toEqual({
      txValue: '4 954 sats',
      txFiatValue: '$2.94',
      txFiatValueSymbol: 'USD',
      totalSpend: '4 954 sats ($2.94)',
    });
  });

  it.each([
    ['more, as in a sale', 9_000n],
    ['as much', 546n],
  ])('are not there when %s comes back', async (_, back) => {
    const spent: Coin[] = [
      [ordinals, 546n],
      [others, 20_000n],
    ];
    const paid: Coin[] = [
      [others, 546n],
      [payment, back],
      [others, 20_000n - back - 500n],
    ];
    expect(await pageAfter(spent, paid)).toEqual({});
  });

  it('are not there when the value of a coin is not known', async () => {
    network[apis.mainnet] = { [txid]: 503 };
    const paid: Coin[] = [[others, 4_000n]];
    expect(await pageAfter([[ordinals, 5_000n]], paid, { ticks: [tickFee, tickAssets] })).toEqual(
      {}
    );
  });

  it('are the fee when everything comes back but the fee', async () => {
    expect(await pageAfter([[payment, 5_000n]], [[ordinals, 4_500n]])).toEqual({
      txValue: '500 sats',
      txFiatValue: '$0.30',
      txFiatValueSymbol: 'USD',
      totalSpend: '500 sats ($0.30)',
      sendingValue: '0 sats ($0.00)',
      fee: '500 sats ($0.30)',
    });
  });

  it.each([
    ['another account', secondAccount],
    ['another address of this account', furtherAddress],
  ])('are not there when a coin of %s is spent', async (_, elsewhere) => {
    const spent: Coin[] = [
      [payment, 10_000n],
      [elsewhere, 100_000n],
    ];
    const paid: Coin[] = [
      [payment, 5_000n],
      [elsewhere, 99_500n],
      [others, 5_000n],
    ];
    expect(await pageAfter(spent, paid)).toEqual({});
  });

  it('are not there when a coin is spent that a key of others can spend too', async () => {
    const spent: Coin[] = [
      [payment, 10_000n],
      [policy.script, 5_000n],
    ];
    const paid: Coin[] = [
      [payment, 9_000n],
      [others, 5_500n],
    ];
    expect(await pageAfter(spent, paid)).toEqual({});
  });

  describe('of a request with a policy', () => {
    const descriptor = `wsh(pk(${segwitAccount.publicExtendedKey}/0/0))`;
    const locked = btc.p2wsh(btc.p2pk(segwitKey.publicKey)).script;

    it('are who is paid, the fee and both together when only the policy spends', async () => {
      const spent: Coin[] = [
        [locked, 7_000n],
        [locked, 3_000n],
      ];
      const paid: Coin[] = [
        [others, 3_000n],
        [payment, 2_000n],
        [locked, 4_500n],
      ];
      expect(await pageAfter(spent, paid, { descriptor })).toEqual({
        txValue: '5 000 sats',
        txFiatValue: '$2.96',
        txFiatValueSymbol: 'USD',
        totalSpend: '5 500 sats ($3.26)',
        sendingValue: '5 000 sats ($2.96)',
        fee: '500 sats ($0.30)',
      });
    });

    it('are what leaves the policy alone when others spend coins too', async () => {
      const spent: Coin[] = [
        [locked, 10_000n],
        [others, 600n],
      ];
      const paid: Coin[] = [
        [others, 5_600n],
        [locked, 4_500n],
      ];
      expect(await pageAfter(spent, paid, { descriptor })).toEqual({
        txValue: '5 500 sats',
        txFiatValue: '$3.26',
        txFiatValueSymbol: 'USD',
        totalSpend: '5 500 sats ($3.26)',
      });
    });

    it('are not there when others spend coins too and nothing leaves the policy', async () => {
      const spent: Coin[] = [
        [locked, 5_000n],
        [others, 3_000n],
      ];
      const paid: Coin[] = [
        [locked, 5_000n],
        [others, 2_500n],
      ];
      expect(await pageAfter(spent, paid, { descriptor })).toEqual({});
    });

    it.each([
      ['this account', payment],
      ['another account', secondAccount],
    ])('are not there when a coin of %s is spent too', async (_, ours) => {
      const spent: Coin[] = [
        [locked, 10_000n],
        [ours, 100_000n],
      ];
      const paid: Coin[] = [
        [others, 105_000n],
        [locked, 4_500n],
      ];
      expect(await pageAfter(spent, paid, { descriptor })).toEqual({});
    });

    it.each([
      ['of the policy', txid],
      ['of others', foreignTxid],
    ])('have no page when the value of a coin %s is not known', async (_, notRead) => {
      const inputs = [own(locked), foreign(0)];
      serveCoins(inputs);
      network[apis.mainnet][notRead] = 503;
      openRequest({ inputs, descriptor, broadcast: true });
      await expectRefused(
        'The coins in this request could not be checked just now, so nothing was signed. Try again in a moment.'
      );
      expect(mocks.broadcast).not.toHaveBeenCalled();
    });
  });
});

const { ALL, ALL_ANYONECANPAY, DEFAULT, SINGLE, SINGLE_ANYONECANPAY } = btc.SigHash;
const everyType = [ALL, ALL_ANYONECANPAY, DEFAULT, SINGLE, SINGLE_ANYONECANPAY];
const ownScript = segwitPayment().script;
const foreignScript = btc.p2wpkh(foreignKey.publicKey).script;

interface Output {
  script: Uint8Array;
  amount: bigint;
}
interface Signing {
  inputs: Input[];
  outputs: Output[];
  signAtIndex?: number[];
}
/** Has the wallet sign a request, so that its coins are noted for the next one. */
async function signBefore(request: Request) {
  serveCoins(request.inputs);
  const page = openRequest(request);
  await confirm();
  await signedPsbt();
  page.unmount();
  mocks.sendMessage.mockClear();
  vi.stubGlobal('chrome', chromeOf(13));
  await keepSiteRequest();
}
/** Opens a signPsbt whose inputs carry the sighash types they name, all of them allowed. */
function openTyped({ inputs, outputs, signAtIndex }: Signing) {
  const hex = bytesToHex(psbtOf(inputs, outputs).toPSBT());
  return openRequest({ inputs, hex, signAtIndex, allowed: everyType });
}
function textOf(testId: string) {
  return screen
    .queryAllByTestId(testId)
    .map(node => (node.textContent ?? '').replaceAll('\u00a0', ' '));
}
/** Amounts and addresses under a heading, the way a person reads them. */
function rowsOf(testId: SendCryptoAssetSelectors, scripts: Uint8Array[]) {
  const [text = ''] = textOf(testId);
  return scripts.flatMap(script => {
    const row = text
      .split('Bitcoin')
      .find(part => part.includes(truncateMiddle(addressOf(script, 'mainnet'))));
    return row ? [/^[\d ]+ sats/u.exec(row)?.[0]] : [];
  });
}
/** The sighash type of every signature an input carries, read from the signature itself. */
function signedTypes(tx: btc.Transaction, position: number) {
  const { partialSig = [], tapKeySig, tapScriptSig = [] } = tx.getInput(position);
  const taproot = [...(tapKeySig ? [tapKeySig] : []), ...tapScriptSig.map(([, sig]) => sig)];
  return [...partialSig.map(([, sig]) => sig.at(-1)), ...taproot.map(sig => sig[64] ?? DEFAULT)];
}

function formsOfOurKeys(): [string, 'our key' | 'own rules', Input][] {
  const s0 = segwitKey.publicKey;
  const t0 = taprootKey.publicKey;
  const nested = btc.p2sh(btc.p2wpkh(s0));
  const nestedOrdinals = btc.p2sh(btc.p2wpkh(t0));
  const paymentAsTaproot = btc.p2tr(s0.slice(1));
  const nestedPolicy = btc.p2sh(btc.p2wsh(btc.p2ms(1, [foreignKey.publicKey, s0])));
  const internal = btc.p2tr(
    t0.slice(1),
    btc.p2tr_pk(foreignKey.publicKey.slice(1)),
    undefined,
    true
  );
  const { tapInternalKey } = paymentAsTaproot;
  return [
    ['P2WPKH', 'our key', paymentInput],
    ['P2TR', 'our key', own(taprootPayment().script)],
    ['P2PKH', 'our key', withParent(own(btc.p2pkh(s0).script))],
    ['P2SH-P2WPKH', 'our key', own(nested.script, { redeemScript: nested.redeemScript })],
    ['P2TR of the payment key', 'our key', own(paymentAsTaproot.script, { tapInternalKey })],
    ['P2WPKH of the ordinals key', 'our key', own(btc.p2wpkh(t0).script)],
    [
      'P2SH-P2WPKH of the ordinals key',
      'our key',
      own(nestedOrdinals.script, { redeemScript: nestedOrdinals.redeemScript }),
    ],
    ['P2WSH multisig', 'own rules', policyInput],
    [
      'P2SH-P2WSH multisig',
      'own rules',
      own(nestedPolicy.script, {
        redeemScript: nestedPolicy.redeemScript,
        witnessScript: nestedPolicy.witnessScript,
      }),
    ],
    ['taproot leaf', 'own rules', leafInput],
    [
      'internal key over another leaf',
      'own rules',
      own(internal.script, {
        tapInternalKey: internal.tapInternalKey,
        tapMerkleRoot: internal.tapMerkleRoot,
      }),
    ],
  ];
}
const feeCanChange = [
  'Others can still change this transaction, so the final fee can be different.',
];
const onlyPaymentIsFixed = `Others can still change this transaction after you sign it. Only this output is protected: 2 000 sats to ${addressOf(ownScript, 'mainnet')}.`;
const back = { script: ownScript, amount: 2_000n };
const away = { script: foreignScript, amount: 1_000n };

describe.each(formsOfOurKeys())('a signature for a coin of the form %s', (_, spentBy, input) => {
  const script = input.witnessUtxo?.script ?? new Uint8Array();

  it('is for the amount the dialog shows, at its address', async () => {
    serveCoins([input]);
    openTyped({ inputs: [input], outputs: [away] });
    if (spentBy === 'own rules') {
      expect(textOf(SendCryptoAssetSelectors.PsbtOwnRules)).toEqual([
        `You also sign for 5 000 sats held at ${addressOf(script, 'mainnet')}. This coin has its own spending rules.`,
      ]);
      expect(textOf(SendCryptoAssetSelectors.PsbtTransfer)).toEqual([]);
    } else {
      expect(rowsOf(SendCryptoAssetSelectors.PsbtTransfer, [script])).toEqual(['5 000 sats']);
      expect(textOf(SendCryptoAssetSelectors.PsbtOwnRules)).toEqual([]);
    }
    expect(textOf(SendCryptoAssetSelectors.PsbtReceive)).toEqual([]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it.each([
    ['ALL', ALL, null],
    ['DEFAULT', DEFAULT, null],
    [
      'ALL with ANYONECANPAY',
      ALL_ANYONECANPAY,
      'Others can still add coins to this transaction after you sign it. The outputs stay as shown.',
    ],
    ['SINGLE', SINGLE, onlyPaymentIsFixed],
    ['SINGLE with ANYONECANPAY', SINGLE_ANYONECANPAY, onlyPaymentIsFixed],
  ] as [string, btc.SigHash, string | null][])(
    'of the type %s leaves open what the dialog says',
    async (_name, sighashType, text) => {
      const inputs = [{ ...input, sighashType }];
      serveCoins(inputs);
      openTyped({ inputs, outputs: [back, away] });
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)).toEqual(text ? [text] : []);
      expect(screen.getByText('Transaction fee')).toBeTruthy();
      expect(textOf(SendCryptoAssetSelectors.PsbtFeeCanChange)).toEqual(text ? feeCanChange : []);
      expect(screen.queryAllByText(/^(Certain|Uncertain)$/u)).toHaveLength(0);
      await confirm();
      const isTaproot = script[0] === 0x51;
      expect(signedTypes(await signedPsbt(), 0)).toEqual([
        sighashType === DEFAULT && !isTaproot ? ALL : sighashType,
      ]);
    }
  );
});

describe('the amounts of a request', () => {
  it('count an output to another form of our keys as sent', () => {
    const other = btc.p2wpkh(taprootKey.publicKey).script;
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [{ script: other, amount: 4_000n }] });
    expect(rowsOf(SendCryptoAssetSelectors.PsbtTransfer, [ownScript])).toEqual(['5 000 sats']);
    expect(textOf(SendCryptoAssetSelectors.PsbtReceive)).toEqual([]);
  });

  it('count only what the signature fixes as coming back', () => {
    const inputs = [{ ...paymentInput, sighashType: SINGLE_ANYONECANPAY }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [away, back] });
    expect(rowsOf(SendCryptoAssetSelectors.PsbtTransfer, [ownScript])).toEqual(['5 000 sats']);
  });

  it('are shown for each input when each can be used without the other', () => {
    const inputs = [
      { ...paymentInput, sighashType: SINGLE_ANYONECANPAY },
      { ...ordinalsInput, sighashType: SINGLE_ANYONECANPAY },
    ];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [{ script: ownScript, amount: 9_000n }, away] });
    const cards = textOf(SendCryptoAssetSelectors.PsbtAmounts);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toContain("Input 1You'll receive");
    expect(cards[0]).toContain('4 000 sats');
    expect(cards[0]).not.toContain("You'll transfer");
    expect(cards[1]).toContain("Input 2You'll transfer");
    expect(cards[1]).toContain('5 000 sats');
    expect(cards[1]).not.toContain("You'll receive");
  });
});

describe('what stays open after signing', () => {
  it('is said for each kind of signature', async () => {
    const inputs = [paymentInput, { ...ordinalsInput, sighashType: SINGLE_ANYONECANPAY }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, away] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)).toEqual([
      'Others can still change this transaction after you sign it. A coin whose card names a protected output can be spent as soon as that one output is paid. What you sign now for your other coins only counts if every output stays as shown.',
    ]);
  });

  it.each([
    ['one of two', [ALL, SINGLE]],
    ['each of two', [SINGLE, SINGLE]],
    ['one that others can add coins to', [ALL, ALL_ANYONECANPAY]],
  ])('can be the fee: %s', async (_, [first, second]) => {
    const inputs = [
      { ...paymentInput, sighashType: first },
      { ...ordinalsInput, sighashType: second },
    ];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, away] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtFeeCanChange)).toEqual(feeCanChange);
  });

  it('is nothing next to a signature of someone else that fixes less', async () => {
    const inputs = [paymentInput, { ...foreign(0), sighashType: SINGLE_ANYONECANPAY }];
    serveCoins(inputs);
    const tx = psbtOf(inputs, [back, away]);
    tx.signIdx(foreignKey.privateKey, 1, [SINGLE_ANYONECANPAY]);
    openRequest({ inputs, hex: bytesToHex(tx.toPSBT()), signAtIndex: [0] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)).toEqual([]);
    expect(textOf(SendCryptoAssetSelectors.PsbtFeeCanChange)).toEqual([]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 1]);
  });

  it('is not decided by an own input that is not signed', async () => {
    const inputs = [paymentInput, { ...ordinalsInput, sighashType: SINGLE_ANYONECANPAY }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, away], signAtIndex: [0] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)).toEqual([]);
    expect(screen.queryAllByText(/^Uncertain$/u)).toHaveLength(0);
  });
});

const toScroll = 'Scroll down to see the whole request.';
const toTick = 'Tick the box above before you confirm.';
const toTickAll = 'Tick every box above before you confirm.';
const checkingCoins = 'Checking your coins.';
/** What a screen reader reads after the name of the button. */
function descriptionOfConfirm() {
  const id = confirmButton().getAttribute('aria-describedby');
  return id === null ? null : document.getElementById(id)?.textContent;
}
/** The price of one BTC in dollars. */
function knowPrice(usd: number) {
  const pair = createMarketPair('BTC', 'USD');
  mocks.price.current = createMarketData(pair, createMoney(usd * 100, 'USD'));
}

describe('Confirm of a request that leaves something open', () => {
  it('asks to scroll first, and for the tick once the end was seen', async () => {
    openWindow({ isInView: false });
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    const inputs = [{ ...paymentInput, sighashType: SINGLE_ANYONECANPAY }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back] });
    const box = await screen.findByTestId('cat21-asset-consent-checkbox');
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toScroll));
    act(scrollToEnd);
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([toTick]);
    expect(descriptionOfConfirm()).toBe(toTick);
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(box);
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([]);
  });

  it('asks for every tick when there are several boxes, until the last one', async () => {
    openWindow({ isInView: false });
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    const inputs = [
      { ...paymentInput, sighashType: SINGLE_ANYONECANPAY },
      { ...ordinalsInput, sighashType: SINGLE_ANYONECANPAY },
    ];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, away] });
    const [first, second] = await screen.findAllByTestId('cat21-asset-consent-checkbox');
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toScroll));
    act(scrollToEnd);
    expect(descriptionOfConfirm()).toBe(toTickAll);
    fireEvent.click(first);
    expect(descriptionOfConfirm()).toBe(toTickAll);
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(second);
    expect(descriptionOfConfirm()).toBeNull();
    expect(confirmButton()).toHaveProperty('disabled', false);
  });

  it('waits after the tick too, until all was seen', async () => {
    openWindow({ isInView: false });
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    const inputs = [{ ...paymentInput, sighashType: SINGLE_ANYONECANPAY }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back] });
    fireEvent.click(await screen.findByTestId('cat21-asset-consent-checkbox'));
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toScroll));
    expect(confirmButton()).toHaveProperty('disabled', true);
    act(scrollToEnd);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('is free at once when everything is in the window', async () => {
    const inputs = [{ ...paymentInput, sighashType: SINGLE_ANYONECANPAY }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([]);
  });

  it('has a part to scroll that takes the focus of the keyboard', () => {
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [back] });
    const region = screen.getByRole('region', { name: 'Transaction' });
    region.focus();
    expect(document.activeElement).toBe(region);
    expect(region.contains(screen.getByTestId(SendCryptoAssetSelectors.PsbtAmounts))).toBe(true);
    expect(region.contains(confirmButton())).toBe(false);
  });

  it('waits until the end of the request was in the window', async () => {
    openWindow({ isInView: false });
    const inputs = [
      { ...paymentInput, sighashType: SINGLE_ANYONECANPAY },
      { ...ordinalsInput, sighashType: SINGLE_ANYONECANPAY },
    ];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, away] });
    await waitFor(() => expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([toScroll]));
    expect(confirmButton()).toHaveProperty('disabled', true);
    expect(descriptionOfConfirm()).toBe(toScroll);
    act(scrollToEnd);
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([]);
    expect(descriptionOfConfirm()).toBeNull();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 1]);
  });

  it('waits also when the signatures fix everything', async () => {
    openWindow({ isInView: false });
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [back, away] });
    await waitFor(() => expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([toScroll]));
    expect(confirmButton()).toHaveProperty('disabled', true);
    act(scrollToEnd);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('counts nothing as seen while something is still read', async () => {
    const scan = Promise.withResolvers<UtxoClassification>();
    mocks.scan.mockReturnValue(scan.promise);
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [back, away] });
    await waitFor(() => expect(mocks.scan).toHaveBeenCalled());
    await waitFor(() =>
      expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([checkingCoins])
    );
    expect(descriptionOfConfirm()).toBe(checkingCoins);
    expect(confirmButton()).toHaveProperty('disabled', true);
    openWindow({ isInView: false });
    await act(() => {
      scan.resolve(cleanScan);
      return scan.promise;
    });
    await waitFor(() => expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([toScroll]));
    expect(confirmButton()).toHaveProperty('disabled', true);
  });

  it('waits again, and without a tick, after the coins were read again', async () => {
    const inputs = [
      { ...paymentInput, sighashType: SINGLE_ANYONECANPAY },
      { ...foreign(0), sighashType: ALL },
    ];
    // The payment coin was signed for before, and the network does not say what became of it.
    await signBefore({ inputs: [paymentInput] });
    spend.mockRejectedValue(new Error('HTTP 503'));
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back] });
    await expectRefused(
      'The wallet could not check which coins are already spent, so nothing was signed.'
    );
    await waitFor(() => expect(screen.queryByText('Checking…')).toBeNull());
    fireEvent.click(screen.getByTestId('cat21-asset-consent-checkbox'));
    // The refused dialog was seen to its end; what the next read shows was not.
    await waitFor(() => expect(isWatched()).toBe(true));
    openWindow({ isInView: false });
    const held = Promise.withResolvers<undefined>();
    spend.mockImplementation(() => held.promise.then(() => 'unspent'));
    const reads = vi.fn((url: string) => held.promise.then(() => api.fetch(url)));
    vi.stubGlobal('fetch', reads);
    const button = screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain);
    expect(button.textContent).toBe('Try again');
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(button).toHaveProperty('disabled', true));
    held.resolve(undefined);
    await waitFor(() => expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([toScroll]));
    // Each coin once, for two clicks; the site has no answer yet.
    expect(reads).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    act(scrollToEnd);
    const tick = screen.getByTestId<HTMLInputElement>('cat21-asset-consent-checkbox');
    expect(tick.checked).toBe(false);
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(tick);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('has no box beside a coin nobody confirms, and waits for one after another read', async () => {
    const inputs = [
      { ...paymentInput, sighashType: SINGLE_ANYONECANPAY },
      { ...foreign(0), sighashType: ALL },
    ];
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    serveCoins(inputs.slice(0, 1));
    openTyped({ inputs, outputs: [back] });
    await expectRefused(notProven);
    await waitFor(() => expect(screen.queryByText('Checking…')).toBeNull());
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    expectNoAmount();
    serveCoins(inputs);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain));
    await waitFor(() => expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([toTick]));
    expect(confirmButton()).toHaveProperty('disabled', true);
    await tickAssets();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('waits while a coin is checked again, and until what it carries was seen', async () => {
    mocks.scan.mockRejectedValue(new Error('ord answered HTTP 503'));
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [back, away] });
    await tickAssets();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const scan = Promise.withResolvers<UtxoClassification>();
    mocks.scan.mockReturnValue(scan.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', true));
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([checkingCoins]);
    openWindow({ isInView: false });
    await act(() => {
      scan.resolve(hasAssets(assetDetails.inscription));
      return scan.promise;
    });
    await waitFor(() => expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([toScroll]));
    expect(confirmButton()).toHaveProperty('disabled', true);
    act(scrollToEnd);
    expect(descriptionOfConfirm()).toBe(toTick);
    await tickAssets();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('waits for every check of a coin again, and is free after one that says nothing new', async () => {
    openWindow({ isInView: false });
    mocks.scan.mockRejectedValue(new Error('ord answered HTTP 503'));
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [back, away] });
    await waitFor(() => expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([toScroll]));
    act(scrollToEnd);
    await tickAssets();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    for (const _ of ['first', 'second']) {
      const scan = Promise.withResolvers<UtxoClassification>();
      mocks.scan.mockReturnValue(scan.promise);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() =>
        expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([checkingCoins])
      );
      expect(confirmButton()).toHaveProperty('disabled', true);
      scan.reject(new Error('ord answered HTTP 503'));
      await waitFor(() => expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([toTick]));
      await tickAssets();
      expect(confirmButton()).toHaveProperty('disabled', false);
      expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([]);
    }
  });

  it('stays free when a folded part is opened after the end was seen', async () => {
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [back, away] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    openWindow({ isInView: false });
    const folded = screen.getAllByText('See details');
    expect(folded).toHaveLength(2);
    folded.forEach(part => fireEvent.click(part));
    expect(screen.getAllByText('See less')).toHaveLength(2);
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('names no other reason beside a refusal, and can be cancelled', async () => {
    openWindow({ isInView: false });
    openTyped({ inputs: [paymentInput], outputs: [back] });
    await expectRefused(notProven);
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([]);
    expect(descriptionOfConfirm()).toBeNull();
    expect(screen.getByTestId('sign-psbt-deny-button')).toHaveProperty('disabled', false);
  });

  it('leaves Cancel free while it waits', async () => {
    openWindow({ isInView: false });
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [back, away] });
    const cancel = screen.getByTestId('sign-psbt-deny-button');
    await waitFor(() => expect(cancel).toHaveProperty('disabled', false));
    await waitFor(() => expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([toScroll]));
    expect(cancel).toHaveProperty('disabled', false);
    fireEvent.click(cancel);
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(1));
  });

  it('says what it waits for while the addresses are worked out', async () => {
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [back, away] });
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual(['Checking your addresses.']);
    expect(descriptionOfConfirm()).toBe('Checking your addresses.');
    await waitFor(() => expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([]));
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });
});

describe('Confirm after the end of the request was seen', () => {
  interface Shown {
    psbtHex: string;
    indexesToSign?: number[];
  }
  /** The dialog alone; it can get other props, and its coins can be read again. */
  function showDialog(props: Shown) {
    const queries: QueryClient[] = [];
    function Dialog(shown: Shown) {
      queries[0] = useQueryClient();
      return (
        <RadixTooltip.Provider>
          <PsbtSigner
            allowedSighash={undefined}
            name="Site"
            origin="https://site.example"
            onCancel={() => undefined}
            onSignPsbt={() => Promise.resolve()}
            {...shown}
          />
        </RadixTooltip.Provider>
      );
    }
    const { rerender } = render(<Dialog {...props} />, { wrapper: walletWrapper() });
    return {
      show: (other: Partial<Shown>) => rerender(<Dialog {...props} {...other} />),
      readAgain: () => act(() => void queries[0].refetchQueries()),
    };
  }
  async function showSeen(props: Shown) {
    const dialog = showDialog(props);
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    openWindow({ isInView: false });
    return dialog;
  }
  async function expectToWait() {
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toScroll));
    expect(confirmButton()).toHaveProperty('disabled', true);
    act(scrollToEnd);
    expect(confirmButton()).toHaveProperty('disabled', false);
  }

  it('waits for another PSBT, also when it reads the same', async () => {
    serveCoins([paymentInput]);
    const tx = psbtOf([paymentInput]);
    const { show } = await showSeen({ psbtHex: bytesToHex(tx.toPSBT()) });
    const before = document.body.textContent;
    tx.updateInput(0, { sequence: 0 }, true);
    show({ psbtHex: bytesToHex(tx.toPSBT()) });
    await expectToWait();
    expect(document.body.textContent).toBe(before);
  });

  it('waits for a new tick for an asset with another PSBT, and with the first one again', async () => {
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    serveCoins([paymentInput]);
    const tx = psbtOf([paymentInput]);
    const { show } = showDialog({ psbtHex: bytesToHex(tx.toPSBT()) });
    await tickAssets();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    tx.updateInput(0, { sequence: 0 }, true);
    for (const other of [{ psbtHex: bytesToHex(tx.toPSBT()) }, {}]) {
      show(other);
      await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
      expect(confirmButton()).toHaveProperty('disabled', true);
    }
  });

  it('keeps the tick when only the price changes, and says the new value', async () => {
    const inputs = [ordinalsInput];
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    serveCoins(inputs);
    const psbtHex = bytesToHex(
      psbtOf(inputs, [{ script: foreignScript, amount: 5_000n }]).toPSBT()
    );
    function box() {
      return screen.getByRole<HTMLInputElement>('checkbox', { name: /^I give away /u });
    }
    function statement() {
      return screen
        .getByTestId('cat21-asset-consent-statement')
        .textContent?.replaceAll('\u00a0', ' ');
    }
    knowPrice(59_273);
    const { show } = showDialog({ psbtHex });
    await tickAssets();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(statement()).toContain('5 000 sats ($2.96)');

    knowPrice(80_000);
    show({});
    expect(statement()).toContain('5 000 sats ($4.00)');
    expect(box().checked).toBe(true);
    expect(confirmButton()).toHaveProperty('disabled', false);
  });

  // The PSBT changes with the address, and either one empties the tick; that the places alone do
  // is pinned in what-can-change.spec.ts.
  it('waits for a new tick when one of four addresses is another one and the sentence stays', async () => {
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.cat));
    serveCoins([ordinalsInput]);
    const scripts = [1, 2, 3, 4, 5].map(tag =>
      btc.OutScript.encode({ type: 'wpkh', hash: new Uint8Array(20).fill(tag) })
    );
    function requestTo(paid: Uint8Array[]) {
      const outputs = paid.map(script => ({ script, amount: 1_200n }));
      return { psbtHex: bytesToHex(psbtOf([ordinalsInput], outputs).toPSBT()) };
    }
    function box() {
      return within(screen.getByTestId(SendCryptoAssetSelectors.PsbtCanChange));
    }
    function consent() {
      return box().getByRole<HTMLInputElement>('checkbox', {
        name: /^I know that Cat\s#7 may go to .+, or go to 4 addresses that are not of this wallet\.$/u,
      });
    }
    /** The lines above the tick name each address, shortened until it is tapped. */
    function expectLinesToName(paid: Uint8Array[]) {
      const addresses = paid.map(script => addressOf(script, 'mainnet'));
      const shown = box().getAllByRole('button');
      expect(shown.map(({ textContent }) => textContent)).toEqual(
        addresses.map(address => shortenIdentifier(address))
      );
      shown.forEach(address => fireEvent.click(address));
      expect(shown.map(({ textContent }) => textContent)).toEqual(addresses);
    }
    const before = scripts.slice(0, 4);
    const after = [...scripts.slice(0, 3), scripts[4]];

    const { show } = showDialog(requestTo(before));
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expectLinesToName(before);
    const sentence = consent().labels?.[0].textContent;
    fireEvent.click(consent());
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(consent().checked).toBe(true);

    show(requestTo(after));
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(consent().labels?.[0].textContent).toBe(sentence);
    expect(consent().checked).toBe(false);
    expect(confirmButton()).toHaveProperty('disabled', true);
    expectLinesToName(after);
  });

  it('waits when another input is signed', async () => {
    const inputs = [paymentInput, ordinalsInput];
    serveCoins(inputs);
    const psbtHex = bytesToHex(psbtOf(inputs).toPSBT());
    const { show } = await showSeen({ psbtHex, indexesToSign: [0] });
    show({ indexesToSign: [0, 1] });
    await expectToWait();
  });

  it('waits when the fee cannot be checked any more', async () => {
    const inputs = [ordinalsInput, secondCoin];
    serveCoins(inputs);
    const { readAgain } = await showSeen({
      psbtHex: bytesToHex(psbtOf(inputs).toPSBT()),
      indexesToSign: [0],
    });
    serveCoins([ordinalsInput]);
    readAgain();
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown);
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toScroll));
    expect(confirmButton()).toHaveProperty('disabled', true);
    act(scrollToEnd);
    expect(descriptionOfConfirm()).toBe(toTick);
    await tickFee();
    expect(confirmButton()).toHaveProperty('disabled', false);
  });

  describe('with a tick for a fee that could not be checked', () => {
    const inputs = [ordinalsInput, secondCoin];
    const psbtHex = bytesToHex(psbtOf(inputs).toPSBT());
    function sentenceOfFee() {
      return textOf(SendCryptoAssetSelectors.PsbtFeeUnknown);
    }
    /** The dialog with its box ticked, free to confirm. */
    async function showTicked(props: Shown) {
      serveCoins([ordinalsInput]);
      const dialog = showDialog({ indexesToSign: [0], ...props });
      await tickFee();
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      return dialog;
    }
    async function expectNoTick() {
      await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
      expect(feeBox()?.checked).toBe(false);
      expect(confirmButton()).toHaveProperty('disabled', true);
    }

    it('keeps it while the coins are read again with the same answer', async () => {
      const { readAgain } = await showTicked({ psbtHex });
      const before = api.calls.length;
      readAgain();
      await waitFor(() => expect(api.calls.length).toBe(before + 2));
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      expect(feeBox()?.checked).toBe(true);
    });

    it('waits when the reason is another one, and when the first one is back', async () => {
      const { readAgain } = await showTicked({ psbtHex });
      network[apis.mainnet][foreignTxid] = 503;
      readAgain();
      await waitFor(() => expect(sentenceOfFee()).toEqual([feeNotChecked]));
      await expectNoTick();
      serveCoins([ordinalsInput]);
      readAgain();
      await waitFor(() => expect(sentenceOfFee()).toEqual([feeUnknown]));
      await expectNoTick();
    });

    it('waits when the fee was known in between', async () => {
      const { readAgain } = await showTicked({ psbtHex });
      serveCoins(inputs);
      readAgain();
      await waitFor(() => expect(sentenceOfFee()).toEqual([]));
      serveCoins([ordinalsInput]);
      readAgain();
      await waitFor(() => expect(sentenceOfFee()).toEqual([feeUnknown]));
      await expectNoTick();
    });

    it('waits when it is another coin', async () => {
      const both = [...inputs, { ...secondCoin, txid: 'ef'.repeat(32) }];
      serveCoins(both.slice(0, 2));
      const { readAgain } = showDialog({
        psbtHex: bytesToHex(psbtOf(both).toPSBT()),
        indexesToSign: [0],
      });
      await tickFee();
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      serveCoins([both[0], both[2]]);
      readAgain();
      await expectNoTick();
    });

    it('waits for another PSBT, also when it reads the same', async () => {
      const { show } = await showTicked({ psbtHex });
      const other = psbtOf(inputs);
      other.updateInput(0, { sequence: 0 }, true);
      show({ psbtHex: bytesToHex(other.toPSBT()) });
      await expectNoTick();
      show({});
      await expectNoTick();
    });
  });

  it('waits while the coins are read again, and is free when they are the same', async () => {
    serveCoins([paymentInput]);
    const { readAgain } = await showSeen({ psbtHex: bytesToHex(psbtOf([paymentInput]).toPSBT()) });
    const held = Promise.withResolvers<void>();
    vi.stubGlobal('fetch', (url: string) => held.promise.then(() => api.fetch(url)));
    readAgain();
    await waitFor(() => expect(descriptionOfConfirm()).toBe(checkingCoins));
    expect(confirmButton()).toHaveProperty('disabled', true);
    held.resolve();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  });
});

describe('the second before Confirm takes a press', () => {
  beforeEach(() => {
    hold.isReal = true;
  });
  afterEach(() => {
    hold.isReal = false;
  });
  async function untilConfirmIsOn() {
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  }
  function reopen() {
    act(() => void window.dispatchEvent(new Event('focus')));
  }

  it('comes with the request, and again when the window comes to the front', async () => {
    serveCoins([paymentInput]);
    openRequest({ inputs: [paymentInput] });
    await untilConfirmIsOn();
    reopen();
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(confirmButton());
    await untilConfirmIsOn();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(confirmButton(), { detail: 2 });
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(confirmButton(), { detail: 1 });
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('comes again with every tick', async () => {
    const inputs = [ordinalsInput, secondCoin];
    serveCoins([ordinalsInput]);
    openRequest({ inputs, signAtIndex: [0] });
    await tickFee();
    expect(feeBox()?.checked).toBe(true);
    // Nothing but the second is missing: the end is in view and the box is ticked.
    await waitFor(() => expect(descriptionOfConfirm()).toBeNull());
    expect(confirmButton()).toHaveProperty('disabled', true);
    await untilConfirmIsOn();
  });

  describe('and the account', () => {
    const { publicKey: secondKey } = secondAccountKeys.segwit;
    function coinWith(script: Uint8Array, extra: Input = {}): Input {
      return { ...foreign(0), witnessUtxo: { script, amount }, ...extra };
    }
    function SwitchAccount() {
      const dispatch = useDispatch();
      return <button onClick={() => dispatch(switchToSecondAccount)}>Second account</button>;
    }
    function switchAccount() {
      fireEvent.click(screen.getByRole('button', { name: 'Second account' }));
    }
    function openWithSwitch(inputs: Input[]) {
      serveCoins(inputs);
      openRequest({ inputs }, <SwitchAccount />);
    }
    /** Confirm is off right after the switch, takes no click then, and signs after its second. */
    async function signsAfterAnotherSecond() {
      expect(confirmButton()).toHaveProperty('disabled', true);
      fireEvent.click(confirmButton());
      await untilConfirmIsOn();
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      fireEvent.click(confirmButton(), { detail: 1 });
      return signedPsbt();
    }

    it('comes again with another account, which signs its own coin', async () => {
      openWithSwitch([paymentInput, coinWith(btc.p2wpkh(secondKey).script)]);
      await untilConfirmIsOn();
      switchAccount();
      expect(signatures(await signsAfterAnotherSecond())).toEqual([0, 1]);
    });

    it('comes again with another account, also when the request reads the same', async () => {
      const shared = btc.p2wsh(btc.p2ms(1, [segwitKey.publicKey, secondKey]));
      openWithSwitch([coinWith(shared.script, { witnessScript: shared.witnessScript })]);
      await untilConfirmIsOn();
      const before = screen.getByTestId(PsbtSelectors.PsbtSignerCard).textContent;
      switchAccount();
      const signed = await signsAfterAnotherSecond();
      expect(screen.getByTestId(PsbtSelectors.PsbtSignerCard).textContent).toBe(before);
      expect(signed.getInput(0).partialSig?.map(([key]) => key)).toEqual([secondKey]);
    });

    it('stays off with another account when neither has a coin in the request', async () => {
      openWithSwitch([foreign(0)]);
      const refusal = await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
      const reason = refusal.textContent;
      expect(reason).toContain('This request has no coin this wallet can sign');
      switchAccount();
      expect(screen.getByTestId(SendCryptoAssetSelectors.PsbtRefusal).textContent).toBe(reason);
      expect(confirmButton()).toHaveProperty('disabled', true);
      fireEvent.click(confirmButton());
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });
  });
});

describe('several inputs', () => {
  it.each([
    ['ALL', ALL],
    ['ALL with ANYONECANPAY', ALL_ANYONECANPAY],
  ])('say the same as one when others can add coins, next to %s', async (_, sighashType) => {
    const inputs = [
      { ...paymentInput, sighashType: ALL_ANYONECANPAY },
      { ...ordinalsInput, sighashType },
    ];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, away] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)).toEqual([
      'Others can still add coins to this transaction after you sign it. The outputs stay as shown.',
    ]);
  });

  it('are all named on a card that counts them', () => {
    const inputs = [
      { ...paymentInput, sighashType: SINGLE },
      ordinalsInput,
      { ...paymentInput, txid: 'ef'.repeat(32) },
    ];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, away] });
    expect(textOf(SendCryptoAssetSelectors.PsbtAmounts)[1]).toContain(
      'Input 1, spent together with inputs 2 and 3'
    );
  });

  it('name on each card the one output its signature protects', async () => {
    const inputs = [paymentInput, ordinalsInput].map(input => ({ ...input, sighashType: SINGLE }));
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, away] });
    expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)).toEqual([
      'Others can still change this transaction after you sign it. Each signature protects only the output on its own card.',
    ]);
    expect(textOf(SendCryptoAssetSelectors.PsbtProtected)).toEqual([
      `Protected output: 2 000 sats to ${addressOf(ownScript, 'mainnet')}`,
      `Protected output: 1 000 sats to ${addressOf(foreignScript, 'mainnet')}`,
    ]);
    const cards = textOf(SendCryptoAssetSelectors.PsbtAmounts);
    expect(cards[0]).toContain('Input 1, spent together with input 2');
    expect(cards[1]).toContain('Input 2, spent together with input 1');
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 1]);
  });
});

describe('a very high fee', () => {
  const rates = { high: { rate: 2 }, standard: { rate: 1.5 }, low: { rate: 1 } };
  const checkingRate = 'Checking the present fee rate.';
  function holding(input: Input, value: bigint): Input {
    if (!input.witnessUtxo) throw new Error('The test input has no coin');
    return { ...input, witnessUtxo: { ...input.witnessUtxo, amount: value } };
  }
  const rich = holding(ordinalsInput, 65_000n);
  const outputs = [{ script: ownScript, amount: 5_000n }];
  function payBox() {
    return screen.findByRole<HTMLInputElement>('checkbox', { name: 'I want to pay this fee.' });
  }
  function warnings() {
    return textOf(SendCryptoAssetSelectors.PsbtHighFee);
  }
  const withTimes =
    /^The fee is very high: 60 000 sats, about \d+ times what a fast confirmation costs right now\.$/u;
  const sizeNotChecked =
    'The fee may be very high: 60 000 sats. The size of this transaction could not be checked.';
  const outputsOpen =
    'Up to 60 000 sats of your coins could go to the fee: this signature does not fix all outputs.';
  beforeEach(() => void mocks.feeRates.mockResolvedValue(rates));

  it('has a warning and a box, and is signed with its tick', async () => {
    serveCoins([rich]);
    openTyped({ inputs: [rich], outputs });
    const box = await payBox();
    expect(warnings()).toEqual([expect.stringMatching(withTimes)]);
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(confirmButton());
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(box);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it.each(['fee', 'asset'])('has a box beside the one for an asset: %s first', async first => {
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    serveCoins([rich]);
    openTyped({ inputs: [rich], outputs: [{ script: foreignScript, amount: 5_000n }] });
    const feeFirst = [
      await payBox(),
      await screen.findByRole('checkbox', { name: /^I (?:give|know|understand)/u }),
    ];
    const [one, other] = first === 'fee' ? feeFirst : feeFirst.reverse();
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTickAll));
    fireEvent.click(one);
    expect(one).toHaveProperty('checked', true);
    expect(other).toHaveProperty('checked', false);
    expect(descriptionOfConfirm()).toBe(toTickAll);
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(other);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  // A coin the network contradicts has no value from it (`inputsOnNetwork` is null), so no fee is
  // worked out for it, refused or not. For one it does not know, the refusal alone prevents that.
  it.each<[string, Input[], Input, string]>([
    ['contradicts', [ordinalsInput], differing(ordinalsInput, { amount: 65_000n }), differently],
    ['does not know', [], rich, notProven],
  ])('is not said when the network %s its coin', async (_, known, input, sentence) => {
    serveCoins(known);
    openTyped({ inputs: [{ ...input, sighashType: SINGLE_ANYONECANPAY }], outputs });
    await expectRefused(sentence);
    expect(warnings()).toEqual([]);
    expectNoAmount();
    expect(mocks.feeRates).not.toHaveBeenCalled();
  });

  it('is measured once the present rate is read', async () => {
    const read = Promise.withResolvers<typeof rates>();
    mocks.feeRates.mockReturnValue(read.promise);
    serveCoins([rich]);
    openTyped({ inputs: [rich], outputs });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(checkingRate));
    expect(confirmButton()).toHaveProperty('disabled', true);
    expect(warnings()).toEqual([]);
    read.resolve(rates);
    await payBox();
    expect(warnings()).toEqual([expect.stringMatching(withTimes)]);
  });

  it.each<[string, bigint, string[]]>([
    [
      'above 200 sat/vB',
      26_001n,
      ['The fee is very high: 26 001 sats. The current fee rate could not be read.'],
    ],
    ['at 200 sat/vB', 26_000n, []],
  ])('is measured without any rate: %s', async (_, fee, expected) => {
    mocks.feeRates.mockRejectedValue(new Error('no answer'));
    // One taproot coin and two P2WPKH outputs are 130 vB.
    const input = holding(ordinalsInput, 10_000n + fee);
    serveCoins([input]);
    openTyped({ inputs: [input], outputs: [...outputs, ...outputs] });
    await screen.findByText('Transaction fee');
    await waitFor(() => expect(descriptionOfConfirm()).toBe(expected.length > 0 ? toTick : null));
    expect(warnings()).toEqual(expected);
    if (expected.length > 0) fireEvent.click(await payBox());
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('is signed without a box when the present rate is as high', async () => {
    mocks.feeRates.mockResolvedValue({ ...rates, high: { rate: 100 } });
    serveCoins([rich]);
    openTyped({ inputs: [rich], outputs });
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
    expect(warnings()).toEqual([]);
  });

  it('asks for no rate when the fee is small', async () => {
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [away] });
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
    expect(mocks.feeRates).not.toHaveBeenCalled();
    expect(warnings()).toEqual([]);
  });

  const theirs = holding(foreign(0), 65_000n);
  const shared = [{ script: ownScript, amount: 10_000n }];

  it('counts what the coins of others leave', async () => {
    const inputs = [ordinalsInput, theirs];
    serveCoins(inputs);
    openTyped({ inputs, outputs: shared, signAtIndex: [0] });
    fireEvent.click(await payBox());
    expect(warnings()).toEqual([expect.stringMatching(withTimes)]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('is measured with the leaf our key signs through', async () => {
    const data = Array.from({ length: 40 }, () => new Uint8Array(520));
    const xOnly = taprootKey.publicKey.slice(1);
    const script = btc.Script.encode([xOnly, 'CHECKSIG', 0, 'IF', ...data, 'ENDIF']);
    function openThrough(internalKey: Uint8Array) {
      const coin = btc.p2tr(internalKey, { script }, undefined, true);
      const { tapInternalKey, tapLeafScript, tapMerkleRoot } = coin;
      const input = holding(
        own(coin.script, { tapInternalKey, tapLeafScript, tapMerkleRoot }),
        65_000n
      );
      serveCoins([input]);
      return openTyped({ inputs: [input], outputs });
    }
    const { unmount } = openThrough(foreignKey.publicKey.slice(1));
    await payBox();
    expect(warnings()).toEqual([sizeNotChecked]);
    unmount();
    expect(warnings()).toEqual([]);
    openThrough(btc.TAPROOT_UNSPENDABLE_KEY);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
    expect(warnings()).toEqual([]);
  });

  it.each(oversizedInputs)('has its box with a $name', async ({ script, extra, canSpend }) => {
    const other = { ...foreign(0), witnessUtxo: { script, amount: 65_000n }, ...extra };
    serveCoins([ordinalsInput, other]);
    openTyped({ inputs: [ordinalsInput, other], outputs: shared, signAtIndex: [0] });
    fireEvent.click(await payBox());
    expect(warnings()).toEqual([canSpend ? sizeNotChecked : expect.stringMatching(withTimes)]);
    await confirm();
    expect((await signedPsbt()).getInput(0).tapKeySig).toHaveLength(64);
  });

  describe('with what each signature fixes', () => {
    const scriptOfOthers = btc.p2wpkh(foreignKey.publicKey).script;
    const two = [...outputs, { script: ownScript, amount: 5_000n }];
    const large = {
      ...foreign(0),
      witnessUtxo: { script: largeScriptCoin.script, amount: 330n },
      witnessScript: largeScriptCoin.witnessScript,
    };
    function openWith(sighashType: number, inputs: Input[], paid = two) {
      const [first, ...others] = inputs;
      const typed = [{ ...first, sighashType }, ...others];
      serveCoins(typed);
      openTyped({ inputs: typed, outputs: paid, signAtIndex: [0] });
    }

    it.each([
      // The fee of the request with that coin, which is the highest.
      ['ALL with ANYONECANPAY', ALL_ANYONECANPAY, 'The fee may be very high: up to 55 330 sats.'],
      ['SINGLE with ANYONECANPAY', SINGLE_ANYONECANPAY, outputsOpen],
    ])('leaves out a coin that %s does not fix', async (_, type, warning) => {
      openWith(type, [rich, large]);
      fireEvent.click(await payBox());
      expect(warnings()).toEqual([warning]);
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
    });

    it.each([
      ['DEFAULT', DEFAULT],
      ['ALL', ALL],
      ['SINGLE', SINGLE],
    ])('counts a coin that %s fixes', async (_, type) => {
      openWith(type, [rich, large]);
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
      expect(warnings()).toEqual([]);
    });

    it.each([
      ['ALL', ALL, false],
      ['SINGLE', SINGLE, true],
      ['ALL with ANYONECANPAY', ALL_ANYONECANPAY, false],
      ['SINGLE with ANYONECANPAY', SINGLE_ANYONECANPAY, true],
    ])('leaves out an output that %s does not fix: %s', async (_, type, isBoxThere) => {
      openWith(type, [rich], [...outputs, { script: ownScript, amount: 59_000n }]);
      if (isBoxThere) fireEvent.click(await payBox());
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1]);
      expect(warnings()).toEqual(isBoxThere ? [outputsOpen] : []);
    });

    it.each([
      ['another one is', 3_000n, 'The fee may be very high: up to 33 000 sats.'],
      [
        'it is itself',
        30_000n,
        'The fee is very high: 60 000 sats, about 15 times what a fast confirmation costs right now.',
      ],
    ])('names the highest amount when %s very high', async (_, second, warning) => {
      mocks.feeRates.mockResolvedValue({ ...rates, high: { rate: 20 } });
      const type = { sighashType: ALL_ANYONECANPAY };
      const inputs = [
        { ...holding(ordinalsInput, 40_000n), ...type },
        { ...holding(paymentInput, second), index: ordinalsInput.index === 0 ? 1 : 0, ...type },
      ];
      serveCoins(inputs);
      openTyped({ inputs, outputs: [...outputs, ...outputs] });
      fireEvent.click(await payBox());
      expect(warnings()).toEqual([warning]);
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 1]);
    });

    it('counts a coin of ours that is not signed next to SINGLE', async () => {
      const inputs = [
        { ...holding(ordinalsInput, 5_000n), sighashType: SINGLE },
        { ...holding(paymentInput, 60_000n), index: ordinalsInput.index === 0 ? 1 : 0 },
      ];
      serveCoins(inputs);
      const paid = [...outputs, { script: ownScript, amount: 59_000n }];
      openTyped({ inputs, outputs: paid, signAtIndex: [0] });
      fireEvent.click(await payBox());
      expect(warnings()).toEqual([outputsOpen]);
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
    });

    it('has none for a sale above the value of its coin', async () => {
      openWith(SINGLE_ANYONECANPAY, [ordinalsInput], [{ script: ownScript, amount: 9_000_000n }]);
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1]);
      expect(warnings()).toEqual([]);
      expect(mocks.feeRates).not.toHaveBeenCalled();
    });

    it('has none for a sale to a buyer whose coin is there, with SINGLE', async () => {
      const buyer = { ...theirs, witnessUtxo: { script: scriptOfOthers, amount: 1_000_000n } };
      openWith(
        SINGLE,
        [ordinalsInput, buyer],
        [
          { script: ownScript, amount: 100_000n },
          { script: scriptOfOthers, amount: 5_000n },
          { script: scriptOfOthers, amount: 899_000n },
        ]
      );
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
      expect(warnings()).toEqual([]);
    });

    it('has the whole fee when ALL stands next to SINGLE', async () => {
      const both = [
        { ...rich, sighashType: SINGLE },
        { ...paymentInput, index: rich.index === 0 ? 1 : 0, sighashType: ALL },
      ];
      serveCoins(both);
      openTyped({
        inputs: both,
        outputs: [...outputs, { script: ownScript, amount: 64_000n }],
      });
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 1]);
      expect(warnings()).toEqual([]);
    });

    it('has none for a purchase whose buyer signs all of it', async () => {
      const cat = holding(foreign(0), 546n);
      serveCoins([cat, rich]);
      const paid = [
        { script: ownScript, amount: 546n },
        { script: scriptOfOthers, amount: 50_546n },
        { script: ownScript, amount: 13_954n },
      ];
      openTyped({ inputs: [cat, rich], outputs: paid, signAtIndex: [1] });
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([0, 1]);
      expect(warnings()).toEqual([]);
    });
  });

  it.each([
    // 60,000 sats for 3,000 vB are 10 times 2 sat/vB, and an item is 131 vB.
    ['at the stated size too', 21, true],
    ['at the least size only', 22, false],
  ])('is said to be very high %s', async (_, items, isAtStatedSize) => {
    const data = Array.from({ length: items }, () => new Uint8Array(520));
    const xOnly = foreignKey.publicKey.slice(1);
    const script = btc.Script.encode([xOnly, 'CHECKSIG', 0, 'IF', ...data, 'ENDIF']);
    const coin = btc.p2tr(xOnly, { script }, undefined, true);
    const { tapInternalKey, tapLeafScript, tapMerkleRoot } = coin;
    const commit = {
      ...foreign(0),
      witnessUtxo: { script: coin.script, amount: 65_000n },
      ...{ tapInternalKey, tapLeafScript, tapMerkleRoot },
    };
    serveCoins([ordinalsInput, commit]);
    openTyped({ inputs: [ordinalsInput, commit], outputs: shared, signAtIndex: [0] });
    await payBox();
    expect(warnings()).toEqual([
      isAtStatedSize
        ? 'The fee is very high: 60 000 sats, about 10 times what a fast confirmation costs right now.'
        : sizeNotChecked,
    ]);
  });

  describe('when the present rate expires', () => {
    const tenMinutes = 10 * 60_000;
    const whileReading = 'The fee is very high: 60 000 sats.';
    const withoutRate = `${whileReading} The current fee rate could not be read.`;
    let next: ReturnType<typeof Promise.withResolvers<typeof rates>>;
    beforeEach(() => {
      vi.useFakeTimers({
        shouldAdvanceTime: true,
        toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      });
      next = Promise.withResolvers();
      mocks.feeRates.mockReturnValue(next.promise).mockResolvedValueOnce(rates);
    });
    afterEach(() => void vi.useRealTimers());
    function pass(milliseconds: number) {
      return act(() => vi.advanceTimersByTimeAsync(milliseconds));
    }
    async function openBox() {
      serveCoins([rich]);
      openTyped({ inputs: [rich], outputs });
      return payBox();
    }
    function holdForReal() {
      hold.isReal = true;
      onTestFinished(() => void (hold.isReal = false));
    }

    it('keeps its box, and waits for the tick', async () => {
      await openBox();
      await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
      await pass(tenMinutes);
      expect(descriptionOfConfirm()).toBe(checkingRate);
      expect(warnings()).toEqual([whileReading]);
      await pass(10_000);
      expect(warnings()).toEqual([withoutRate]);
      expect(descriptionOfConfirm()).toBe(toTick);
      expect(confirmButton()).toHaveProperty('disabled', true);
      fireEvent.click(await payBox());
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1]);
    });

    it('needs a new tick, and Confirm waits a second after the new sentence', async () => {
      holdForReal();
      fireEvent.click(await openBox());
      await pass(1_000);
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      await pass(tenMinutes);
      expect(confirmButton()).toHaveProperty('disabled', true);
      await pass(10_000);
      expect(warnings()).toEqual([withoutRate]);
      const box = await payBox();
      expect(box.checked).toBe(false);
      expect(descriptionOfConfirm()).toBe(toTick);
      expect(confirmButton()).toHaveProperty('disabled', true);
      fireEvent.click(box);
      expect(descriptionOfConfirm()).toBeNull();
      expect(confirmButton()).toHaveProperty('disabled', true);
      await pass(900);
      expect(confirmButton()).toHaveProperty('disabled', true);
      await pass(100);
      expect(confirmButton()).toHaveProperty('disabled', false);
      fireEvent.click(confirmButton(), { detail: 2 });
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1]);
    });

    it('has to be seen again with the new sentence', async () => {
      fireEvent.click(await openBox());
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      openWindow({ isInView: false });
      await pass(tenMinutes);
      await pass(10_000);
      expect(warnings()).toEqual([withoutRate]);
      expect(descriptionOfConfirm()).toBe(toScroll);
    });

    it('takes a press one second after its warning is gone', async () => {
      holdForReal();
      await openBox();
      await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
      await pass(tenMinutes);
      next.resolve({ ...rates, high: { rate: 200 } });
      await pass(0);
      expect(warnings()).toEqual([]);
      expect(descriptionOfConfirm()).toBeNull();
      expect(confirmButton()).toHaveProperty('disabled', true);
      await pass(900);
      expect(confirmButton()).toHaveProperty('disabled', true);
      await pass(100);
      expect(confirmButton()).toHaveProperty('disabled', false);
    });

    it.each([
      ['has its box', 2, [expect.stringMatching(withTimes)]],
      ['has none', 200, []],
    ])('is measured with the new rate once it is there, and %s', async (_, rate, expected) => {
      await openBox();
      await pass(tenMinutes);
      await pass(10_000);
      expect(warnings()).toEqual([withoutRate]);
      next.resolve({ ...rates, high: { rate } });
      await pass(0);
      expect(warnings()).toEqual(expected);
      await waitFor(() => expect(descriptionOfConfirm()).toBe(expected.length > 0 ? toTick : null));
    });
  });

  describe('with a coin that is not known', () => {
    function openWith(sighashType: number, coin = ordinalsInput) {
      const inputs = [{ ...coin, sighashType }, theirs];
      serveCoins([coin]);
      openTyped({ inputs, outputs: shared, signAtIndex: [0] });
    }

    it('has its box alone when the request names the fee', async () => {
      openWith(ALL);
      const box = await payBox();
      expect(feeBox()).toBeNull();
      expect(warnings()).toEqual([
        expect.stringMatching(
          /^The fee the request names is very high: 60 000 sats, about \d+ times what a fast confirmation costs right now\.$/u
        ),
      ]);
      await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
      expect(confirmButton()).toHaveProperty('disabled', true);
      fireEvent.click(box);
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
    });

    it('says so when there is no rate either', async () => {
      mocks.feeRates.mockRejectedValue(new Error('no answer'));
      openWith(ALL);
      await payBox();
      expect(warnings()).toEqual([
        'The fee the request names is very high: 60 000 sats. The current fee rate could not be read.',
      ]);
    });

    it('has its box when a large script came with that coin', async () => {
      const { script, witnessScript } = largeScriptCoin;
      const other = {
        ...foreign(0),
        witnessUtxo: { script, amount: 65_000n },
        witnessScript,
      };
      serveCoins([ordinalsInput]);
      openTyped({ inputs: [ordinalsInput, other], outputs: shared, signAtIndex: [0] });
      fireEvent.click(await payBox());
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
    });

    it('is shown before the signature when it is known after Confirm', async () => {
      openWith(SINGLE, rich);
      await tickFee();
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      expect(warnings()).toEqual([]);
      serveCoins([rich, theirs]);
      fireEvent.click(confirmButton());
      const box = await payBox();
      expect(box.checked).toBe(false);
      expect(confirmButton()).toHaveProperty('disabled', true);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      fireEvent.click(box);
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
    });
  });
});

describe('an own coin the request does not sign', () => {
  const ofSecondAccount = {
    ...foreign(0),
    witnessUtxo: { script: btc.p2wpkh(secondAccountKeys.segwit.publicKey).script, amount },
  };
  function lineFor(input: Input) {
    const address = addressOf(input.witnessUtxo?.script ?? new Uint8Array(), 'mainnet');
    return `This transaction also spends your coin at ${address}, which this request does not ask you to sign.`;
  }

  it.each([
    ['of the account', ordinalsInput, ALL],
    ['of the account', ordinalsInput, SINGLE_ANYONECANPAY],
    ['of another account', ofSecondAccount, ALL],
    ['of another account', ofSecondAccount, SINGLE_ANYONECANPAY],
  ])('%s has a line and its amount', async (_, coin, sighashType) => {
    const inputs = [{ ...paymentInput, sighashType }, coin];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, away], signAtIndex: [0] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtUnsignedCoin)).toEqual([lineFor(coin)]);
    const script = coin.witnessUtxo?.script ?? new Uint8Array();
    expect(rowsOf(SendCryptoAssetSelectors.PsbtTransfer, [script])).toEqual(['5 000 sats']);
    expect(namedCoins()).toHaveLength(2);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('is found at an address further along', async () => {
    const { publicKey } = segwitAccount.deriveChild(1).deriveChild(7);
    if (!publicKey) throw new Error('The test key is not complete');
    const coin = {
      ...foreign(0),
      witnessUtxo: { script: btc.p2wpkh(publicKey).script, amount },
    };
    const inputs = [paymentInput, coin];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [away] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtUnsignedCoin)).toEqual([lineFor(coin)]);
  });

  it('is not known when the wallet cannot work out its addresses, and then nothing is signed', async () => {
    mocks.highestUsedIndices.mockImplementation(() => {
      throw new Error('no answer');
    });
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [away] });
    await expectRefused(
      'The addresses of this wallet could not be worked out, so nothing was signed.'
    );
  });

  async function openWithContent(scan: () => Promise<UtxoClassification>) {
    mocks.scan.mockImplementation((outpoint: string) =>
      outpoint === `${txidNamed(foreignTxid)}:0` ? scan() : Promise.resolve(cleanScan)
    );
    const inputs = [paymentInput, ofSecondAccount];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [away] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    return screen.getByTestId(SendCryptoAssetSelectors.PsbtUnsignedCoin);
  }
  const ids = ['1', '2', '3', '4'].map(digit => `${digit.repeat(64)}i0`);
  const four = { ...assetDetails.inscription, inscriptionIds: ids };

  it('is named with everything it carries, the full ids in the tooltips', async () => {
    const line = await openWithContent(() => Promise.resolve(hasAssets(four)));
    const names = ids.map(id => `Inscription ${id.slice(0, 8)}…${id.slice(-8)}`);
    expect(line.textContent).toBe(
      `${lineFor(ofSecondAccount)} It carries ${names.slice(0, 3).join(', ')} and ${names[3]}.`
    );
    const titles = [...line.querySelectorAll('[title]')].map(name => name.getAttribute('title'));
    expect(titles).toEqual(ids);
  });

  it('is named with more rare sats than the scan lists as one entry, and as read', async () => {
    const { inscriptionIds } = assetDetails.inscription;
    const [first] = assetDetails.rareSat.rareSats;
    const rareSats = [0, 1, 2].map(offset => ({ ...first, offset, sat: `${offset}` }));
    const carried = { ...assetDetails.rareSat, inscriptionIds, rareSats, moreRareSats: true };
    await openWithContent(() => Promise.resolve(hasAssets(carried)));
    expect(textOf(SendCryptoAssetSelectors.PsbtUnsignedCoin)).toEqual([
      `${lineFor(ofSecondAccount)} It carries Inscription abababab…abababi0 and more than 3 rare sats.`,
    ]);
  });

  it('says so when what it carries could not be checked, in whole or in part', async () => {
    const line = await openWithContent(() => Promise.reject(new Error('no answer')));
    expect(line.textContent).toBe(
      `${lineFor(ofSecondAccount)} What it carries could not be checked.`
    );
    cleanup();
    const partly = { ...assetDetails.inscription, incomplete: true };
    expect((await openWithContent(() => Promise.resolve(hasAssets(partly)))).textContent).toBe(
      `${lineFor(ofSecondAccount)} It carries Inscription abababab…abababi0. What else it carries could not be checked.`
    );
  });

  it('is refused when only the request says what it holds', async () => {
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput, ofSecondAccount], outputs: [away] });
    await expectRefused(notProven);
  });

  it('says that it is signed already', async () => {
    const inputs = [
      paymentInput,
      { ...ordinalsInput, tapInternalKey: taprootKey.publicKey.slice(1) },
    ];
    serveCoins(inputs);
    const before = psbtOf(inputs, [away]);
    before.signIdx(taprootKey.privateKey, 1);
    openRequest({ inputs, hex: bytesToHex(before.toPSBT()), signAtIndex: [0] });
    expect(textOf(SendCryptoAssetSelectors.PsbtUnsignedCoin)).toEqual([
      `This transaction also spends your coin at ${addressOf(taprootPayment().script, 'mainnet')}, which is already signed.`,
    ]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 1]);
  });

  it.each([
    ['DEFAULT', btc.SigHash.DEFAULT, ''],
    ['ALL', ALL, ''],
    ['ALL with ANYONECANPAY', btc.SigHash.ALL_ANYONECANPAY, ''],
    ['SINGLE', SINGLE, ' That signature does not protect every output.'],
    [
      'SINGLE with ANYONECANPAY',
      SINGLE_ANYONECANPAY,
      ' That signature does not protect every output.',
    ],
    [
      'NONE',
      btc.SigHash.NONE,
      ' That signature protects no output, so this coin can be sent anywhere.',
    ],
    [
      'NONE with ANYONECANPAY',
      btc.SigHash.NONE_ANYONECANPAY,
      ' That signature protects no output, so this coin can be sent anywhere.',
    ],
  ])('says what its older signature leaves open, with type %s', async (_, sighashType, added) => {
    const tapInternalKey = taprootKey.publicKey.slice(1);
    const inputs = [paymentInput, { ...ordinalsInput, tapInternalKey, sighashType }];
    serveCoins(inputs);
    const before = psbtOf(inputs, [away, away]);
    before.signIdx(taprootKey.privateKey, 1, [sighashType]);
    openRequest({ inputs, hex: bytesToHex(before.toPSBT()), signAtIndex: [0] });
    expect(textOf(SendCryptoAssetSelectors.PsbtUnsignedCoin)).toEqual([
      `This transaction also spends your coin at ${addressOf(taprootPayment().script, 'mainnet')}, which is already signed.${added}`,
    ]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 1]);
  });

  it('says when it is not known what its older signature leaves open', async () => {
    const inputs = [paymentInput, ofSecondAccount];
    serveCoins(inputs);
    const before = psbtOf(inputs, [away]);
    before.signIdx(secondAccountKeys.segwit.privateKey, 1);
    const [[publicKey, signature]] = before.getInput(1).partialSig ?? [];
    // 0x04 is none of the types there are.
    const partialSig = [[publicKey, Uint8Array.from([...signature.slice(0, -1), 0x04])]];
    const carried = { ...ofSecondAccount, partialSig } as typeof ofSecondAccount;
    const hex = bytesToHex(psbtOf([paymentInput, carried], [away]).toPSBT());
    openRequest({ inputs, hex, signAtIndex: [0] });
    expect(textOf(SendCryptoAssetSelectors.PsbtUnsignedCoin)).toEqual([
      `This transaction also spends your coin at ${addressOf(ofSecondAccount.witnessUtxo.script, 'mainnet')}, which is already signed. What that signature protects could not be checked.`,
    ]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 1]);
  });

  const second = secondAccountKeys.segwit;
  const inWitness = btc.p2wsh(btc.p2ms(1, [foreignKey.publicKey, second.publicKey]));
  const inLeaf = btc.p2tr(
    foreignKey.publicKey.slice(1),
    btc.p2tr_pk(second.publicKey.slice(1)),
    undefined,
    true
  );
  it.each([
    ['P2WSH', { witnessScript: inWitness.witnessScript }, inWitness.script],
    ['a taproot leaf', { tapLeafScript: inLeaf.tapLeafScript }, inLeaf.script],
  ])('has a line when it is final and has its own rules, in %s', async (_, scripts, script) => {
    const sighashType = btc.SigHash.NONE_ANYONECANPAY;
    const coin = { ...foreign(0, script), ...scripts, sighashType };
    const inputs = [paymentInput, coin];
    serveCoins(inputs);
    const before = psbtOf(inputs, [away]);
    before.signIdx(second.privateKey, 1, [sighashType]);
    before.finalizeIdx(1);
    openRequest({ inputs, hex: bytesToHex(before.toPSBT()), signAtIndex: [0] });
    expect(textOf(SendCryptoAssetSelectors.PsbtUnsignedCoin)).toEqual([
      `This transaction also spends 5 000 sats held at ${addressOf(script, 'mainnet')}, which is already signed. What that signature protects could not be checked. This coin has its own spending rules.`,
    ]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('is refused before Confirm when it is signed and only the request says what it holds', async () => {
    const inputs = [
      { ...ordinalsInput, tapInternalKey: taprootKey.publicKey.slice(1) },
      ofSecondAccount,
    ];
    serveCoins(inputs.slice(0, 1));
    const before = psbtOf(inputs, [away]);
    const unsigned = bytesToHex(before.toPSBT());
    before.signIdx(second.privateKey, 1);
    openRequest({ inputs, hex: bytesToHex(before.toPSBT()), signAtIndex: [0] });
    await expectRefused(notProven);
    cleanup();
    openRequest({ inputs, hex: unsigned, signAtIndex: [0] });
    await tickFee();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('has a line when it needs a key of another account next to others', async () => {
    const shared = btc.p2wsh(
      btc.p2ms(1, [foreignKey.publicKey, secondAccountKeys.segwit.publicKey])
    );
    const coin = {
      ...foreign(0),
      witnessUtxo: { script: shared.script, amount },
      witnessScript: shared.witnessScript,
    };
    const inputs = [paymentInput, coin];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [away] });
    expect(textOf(SendCryptoAssetSelectors.PsbtUnsignedCoin)).toEqual([
      `This transaction also spends 5 000 sats held at ${addressOf(shared.script, 'mainnet')}, which this request does not ask you to sign. This coin has its own spending rules.`,
    ]);
    expect(namedCoins()).toHaveLength(2);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });
});

describe('an asset on a coin whose signature leaves its way open', () => {
  const name = 'Inscription abababab…abababi0';
  const inscribed = { ...ordinalsInput, index: 0, sighashType: SINGLE_ANYONECANPAY };
  const price = { script: ownScript, amount: 4_000n };
  function box() {
    return screen.getByTestId<HTMLInputElement>('cat21-asset-consent-checkbox');
  }
  async function scanned() {
    await waitFor(() => expect(screen.queryByText('Checking…')).toBeNull());
  }

  it('needs a tick for the exchange the protected output stands for', async () => {
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    serveCoins([inscribed]);
    openTyped({ inputs: [inscribed], outputs: [price] });
    await scanned();
    const [text = ''] = textOf(SendCryptoAssetSelectors.PsbtCanChange);
    expect(text).toContain(
      `Whoever completes this transaction gets ${name}. You get 4 000 sats at ${shortenIdentifier(addressOf(ownScript, 'mainnet'))}.`
    );
    expect(text).toContain(`I give away ${name} and the 5 000 sats it sits on for 4 000 sats.`);
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(box());
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it.each([
    [
      'its output is protected and every coin is fixed',
      SINGLE,
      [price],
      `I understand that I may lose ${name}.`,
    ],
    [
      'another output is protected',
      SINGLE_ANYONECANPAY,
      [away, price],
      `I understand that I may lose ${name}.`,
    ],
    [
      'others can add coins, beside a part that pays the fee',
      ALL_ANYONECANPAY,
      [price],
      `I know that ${name} may go to the miner as fee and be lost, and that others can still change this transaction.`,
    ],
    [
      'others can add coins',
      ALL_ANYONECANPAY,
      [{ script: ownScript, amount: 5_000n }],
      `I understand that I may lose ${name}.`,
    ],
  ])('needs a tick for its loss when %s', async (_, sighashType, outputs, statement) => {
    const inputs = [{ ...inscribed, sighashType }];
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    serveCoins(inputs);
    openTyped({ inputs, outputs });
    await scanned();
    const [text = ''] = textOf(SendCryptoAssetSelectors.PsbtCanChange);
    expect(text).toContain(
      `Others can change this transaction so that ${name} goes to someone else.`
    );
    expect(text).toContain(statement);
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(box());
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  });

  it('is named as unknown when it is, and a tick is gone once it is known', async () => {
    mocks.scan.mockRejectedValue(new Error('ord answered HTTP 503'));
    serveCoins([inscribed]);
    openTyped({ inputs: [inscribed], outputs: [price] });
    await scanned();
    expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)[0]).toContain(
      'I give away whatever is on this coin and the 5 000 sats it sits on for 4 000 sats.'
    );
    fireEvent.click(box());
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)[0]).toContain(`I give away ${name}`)
    );
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(box().checked).toBe(false);
    expect(confirmButton()).toHaveProperty('disabled', true);
  });

  it('needs a new tick after its content was checked again, also when nothing new came', async () => {
    mocks.scan.mockRejectedValue(new Error('ord answered HTTP 503'));
    serveCoins([inscribed]);
    openTyped({ inputs: [inscribed], outputs: [price] });
    await scanned();
    fireEvent.click(box());
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([toTick]));
    expect(box().checked).toBe(false);
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(box());
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  });

  it('needs none where every signature fixes the way of its coin', async () => {
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    const inputs = [{ ...inscribed, sighashType: SINGLE }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [{ script: ownScript, amount: 5_000n }] });
    await scanned();
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  });

  it('needs one, for whatever is on it, where the network does not know its coin', async () => {
    mocks.scan.mockResolvedValue(cleanScan);
    const inputs = [withParent(inscribed)];
    openTyped({ inputs, outputs: [price] });
    await scanned();
    expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)[0]).toContain(
      'I give away whatever is on this coin'
    );
    expect(mocks.scan).not.toHaveBeenCalled();
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(box());
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });
});

describe('where the assets of a request go', () => {
  const name = 'Inscription abababab…abababi0';
  const inscribed = hasAssets(assetDetails.inscription);
  const foreignAddress = addressOf(foreignScript, 'mainnet');
  const all = { script: foreignScript, amount };
  const partly = hasAssets({ ...assetDetails.inscription, incomplete: true });
  const ids = [0, 1].map(index => `${'ab'.repeat(32)}i${index}`);
  const two = { ...assetDetails.inscription, inscriptionIds: ids };
  const twoNames = ids.map(id => `Inscription ${shortenIdentifier(id)}`).join(' and ');
  function assetBox() {
    return screen.getByRole<HTMLInputElement>('checkbox', { name: /^I (?:give|know|understand)/u });
  }
  function warning() {
    return textOf(SendCryptoAssetSelectors.PsbtCanChange).join();
  }
  /** Only the coin of our ordinals address carries something. */
  function scanFindsOnOrdinals(answer: UtxoClassification) {
    mocks.scan.mockImplementation((outpoint: string) =>
      Promise.resolve(outpoint === `${txidNamed(txid)}:1` ? answer : cleanScan)
    );
  }

  it('is said, and ticked before Confirm', async () => {
    scanFindsOnOrdinals(inscribed);
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput], outputs: [all] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(warning()).toContain(
      `${name} goes to ${shortenIdentifier(foreignAddress)}, which is not an address of this wallet.`
    );
    expect(warning()).toContain(
      `I give away ${name} and the 5 000 sats it sits on to ${shortenIdentifier(foreignAddress)}.`
    );
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(assetBox());
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('stand by name in the window, each of them, where the sentences count them', async () => {
    const id = 'ab'.repeat(32);
    const inscriptionIds = [0, 1, 2, 3, 4].map(index => `${id}i${index}`);
    const names = inscriptionIds.map(each => `Inscription ${shortenIdentifier(each)}`);
    scanFindsOnOrdinals(hasAssets({ ...assetDetails.inscription, inscriptionIds }));
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput], outputs: [all] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(warning()).toContain(`I give away ${names.slice(0, 3).join(', ')} and 2 more and the`);
    expect(textOf(SendCryptoAssetSelectors.PsbtSignedInputAsset)).toEqual(names);
  });

  it.each([
    ['one cat', ['12'], 'a cat whose number is not known'],
    ['two cats', ['12', '34'], '2 cats whose numbers are not known'],
  ])('shows the id of each cat without a number, in full on a tap: %s', async (_, tags, said) => {
    const catIds = tags.map(tag => parseCatId(tag.repeat(32)));
    const cats = [
      ...assetDetails.cat.cats,
      ...catIds.map(catId => ({ catId, number: null, sat: 1234 })),
    ];
    const carried = { ...assetDetails.cat, catIds: cats.map(({ catId }) => catId), cats };
    scanFindsOnOrdinals(hasAssets(carried));
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput], outputs: [all] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(warning()).toContain(`I give away Cat #7 and ${said} and the`);
    expect(textOf(SendCryptoAssetSelectors.PsbtSignedInputCatId)).toEqual(
      catIds.map(catId => `Cat id ${shortenIdentifier(catId)}`)
    );
    for (const catId of catIds) {
      const id = screen.getByRole('button', { name: shortenIdentifier(catId) });
      fireEvent.click(id);
      expect(id.textContent).toBe(catId);
    }
  });

  it('lists every cat behind a count between the sentence and the tick', async () => {
    const cats = Array.from({ length: 12 }, (_, index) => ({
      catId: parseCatId(`${index}`.padStart(64, 'c')),
      number: index < 11 ? index + 1 : null,
      sat: 1234,
    }));
    const carried = { ...assetDetails.cat, catIds: cats.map(({ catId }) => catId), cats };
    scanFindsOnOrdinals(hasAssets(carried));
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput], outputs: [all] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(warning()).toMatch(/^12 cats go to .+I give away 12 cats and the 5 000 sats they sit/u);
    const box = within(screen.getByTestId(SendCryptoAssetSelectors.PsbtCanChange));
    const list = box.getByTestId<HTMLDetailsElement>(SendCryptoAssetSelectors.PsbtCountedAssets);
    const { DOCUMENT_POSITION_FOLLOWING: isBehind } = Node;
    expect(list.compareDocumentPosition(assetBox()) & isBehind).toBe(isBehind);
    expect(list.previousElementSibling?.textContent).toMatch(/^12\u00a0cats go to/u);
    expect(list.open).toBe(false);
    fireEvent.click(within(list).getByText('12 cats'));
    expect(list.open).toBe(true);
    const rows = within(list).getAllByTestId(`${SendCryptoAssetSelectors.PsbtCountedAssets}-row`);
    expect(rows.map(row => row.textContent?.replaceAll('\u00a0', ' '))).toEqual([
      ...Array.from({ length: 11 }, (_, index) => `Cat #${index + 1}`),
      `The cat minted in ${cats[11].catId}`,
    ]);
  });

  it('names no price in a sale beside a coin with its own spending rules', async () => {
    scanFindsOnOrdinals(inscribed);
    const inputs = [ordinalsInput, { ...policyInput, txid: foreignTxid }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [all, { script: ownScript, amount }] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(warning()).toContain(
      `${name} goes to ${shortenIdentifier(foreignAddress)}, which is not an address of this wallet.`
    );
    expect(warning()).toContain(
      `I give away ${name} and the 5 000 sats it sits on to ${shortenIdentifier(foreignAddress)}.`
    );
    expect(textOf(SendCryptoAssetSelectors.PsbtOwnRules)).toEqual([
      `You also sign for 5 000 sats held at ${addressOf(policy.script, 'mainnet')}. This coin has its own spending rules.`,
    ]);
  });

  it('names what the account gets in a sale', async () => {
    scanFindsOnOrdinals(inscribed);
    const inputs = [ordinalsInput, foreign(0)];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [all, { script: ownScript, amount: 4_000n }] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(warning()).toContain(
      `${name} goes to ${shortenIdentifier(foreignAddress)}. You get 4 000 sats.`
    );
    expect(warning()).toContain('for 4 000 sats.');
  });

  it('opens a shortened address on a tap', async () => {
    scanFindsOnOrdinals(inscribed);
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput], outputs: [all] });
    const address = await screen.findByRole('button', { name: shortenIdentifier(foreignAddress) });
    fireEvent.click(address);
    expect(address.textContent).toBe(foreignAddress);
    fireEvent.click(address);
    expect(address.textContent).toBe(shortenIdentifier(foreignAddress));
  });

  it('is a line without a box when another account of the wallet gets them', async () => {
    const script = btc.p2wpkh(secondAccountKeys.segwit.publicKey).script;
    scanFindsOnOrdinals(inscribed);
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput], outputs: [{ script, amount }] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtAssetsInfo)).toEqual([
      `${name} goes to ${shortenIdentifier(addressOf(script, 'mainnet'))}, an address of another account of this wallet.`,
    ]);
    expect(warning()).toBe('');
  });

  it('is a line without a box for a coin of ours that is not signed', async () => {
    scanFindsOnOrdinals(inscribed);
    const inputs = [paymentInput, ordinalsInput];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, { ...all, amount: 8_000n }], signAtIndex: [0] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtAssetsInfo)).toEqual([
      `${name} goes to ${shortenIdentifier(foreignAddress)}, which is not an address of this wallet.`,
    ]);
    expect(warning()).toBe('');
  });

  it('is asked again when the content index has an answer, and not at all when it is clean', async () => {
    mocks.scan.mockRejectedValue(new Error('ord answered HTTP 503'));
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput], outputs: [all] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(warning()).toContain('Whatever is on this coin goes to');
    fireEvent.click(assetBox());
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    mocks.scan.mockResolvedValue(cleanScan);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadContentAgain));
    await waitFor(() => expect(warning()).toBe(''));
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it.each([
    ['nothing else', inscribed, `${name} goes to`],
    ['another asset', hasAssets(two), `${twoNames} go to`],
    ['no answer for the rest', partly, `${name} and whatever else is on this coin go to`],
  ])('is asked again when a coin was read in part: %s', async (_, answer, sentence) => {
    scanFindsOnOrdinals(partly);
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput], outputs: [all] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    fireEvent.click(assetBox());
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const before = mocks.scan.mock.calls.length;
    scanFindsOnOrdinals(answer);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadContentAgain));
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(before + 1));
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(warning()).toContain(sentence);
    expect(assetBox().checked).toBe(false);
    expect(screen.queryAllByTestId(SendCryptoAssetSelectors.PsbtReadContentAgain)).toHaveLength(
      answer === partly ? 1 : 0
    );
  });

  it('is asked again when the coin itself was not read', async () => {
    network[apis.mainnet] = { [txid]: 503 };
    openTyped({ inputs: [ordinalsInput], outputs: [all] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTickAll));
    scanFindsOnOrdinals(inscribed);
    serveCoins([ordinalsInput]);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadContentAgain));
    await waitFor(() => expect(warning()).toContain(`${name} goes to`));
    expect(feeBox()).toBeNull();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtReadContentAgain)).toBeNull();
  });

  it('could not be checked behind a coin nobody knows', async () => {
    scanFindsOnOrdinals(inscribed);
    serveCoins([ordinalsInput]);
    openTyped({
      inputs: [secondCoin, ordinalsInput],
      outputs: [{ ...all, amount: 10_000n }],
      signAtIndex: [1],
    });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTickAll));
    expect(warning()).toContain(
      `Where ${name} goes could not be checked, because another coin of this transaction could not be checked.`
    );
    expect(warning()).toContain(`I understand that I may lose ${name}.`);
    await tickFee();
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(assetBox());
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([0, 1]);
  });

  it('has the one box behind a coin of others nobody knows, whose fee the signature fixes', async () => {
    scanFindsOnOrdinals(inscribed);
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [foreign(0), ordinalsInput], outputs: [{ ...all, amount: 10_000n }] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(textOf(SendCryptoAssetSelectors.PsbtFeeUnknown)).toEqual([feeUnknown]);
    expect(feeBox()).toBeNull();
    expect(warning()).toContain(`I understand that I may lose ${name}.`);
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(assetBox());
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([0, 1]);
  });

  it('needs a tick on a test network, where no index can be asked', async () => {
    serveCoins([ordinalsInput], 'testnet');
    openRequest({ inputs: [ordinalsInput], networkId: 'testnet' });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtReadContentAgain)).toBeNull();
    fireEvent.click(assetBox());
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('needs a tick at once for a coin that carries a signature of ours already', async () => {
    scanFindsOnOrdinals(inscribed);
    const tapInternalKey = taprootKey.publicKey.slice(1);
    const inputs = [paymentInput, { ...ordinalsInput, tapInternalKey }];
    serveCoins(inputs);
    const before = psbtOf(inputs, [{ ...all, amount: 10_000n }]);
    before.signIdx(taprootKey.privateKey, 1);
    openRequest({ inputs, hex: bytesToHex(before.toPSBT()), signAtIndex: [0] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(textOf(SendCryptoAssetSelectors.PsbtAssetsInfo)).toEqual([]);
    fireEvent.click(assetBox());
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 1]);
  });

  describe('in a signPsbt request', () => {
    const byForm = {
      P2TR: { ...ordinalsInput, tapInternalKey: taprootKey.publicKey.slice(1) },
      P2WPKH: { ...paymentInput, index: 1 },
    };
    const canChange = `Others can change this transaction so that ${name} goes to someone else.`;
    const mayLose = `I understand that I may lose ${name}.`;
    const to = shortenIdentifier(foreignAddress);
    it.each([
      ['P2TR', 'home', [`${canChange}${mayLose}`]],
      ['P2WPKH', 'home', [`${canChange}${mayLose}`]],
      [
        'P2TR',
        'to a stranger',
        [
          `${name} goes to ${to}, which is not an address of this wallet.${canChange}I give away ${name} and the 5 000 sats it sits on to ${to}, and I know that others can still change this transaction.`,
        ],
      ],
      [
        'P2WPKH',
        'to a stranger',
        [
          `${name} goes to ${to}, which is not an address of this wallet.${canChange}I give away ${name} and the 5 000 sats it sits on to ${to}, and I know that others can still change this transaction.`,
        ],
      ],
    ] as const)(
      'need a tick where an older signature lets others add coins: %s, %s',
      async (form, way, said) => {
        scanFindsOnOrdinals(inscribed);
        const sighashType = btc.SigHash.ALL_ANYONECANPAY;
        const inputs = [paymentInput, { ...byForm[form], sighashType }];
        serveCoins(inputs);
        const before = psbtOf(inputs, [
          { ...back, amount },
          { script: way === 'home' ? ownScript : foreignScript, amount },
        ]);
        const { privateKey } = form === 'P2TR' ? taprootKey : segwitKey;
        before.signIdx(privateKey, 1, [sighashType]);
        openRequest({ inputs, hex: bytesToHex(before.toPSBT()), signAtIndex: [0] });
        await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
        expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)).toEqual(said);
        expect(confirmButton()).toHaveProperty('disabled', true);
        fireEvent.click(assetBox());
        await confirm();
        expect(signatures(await signedPsbt())).toEqual([1, 1]);
      }
    );
  });

  it('give the site one answer when Cancel comes in the render of Confirm', async () => {
    scanFindsOnOrdinals(inscribed);
    serveCoins([ordinalsInput]);
    openRequest({ inputs: [ordinalsInput] });
    await tickAssets();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const cancel = screen.getByTestId('sign-psbt-deny-button');
    act(() => {
      confirmButton().click();
      cancel.click();
    });
    expect(signatures(await signedPsbt())).toEqual([1]);
    await act(() => new Promise<void>(resolve => setTimeout(resolve)));
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  describe('after Confirm, while the fee could not be checked', () => {
    beforeEach(() => {
      hold.isReal = true;
    });
    afterEach(() => {
      hold.isReal = false;
    });
    const inputs = [ordinalsInput, secondCoin];
    async function openTicked() {
      openTyped({ inputs, outputs: [all], signAtIndex: [0] });
      await tickFee();
      fireEvent.click(assetBox());
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    }
    function settled() {
      return act(() => new Promise<void>(resolve => setTimeout(resolve)));
    }

    it('are not signed when the tick is taken back within the render of Confirm', async () => {
      scanFindsOnOrdinals(inscribed);
      serveCoins([ordinalsInput]);
      await openTicked();
      const before = api.calls.length;
      act(() => {
        confirmButton().click();
        assetBox().click();
      });
      await waitFor(() => expect(api.calls).toHaveLength(before + inputs.length));
      await waitFor(() => expect(descriptionOfConfirm()).toBe(toTickAll));
      await settled();
      expect(assetBox().checked).toBe(false);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    it('take a second on screen with a fee known by then, also when the box was clicked too', async () => {
      scanFindsOnOrdinals(inscribed);
      serveCoins([ordinalsInput]);
      await openTicked();
      serveCoins(inputs);
      act(() => {
        confirmButton().click();
        assetBox().click();
      });
      await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeKnownNow);
      await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
      const shownAt = performance.now();
      fireEvent.click(assetBox());
      expect(descriptionOfConfirm()).toBeNull();
      expect(confirmButton()).toHaveProperty('disabled', true);
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      expect(performance.now() - shownAt).toBeGreaterThan(700);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
    });

    const coinOnNetworkNow =
      'The network has a coin of this request now. Check the request and approve again.';

    it('take a new tick and a press of their own when the coin is found by then', async () => {
      scanFindsOnOrdinals(inscribed);
      await openTicked();
      expect(warning()).toContain('Whatever is on this coin');
      serveCoins([ordinalsInput]);
      fireEvent.click(confirmButton(), { detail: 1 });
      await waitFor(() => expect(warning()).toContain(`${name} goes to`));
      await waitFor(() => expect(descriptionOfConfirm()).toBe(toTickAll));
      expect(assetBox().checked).toBe(false);
      expect(textOf(SendCryptoAssetSelectors.PsbtFeeKnownNow)).toEqual([coinOnNetworkNow]);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      fireEvent.click(assetBox());
      if (!feeBox()?.checked) await tickFee();
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      fireEvent.click(confirmButton(), { detail: 2 });
      await settled();
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      fireEvent.click(confirmButton(), { detail: 1 });
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
    });

    it('say that the network has the coin, also when what is on it cannot be read', async () => {
      scanFindsOnOrdinals(inscribed);
      await openTicked();
      mocks.scan.mockReset();
      mocks.scan.mockRejectedValue(new Error('ord answered HTTP 503'));
      serveCoins([ordinalsInput]);
      fireEvent.click(confirmButton(), { detail: 1 });
      await waitFor(() =>
        expect(textOf(SendCryptoAssetSelectors.PsbtFeeKnownNow)).toEqual([coinOnNetworkNow])
      );
      await waitFor(() => expect(mocks.scan).toHaveBeenCalled());
      await waitFor(() => expect(warning()).toContain('Whatever is on this coin'));
      expect(confirmButton()).toHaveProperty('disabled', true);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    it('say that the network has the coin of somebody else, which is not scanned', async () => {
      const first = { ...foreign(0), txid: 'ef'.repeat(32) };
      scanFindsOnOrdinals(inscribed);
      serveCoins([ordinalsInput]);
      openTyped({
        inputs: [first, ordinalsInput, secondCoin],
        outputs: [{ ...all, amount: 14_000n }],
        signAtIndex: [1],
      });
      await tickFee();
      fireEvent.click(assetBox());
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      const scans = mocks.scan.mock.calls.length;
      serveCoins([first, ordinalsInput]);
      fireEvent.click(confirmButton(), { detail: 1 });
      await waitFor(() =>
        expect(textOf(SendCryptoAssetSelectors.PsbtFeeKnownNow)).toEqual([coinOnNetworkNow])
      );
      await waitFor(() => expect(descriptionOfConfirm()).toBe(toTickAll));
      expect(mocks.scan).toHaveBeenCalledTimes(scans);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });
  });
});

describe('a coin the network does not know', () => {
  const inscriptionOutput = { script: taprootPayment().script, amount: 4_000n };

  it('is signed next to a parent when it is the output of a commit nobody sent', async () => {
    // As ordpool-sdk builds it (src/inscription/inscription-child-reveal.helper.ts): the parents
    // first, each to an output of the same value, and the commit output last, with its witness
    // UTXO alone.
    const commit = foreign(0, btc.p2tr(foreignKey.publicKey.slice(1)).script);
    const inputs = [ordinalsInput, commit];
    serveCoins([ordinalsInput]);
    const hex = bytesToHex(
      psbtOf(inputs, [{ script: taprootPayment().script, amount }, inscriptionOutput]).toPSBT(0)
    );
    openRequest({ inputs, hex, signAtIndex: [0], allowed: [ALL] });
    expect(await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown)).toBeTruthy();
    expect(feeBox()).toBeNull();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  /** A bid: the seller's coin first, the buyer's coins signed already. */
  function bidFor(sold: Input) {
    const inputs = [sold, foreign(0)];
    const bid = psbtOf(inputs, [
      { script: foreignScript, amount },
      { script: ownScript, amount: 4_000n },
    ]);
    bid.signIdx(foreignKey.privateKey, 1);
    serveCoins([sold]);
    openRequest({
      inputs,
      hex: bytesToHex(bid.toPSBT()),
      signAtIndex: [0],
      allowed: [ALL],
    });
  }

  it('is the buyer’s of a bid on a coin of the ordinals address: signed', async () => {
    bidFor(ordinalsInput);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 1]);
  });

  it('is the buyer’s of a bid on a coin of the payment address: refused', async () => {
    bidFor(paymentInput);
    await expectRefused(notProven);
  });

  it('decides for each request on its own', async () => {
    const inputs = [paymentInput, ordinalsInput, foreign(0)];
    serveCoins(inputs.slice(0, 2));
    openTyped({ inputs, outputs: [away], signAtIndex: [1] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    cleanup();
    openTyped({ inputs, outputs: [away], signAtIndex: [0] });
    await expectRefused(notProven);
  });

  it('is proven by its own transaction, whose coins nobody knows either', async () => {
    const first = withParent(own(ownScript));
    const second = new btc.Transaction();
    second.addInput(first);
    second.addOutput({ script: ownScript, amount: 4_500n });
    second.sign(segwitKey.privateKey);
    second.finalize();
    const third = new btc.Transaction();
    third.addInput({
      txid: second.id,
      index: 0,
      witnessUtxo: { script: ownScript, amount: 4_500n },
    });
    third.addOutput({ script: ownScript, amount: 4_000n });
    third.sign(segwitKey.privateKey);
    third.finalize();
    const input = { txid: third.id, index: 0, nonWitnessUtxo: third.extract() };
    openRequest({ inputs: [input] });
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtCoinNotFound);
    await tickAssets();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
    expect(mocks.scan).not.toHaveBeenCalled();
  });

  it('is not the one of another output of the transaction the request carries', async () => {
    const parent = new btc.Transaction();
    parent.addInput({ ...foreign(5), txid: 'ee'.repeat(32) });
    parent.addOutput({ script: ownScript, amount: 3_000n });
    parent.addOutput({ script: ownScript, amount: 1_000n });
    parent.sign(foreignKey.privateKey);
    parent.finalize();
    const witnessUtxo = { script: ownScript, amount: 1_000n };
    const coin = { txid: parent.id, nonWitnessUtxo: parent.extract(), witnessUtxo };
    const hex = bytesToHex(psbtOf([{ ...coin, index: 1 }]).toPSBT());
    // The library writes no such request, so the amount of output 0 goes into the bytes.
    const at = hex.lastIndexOf(`e80300000000000016${bytesToHex(ownScript)}`);
    expect(at).toBeGreaterThan(0);
    openRequest({ inputs: [], hex: `${hex.slice(0, at)}b80b${hex.slice(at + 4)}` });
    await expectRefused(inTwoWays);
  });

  it('is compared once more after Confirm, when the network has it by then', async () => {
    openRequest({ inputs: [differing(ordinalsInput, { amount: 9_999n })] });
    await tickFee();
    await tickAssets();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    serveCoins([ordinalsInput]);
    fireEvent.click(confirmButton());
    expect((await screen.findByTestId('error')).textContent).toContain(differently);
    expectNoSignature();
  });
});

describe('the fee of a request that could not be checked', () => {
  const inputs = [ordinalsInput, secondCoin];
  const signAtIndex = [0];
  const reasons: [string, EsploraAnswer | undefined, string][] = [
    ['the network does not know a coin', undefined, feeUnknown],
    ['a coin is answered with an error', 503, feeNotChecked],
    ['the network does not answer', 'offline', feeNotChecked],
  ];
  /** What the network says about the second coin; `undefined` for nothing. */
  function answerSecond(answer: EsploraAnswer | undefined) {
    serveCoins([ordinalsInput]);
    if (answer !== undefined) network[apis.mainnet][foreignTxid] = answer;
  }

  it.each(reasons)('has a box when %s, and is signed with its tick', async (_, answer, why) => {
    answerSecond(answer);
    openRequest({ inputs, signAtIndex });
    const sentence = await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown);
    expect(sentence.textContent).toBe(why);
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    expect(feeBox()?.checked).toBe(false);
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(confirmButton());
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(textOf(SendCryptoAssetSelectors.PsbtFeeCanChange)).toEqual([]);
    await tickFee();
    expect(descriptionOfConfirm()).toBeNull();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('has a box when the one coin the wallet signs for is not known', async () => {
    openRequest({ inputs: [ordinalsInput] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTickAll));
    expect(confirmButton()).toHaveProperty('disabled', true);
    await tickFee();
    await tickAssets();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it.each(reasons)('has no box for a coin of others when %s', async (_, answer, why) => {
    answerSecond(answer);
    openRequest({ inputs: [ordinalsInput, foreign(0)] });
    const sentence = await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown);
    expect(sentence.textContent).toBe(why);
    expect(textOf(SendCryptoAssetSelectors.PsbtFeeNamed)).toEqual([
      'Fee according to the request: 9 000 sats',
    ]);
    expect(feeBox()).toBeNull();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('is shown without its box too when it is known after Confirm', async () => {
    const others = [ordinalsInput, foreign(0)];
    answerSecond(undefined);
    openRequest({ inputs: others });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    serveCoins(others);
    fireEvent.click(confirmButton());
    const news = await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeKnownNow);
    expect(news.textContent).toBe(feeKnownNow);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('has no box when every coin is known', async () => {
    serveCoins(inputs);
    openRequest({ inputs, signAtIndex });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(screen.getByText('9 000 sats')).toBeTruthy();
    expect(feeBox()).toBeNull();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtFeeNamed)).toBeNull();
  });

  it('waits again when the tick is taken back', async () => {
    answerSecond(503);
    openRequest({ inputs, signAtIndex });
    await tickFee();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    await tickFee();
    expect(feeBox()?.checked).toBe(false);
    expect(descriptionOfConfirm()).toBe(toTick);
    expect(confirmButton()).toHaveProperty('disabled', true);
  });

  it.each([false, true])('is cancelled with one refusal, ticked: %s', async isTicked => {
    answerSecond(503);
    openRequest({ inputs, signAtIndex });
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown);
    if (isTicked) await tickFee();
    const cancel = screen.getByTestId('sign-psbt-deny-button');
    expect(cancel).toHaveProperty('disabled', false);
    fireEvent.click(cancel);
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(1));
    await act(() => new Promise<void>(resolve => setTimeout(resolve)));
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.sendMessage.mock.calls)).toContain(
      'User rejected signing PSBT request'
    );
  });

  it('is shown when it is known after Confirm, and signed with the next one', async () => {
    answerSecond(undefined);
    openRequest({ inputs, signAtIndex });
    await tickFee();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    serveCoins(inputs);
    fireEvent.click(confirmButton());
    const news = await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeKnownNow);
    expect(news.textContent).toBe(feeKnownNow);
    expect(screen.getByText('9 000 sats')).toBeTruthy();
    expect(feeBox()).toBeNull();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('is seen before the next Confirm', async () => {
    answerSecond(undefined);
    openRequest({ inputs, signAtIndex });
    await tickFee();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    openWindow({ isInView: false });
    serveCoins(inputs);
    fireEvent.click(confirmButton());
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeKnownNow);
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toScroll));
    expect(confirmButton()).toHaveProperty('disabled', true);
    act(scrollToEnd);
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  });

  /** From here on the timers of the window, its second too, run only when a test lets time pass. */
  function holdTime() {
    hold.isReal = true;
    onTestFinished(() => void (hold.isReal = false));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
  }
  /** The sentence that the fee is known now, once the read after Confirm is over. No time passes. */
  async function newFee(): Promise<HTMLElement> {
    const news = screen.queryByTestId(SendCryptoAssetSelectors.PsbtFeeKnownNow);
    if (news && confirmButton().getAttribute('aria-busy') !== 'true') return news;
    await act(() => new Promise<void>(resolve => setImmediate(resolve)));
    return newFee();
  }
  /** Confirm is off for a whole second after the fee came on screen, however slow the machine is. */
  async function expectHeldForASecond() {
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(confirmButton()).toHaveProperty('disabled', true);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(confirmButton()).toHaveProperty('disabled', false);
    vi.useRealTimers();
  }

  it('takes a press of its own once it is known, after it was on screen for a second', async () => {
    answerSecond(undefined);
    openRequest({ inputs, signAtIndex });
    await tickFee();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    serveCoins(inputs);
    holdTime();
    fireEvent.click(confirmButton(), { detail: 1 });
    await newFee();
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(confirmButton(), { detail: 2 });
    await expectHeldForASecond();
    fireEvent.click(confirmButton(), { detail: 2 });
    await settled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(confirmButton(), { detail: 1 });
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('is shown when it is known after Confirm, also when its box was clicked in its render', async () => {
    answerSecond(undefined);
    openRequest({ inputs, signAtIndex });
    await tickFee();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    serveCoins(inputs);
    holdTime();
    act(() => {
      confirmButton().click();
      feeBox()?.click();
    });
    const news = await newFee();
    expect(news.textContent).toBe(feeKnownNow);
    await expectHeldForASecond();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(confirmButton());
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('is not signed when its tick is taken back within the render of Confirm', async () => {
    answerSecond(undefined);
    openRequest({ inputs, signAtIndex });
    await tickFee();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const before = api.calls.length;
    act(() => {
      confirmButton().click();
      feeBox()?.click();
    });
    await waitFor(() => expect(api.calls).toHaveLength(before + inputs.length));
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    await settled();
    expect(api.calls).toHaveLength(before + inputs.length);
    expect(feeBox()?.checked).toBe(false);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps its tick as it is until the read is over or cancelled', async () => {
    const { cancel, held } = await confirmDuringRead();
    expect(feeBox()).toMatchObject({ checked: true, disabled: true });
    feeBox()?.click();
    expect(feeBox()?.checked).toBe(true);
    fireEvent.click(cancel);
    answerSecond(503);
    held.resolve(undefined);
    await settled();
    await waitFor(() => expect(feeBox()).toMatchObject({ checked: true, disabled: false }));
  });

  describe('with ten coins the network does not answer for', () => {
    const open = Array.from({ length: 10 }, (_, vout) => ({
      ...secondCoin,
      txid: `e${vout}`.repeat(32),
    }));
    const spent = [...open, ordinalsInput];

    /** Confirm of the ticked request; from then on time passes only here. */
    async function confirmWithoutAnswers(
      answerOf: (url: string) => Promise<Response> | null,
      requested: Input[] = spent
    ) {
      serveCoins([ordinalsInput]);
      openRequest({ inputs: requested, signAtIndex: [open.length] });
      await tickFee();
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      vi.spyOn(AbortSignal, 'timeout').mockImplementation(limit => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), limit);
        return controller.signal;
      });
      const asked = vi.fn((url: string, init?: RequestInit) => {
        const answer = answerOf(url);
        if (answer) return answer;
        return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('timed out')))
        );
      });
      vi.stubGlobal('fetch', asked);
      fireEvent.click(confirmButton());
      return asked;
    }
    function pass(milliseconds: number) {
      return act(() => vi.advanceTimersByTimeAsync(milliseconds));
    }
    function isOwnCoin(url: string) {
      return url.endsWith(txidNamed(txid));
    }
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('is signed 15 seconds after Confirm, with all reads together', async () => {
      await confirmWithoutAnswers(url => (isOwnCoin(url) ? api.fetch(url) : null));
      await pass(14_999);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      await pass(1);
      vi.useRealTimers();
      expect(signatures(await signedPsbt())).toEqual([...open.map(() => 0), 1]);
    });

    it('is read again beginning with the coins that had an answer', async () => {
      const asked = await confirmWithoutAnswers(() => null);
      await pass(0);
      expect(isOwnCoin(asked.mock.calls[0][0])).toBe(true);
    });

    it('signs nothing when a coin that was known has no answer either', async () => {
      await confirmWithoutAnswers(() => null);
      await pass(15_000);
      vi.useRealTimers();
      expect((await screen.findByTestId('error')).textContent).toContain(
        'A coin in this request could no longer be checked on the network, so nothing was signed.'
      );
      expectNoSignature();
    });

    it('signs nothing when one answer contradicts the request, also if it comes once', async () => {
      const described = differing(open[3], { amount: 4_999n });
      const sent = String(described.txid);
      let answers = 0;
      await confirmWithoutAnswers(
        url => {
          if (isOwnCoin(url)) return api.fetch(url);
          if (!url.endsWith(sent) || answers > 0) return null;
          answers += 1;
          return Promise.resolve(Response.json(esploraTransaction(sent, [outputOf(open[3])])));
        },
        spent.with(3, described)
      );
      await pass(15_000);
      vi.useRealTimers();
      expect(answers).toBe(1);
      expect((await screen.findByTestId('error')).textContent).toContain(differently);
      expectNoSignature();
    });

    it('is cancelled until the 15 seconds are over', async () => {
      const asked = await confirmWithoutAnswers(url => (isOwnCoin(url) ? api.fetch(url) : null));
      await pass(14_000);
      const before = asked.mock.calls.length;
      const cancel = screen.getByTestId('sign-psbt-deny-button');
      expect(cancel).toHaveProperty('disabled', false);
      fireEvent.click(cancel);
      await pass(20_000);
      vi.useRealTimers();
      await settled();
      expectCancelledOnce();
      expect(asked.mock.calls).toHaveLength(before);
      expect(screen.queryByTestId('error')).toBeNull();
    });
  });

  it.each<[string, EsploraAnswer | undefined, EsploraAnswer | undefined]>([
    ['not known, then not read', undefined, 503],
    ['not read, then not known', 503, undefined],
  ])('is signed when it stays unchecked after Confirm: %s', async (_, before, after) => {
    answerSecond(before);
    openRequest({ inputs, signAtIndex });
    await tickFee();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    answerSecond(after);
    fireEvent.click(confirmButton());
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('is told on the error page when it is known at the last read only', async () => {
    answerSecond(undefined);
    openRequest({ inputs, signAtIndex });
    await tickFee();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    let reads = 0;
    vi.stubGlobal('fetch', (url: string) => {
      reads += 1;
      // The window reads both coins, and the signer reads them after it.
      if (reads === inputs.length + 1) serveCoins(inputs);
      return api.fetch(url);
    });
    fireEvent.click(confirmButton());
    const told = (await screen.findByTestId('error')).textContent;
    expect(JSON.parse(told ?? '')).toEqual({
      message: feeKnownAtTheEnd,
      title: 'Failed to sign',
      isToReport: false,
    });
    expect(reads).toBe(2 * inputs.length);
    expectNoSignature();
  });

  /** Confirm was pressed, and its read of the coins has no answer yet. */
  async function confirmDuringRead() {
    answerSecond(undefined);
    openRequest({ inputs, signAtIndex });
    await tickFee();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const held = Promise.withResolvers<undefined>();
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      await held.promise;
      return api.fetch(url);
    });
    const confirmed = confirmButton();
    fireEvent.click(confirmed);
    await waitFor(() => expect(signals).toHaveLength(inputs.length));
    return { cancel: screen.getByTestId('sign-psbt-deny-button'), confirmed, held, signals };
  }
  function settled() {
    return act(() => new Promise<void>(resolve => setTimeout(resolve)));
  }
  function expectCancelledOnce() {
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.sendMessage.mock.calls)).toContain(
      'User rejected signing PSBT request'
    );
  }

  it.each<[string, EsploraAnswer | undefined | 'known']>([
    ['known', 'known'],
    ['not known', undefined],
    ['not read', 503],
  ])('is cancelled during the read after Confirm, whose answer is: %s', async (_, answer) => {
    const { cancel, confirmed, held, signals } = await confirmDuringRead();
    await waitFor(() => expect(confirmed.getAttribute('aria-busy')).toBe('true'));
    expect(cancel).toHaveProperty('disabled', false);
    fireEvent.click(cancel);
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(1));
    expect(signals.map(signal => signal?.aborted)).toEqual([true, true]);
    if (answer === 'known') serveCoins(inputs);
    else answerSecond(answer);
    held.resolve(undefined);
    await settled();
    fireEvent.click(cancel);
    await settled();
    expectCancelledOnce();
    expect(signals).toHaveLength(inputs.length);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtFeeKnownNow)).toBeNull();
    expect(screen.queryByTestId('error')).toBeNull();
  });

  it.each([0, 1, 2, 3, 5, 8, 12, 18, 26, 40, 60, 100, 170])(
    'has one answer when Cancel is pressed %i microtasks after the read of the window',
    async count => {
      const { cancel, held } = await confirmDuringRead();
      held.resolve(undefined);
      for (let passed = 0; passed < count; passed += 1) await Promise.resolve();
      cancel.click();
      await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalled());
      await settled();
      expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('error')).toBeNull();
    }
  );

  it.each([0, 1, 2, 3, 4, 5, 6, 8, 10, 15])(
    'has the signature as its one answer when Cancel is pressed %i microtasks after it',
    async count => {
      const { cancel, held } = await confirmDuringRead();
      const pressed = Promise.withResolvers<undefined>();
      mocks.sendMessage.mockImplementationOnce(async () => {
        for (let passed = 0; passed < count; passed += 1) await Promise.resolve();
        cancel.click();
        pressed.resolve(undefined);
      });
      held.resolve(undefined);
      await pressed.promise;
      await settled();
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
    }
  );

  it('is cancelled within the render of Confirm', async () => {
    answerSecond(undefined);
    openRequest({ inputs, signAtIndex });
    await tickFee();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const cancel = screen.getByTestId('sign-psbt-deny-button');
    act(() => {
      confirmButton().click();
      cancel.click();
    });
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(1));
    await settled();
    expectCancelledOnce();
  });

  it('is not signed when the window closes during the read after Confirm', async () => {
    const { held } = await confirmDuringRead();
    cleanup();
    held.resolve(undefined);
    await settled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it.each<[string, EsploraAnswer | undefined | 'known']>([
    ['known', 'known'],
    ['not known', undefined],
    ['not read', 503],
  ])('is cancelled during the read of the signer, whose answer is: %s', async (_, answer) => {
    const { held } = await confirmDuringRead();
    const last = Promise.withResolvers<undefined>();
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      await last.promise;
      return api.fetch(url);
    });
    held.resolve(undefined);
    await waitFor(() => expect(signals).toHaveLength(inputs.length));
    const cancel = screen.getByTestId('sign-psbt-deny-button');
    expect(cancel).toHaveProperty('disabled', false);
    fireEvent.click(cancel);
    expect(signals.map(signal => signal?.aborted)).toEqual([true, true]);
    if (answer === 'known') serveCoins(inputs);
    else answerSecond(answer);
    last.resolve(undefined);
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(1));
    await settled();
    expectCancelledOnce();
    expect(screen.queryByTestId('error')).toBeNull();
  });

  it.each<[string, EsploraAnswer | undefined]>([
    ['not known', undefined],
    ['not read', 503],
  ])('signs nothing when a known one is %s after Confirm', async (_, answer) => {
    serveCoins(inputs);
    openRequest({ inputs, signAtIndex });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(feeBox()).toBeNull();
    answerSecond(answer);
    fireEvent.click(confirmButton());
    expect((await screen.findByTestId('error')).textContent).toContain(
      'A coin in this request could no longer be checked on the network, so nothing was signed.'
    );
    expectNoSignature();
  });
});

describe('the tick for a fee that could not be checked', () => {
  const single = { ...ordinalsInput, sighashType: SINGLE };
  function assetBox() {
    return screen.getByRole('checkbox', { name: /^I (?:give away|understand)/u });
  }

  it.each(['fee', 'asset'])('stands for no asset, and none for it: %s first', async first => {
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    serveCoins([single]);
    openTyped({ inputs: [single, foreign(0)], outputs: [{ script: ownScript, amount: 4_000n }] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTickAll));
    const boxes = first === 'fee' ? [feeBox(), assetBox()] : [assetBox(), feeBox()];
    const [one, other] = boxes;
    if (!one || !other) throw new Error('The dialog has two boxes');
    fireEvent.click(one);
    expect(one).toHaveProperty('checked', true);
    expect(other).toHaveProperty('checked', false);
    expect(descriptionOfConfirm()).toBe(toTickAll);
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(other);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('hands nothing to the signer once the read is cancelled', async () => {
    serveCoins([ordinalsInput]);
    const onSignPsbt = vi.fn(() => Promise.resolve());
    const onCancel = vi.fn();
    render(
      <RadixTooltip.Provider>
        <PsbtSigner
          allowedSighash={undefined}
          origin="https://site.example"
          onCancel={onCancel}
          onSignPsbt={onSignPsbt}
          psbtHex={bytesToHex(psbtOf([ordinalsInput, secondCoin]).toPSBT())}
          indexesToSign={[0]}
        />
      </RadixTooltip.Provider>,
      { wrapper: walletWrapper() }
    );
    await tickFee();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    fireEvent.click(confirmButton());
    fireEvent.click(screen.getByTestId('sign-psbt-deny-button'));
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSignPsbt).not.toHaveBeenCalled();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSignPsbt).toHaveBeenCalledTimes(1));
  });

  it('and the one for an asset take no click after Confirm', async () => {
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    serveCoins([single]);
    openTyped({ inputs: [single, foreign(0)], outputs: [{ script: ownScript, amount: 4_000n }] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTickAll));
    await tickFee();
    fireEvent.click(assetBox());
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const held = Promise.withResolvers<undefined>();
    vi.stubGlobal('fetch', (url: string) => held.promise.then(() => api.fetch(url)));
    fireEvent.click(confirmButton());
    for (const box of [feeBox(), assetBox()]) {
      expect(box).toMatchObject({ checked: true, disabled: true });
    }
    held.resolve(undefined);
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('is gone after what a coin carries was checked again', async () => {
    mocks.scan.mockRejectedValue(new Error('ord answered HTTP 503'));
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput, secondCoin], outputs: [back], signAtIndex: [0] });
    await tickFee();
    await tickAssets();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTickAll));
    expect(feeBox()?.checked).toBe(false);
    expect(confirmButton()).toHaveProperty('disabled', true);
  });

  it('stays when a coin is checked again within the render of Confirm', async () => {
    mocks.scan.mockRejectedValue(new Error('ord answered HTTP 503'));
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput, secondCoin], outputs: [back], signAtIndex: [0] });
    await tickFee();
    await tickAssets();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const scans = mocks.scan.mock.calls.length;
    act(() => {
      confirmButton().click();
      screen.getByRole('button', { name: 'Retry' }).click();
    });
    expect(feeBox()?.checked).toBe(true);
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
    expect(mocks.scan).toHaveBeenCalledTimes(scans);
  });

  it('is sent along with the broadcast as asked', async () => {
    network[apis.mainnet] = { [txid]: 503 };
    openRequest({ inputs: [ordinalsInput], broadcast: true });
    await tickFee();
    await tickAssets();
    await confirm();
    await waitFor(() => expect(mocks.broadcast).toHaveBeenCalledTimes(1));
  });
});

describe('the fee a request names for itself', () => {
  function named() {
    return textOf(SendCryptoAssetSelectors.PsbtFeeNamed);
  }
  const outputs = [
    { script: ownScript, amount: 4_000n },
    { script: foreignScript, amount: 5_000n },
  ];

  it.each([
    ['DEFAULT', DEFAULT],
    ['ALL', ALL],
  ])('stands there without a box when every signature is %s', async (_, sighashType) => {
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [{ ...ordinalsInput, sighashType }, foreign(0)], outputs });
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown);
    expect(named()).toEqual(['Fee according to the request: 1 000 sats']);
    expect(feeBox()).toBeNull();
  });

  it.each<[string, number[], number]>([
    ['signed', [0, 1], 2],
    ['left unsigned', [0], 1],
  ])('stands beside the box when a coin of the wallet is not known and is %s', async (...row) => {
    const [, signAtIndex, count] = row;
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput, secondCoin], outputs, signAtIndex });
    await tickFee();
    expect(named()).toEqual(['Fee according to the request: 1 000 sats']);
    // What is on an unknown coin the wallet signs for is unknown too.
    if (signAtIndex.includes(1)) await tickAssets();
    await confirm();
    expect(signatures(await signedPsbt()).filter(signed => signed === 1)).toHaveLength(count);
  });

  it('stands beside the box when the coin nobody knows has rules of its own for a key of ours', async () => {
    serveCoins([ordinalsInput]);
    const policyCoin = { ...policyInput, txid: foreignTxid };
    openTyped({ inputs: [ordinalsInput, policyCoin], outputs, signAtIndex: [0] });
    await tickFee();
    expect(named()).toEqual(['Fee according to the request: 1 000 sats']);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it('stands there for a signature through a leaf', async () => {
    serveCoins([leafInput]);
    openTyped({ inputs: [leafInput, foreign(0)], outputs });
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown);
    expect(named()).toEqual(['Fee according to the request: 1 000 sats']);
  });

  it.each<[string, Input[], Output[]]>([
    ['the only signature is SINGLE', [{ ...ordinalsInput, sighashType: SINGLE }], outputs],
    [
      'one of two is SINGLE',
      [
        { ...ordinalsInput, sighashType: ALL },
        { ...leafInput, index: 2, sighashType: SINGLE },
      ],
      outputs,
    ],
    ['the outputs are above the inputs', [ordinalsInput], [{ ...away, amount: 10_001n }]],
  ])('is left out when %s', async (_, ours, paid) => {
    serveCoins(ours);
    openTyped({ inputs: [...ours, foreign(0)], outputs: paid });
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown);
    expect(named()).toEqual([]);
    expect(feeBox()).toBeTruthy();
  });
});

describe('a request the wallet cannot sign as asked is refused before Confirm', () => {
  it.each([
    ['NONE', btc.SigHash.NONE],
    ['NONE with ANYONECANPAY', btc.SigHash.NONE_ANYONECANPAY],
  ])('for the type %s, also when it is allowed', async (_, sighashType) => {
    const inputs = [{ ...paymentInput, sighashType }];
    serveCoins(inputs);
    const hex = bytesToHex(psbtOf(inputs).toPSBT());
    openRequest({ inputs, hex, allowed: [sighashType] });
    await expectRefused(
      'This request asks for a signature that fixes no output of the transaction, so nothing was signed.'
    );
  });

  it('for SINGLE without an output at its position', async () => {
    const inputs = [foreign(0), { ...paymentInput, sighashType: SINGLE }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [away] });
    await expectRefused('fixes no output of the transaction');
  });

  it('for a descriptor without our key', async () => {
    const other = btc.p2wsh(btc.p2pk(foreignKey.publicKey));
    const inputs = [own(other.script)];
    serveCoins(inputs);
    openRequest({ inputs, descriptor: `wsh(pk(${bytesToHex(foreignKey.publicKey)}))` });
    await expectRefused('This account is not part of the descriptor in this request');
  });

  it('for a P2PKH coin without its parent transaction', async () => {
    const inputs = [own(btc.p2pkh(segwitKey.publicKey).script)];
    serveCoins(inputs);
    openRequest({ inputs });
    await expectRefused('does not carry the transaction the coin of input 1 comes from');
  });

  it('for a P2PKH coin, which is compared with the transaction it comes from', async () => {
    const coin = withParent(own(btc.p2pkh(segwitKey.publicKey).script));
    const inputs = [coin];
    serveCoins(inputs);
    // The first place that names the txid is the input of the transaction to sign.
    const named = hexToBytes(String(coin.txid)).reverse();
    const hex = bytesToHex(psbtOf(inputs).toPSBT()).replace(bytesToHex(named), 'ab'.repeat(32));
    openRequest({ inputs, hex });
    await expectRefused(signingPlanCopy.describedTwice);
  });
});

describe('a coin this wallet signed for before', () => {
  const signedBefore =
    'This wallet already signed another transaction with this coin. Only one of the two can go through.';
  const spentCoin =
    'This coin is used by a transaction that is still waiting for a block, so nothing was signed. Try again once it is confirmed.';
  const notKnown =
    'The wallet could not check which coins are already spent, so nothing was signed.';
  const inputs = [paymentInput];
  /** Another transaction over the same coin. */
  const other = bytesToHex(psbtOf(inputs, [{ script: foreignSh.script, amount: 700n }]).toPSBT());
  const coinOfRequest = `${txidNamed(txid)}:0`;

  function notes() {
    return worker.session.get('cat21:spent-coins');
  }
  function signOnce(request: Partial<Request> = {}) {
    return signBefore({ inputs, ...request });
  }

  it('is noted before the site gets the signature', async () => {
    const heldThen: unknown[] = [];
    mocks.sendMessage.mockImplementation(() => {
      heldThen.push(notes());
      return Promise.resolve();
    });
    await signOnce();
    const held = {
      [coinOfRequest]: expect.objectContaining({
        notes: [expect.objectContaining({ outcome: 'unclear' })],
      }),
    };
    expect(heldThen).toEqual([held]);
  });

  it('is not handed out when it cannot be noted, and the site hears no reason', async () => {
    serveCoins(inputs);
    openRequest({ inputs });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    worker.fillStorage();
    fireEvent.click(confirmButton());
    const error = await screen.findByTestId('error');
    expect(error.textContent).toContain(
      'The wallet could not check which coins are already spent, so the website got no signature.'
    );
    expectNoSignature();
  });

  it.each<[SendRefusal, string]>([
    ['storage-failed', 'The wallet could not read its own state, so the website got no signature.'],
    [
      'wallet-changed',
      'Your wallet was changed in another window, so the website got no signature.',
    ],
  ])('gives a finished signature to nobody (%s)', async (reason, sentence) => {
    const logged = (['debug', 'info', 'warn', 'error'] as const).map(level =>
      vi.spyOn(logger, level).mockImplementation(() => undefined)
    );
    worker = sendingWorker(
      () => Promise.reject(new Error('nothing is sent here')),
      () => Promise.reject(new SendRefusedError(reason)),
      spend
    );
    const page = requestWindow();
    const runtime = { ...page.chrome.runtime, connect: worker.connect };
    vi.stubGlobal('chrome', {
      ...page.chrome,
      runtime,
      tabs: { sendMessage: mocks.sendMessage },
    });
    await keepSiteRequest();
    serveCoins(inputs);
    openRequest({ inputs });
    await confirm();
    const error = await screen.findByTestId('error');
    expect(JSON.parse(error.textContent ?? '')).toEqual({
      message: sentence,
      title: 'Request not completed',
    });
    expectNoSignature();

    // What the worker was asked to note carries the finished signature.
    const [{ rawTx }] = worker.orders();
    const [signature] = btc.Transaction.fromRaw(hexToBytes(rawTx)).getInput(0)
      .finalScriptWitness ?? [new Uint8Array()];
    expect(signature.length).toBeGreaterThan(60);
    const kept = [mocks.sendMessage.mock.calls, page.stored(), [...worker.session]];
    const said = logged.flatMap(({ mock }) => mock.calls);
    expect(JSON.stringify([kept, said])).not.toContain(bytesToHex(signature));
    expect(mocks.broadcast).not.toHaveBeenCalled();
    logged.forEach(spy => spy.mockRestore());
  });

  it('takes no second Confirm once the signature differs from what was shown', async () => {
    serveCoins(inputs);
    mocks.shownInstead.current = { inputs: [] };
    const page = openRequest({ inputs });
    await confirm();
    const error = await screen.findByTestId('error');
    expect(JSON.parse(error.textContent ?? '')).toEqual({
      message:
        'The signature differs from what this request showed, so the website got no signature.',
      title: 'Request not completed',
    });
    expectNoSignature();
    // Every signature from here on would be the right one.
    mocks.shownInstead.current = null;
    fireEvent.click(screen.getByText('Back of the browser'));
    expect(await screen.findByTestId('error')).toBe(error);
    expect(screen.queryByTestId('sign-psbt-confirm-button')).toBeNull();
    expect(worker.orders()).toEqual([]);

    // The same request in a page that loads again in its window.
    page.unmount();
    openRequest({ inputs });
    await waitFor(() =>
      expect(screen.getByTestId(SendCryptoAssetSelectors.PsbtRefusal).textContent).toContain(
        'This request was already answered.'
      )
    );
    expect(confirmButton()).toHaveProperty('disabled', true);
    expectNoSignature();
  });

  const nested = btc.p2sh(btc.p2wpkh(foreignKey.publicKey));
  const sellerCoin = { ...foreign(0), sighashType: btc.SigHash.SINGLE_ANYONECANPAY };
  const nestedCoin = {
    ...foreign(0, nested.script),
    redeemScript: nested.redeemScript,
    sighashType: btc.SigHash.SINGLE_ANYONECANPAY,
  };
  it.each<[string, Input, boolean]>([
    ['the seller signed first', sellerCoin, true],
    ['the seller has not signed yet', sellerCoin, false],
    ['a nested segwit seller signed first', nestedCoin, true],
    ['a nested segwit seller has not signed yet', nestedCoin, false],
  ])('is noted for a purchase, and no coin of the seller: %s', async (_, coin, isSold) => {
    const sale = [coin, paymentInput];
    serveCoins(sale);
    const tx = psbtOf(sale);
    if (isSold) tx.signIdx(foreignKey.privateKey, 0, [btc.SigHash.SINGLE_ANYONECANPAY]);
    openRequest({ inputs: sale, hex: bytesToHex(tx.toPSBT()), signAtIndex: [1] });
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([isSold ? 1 : 0, 1]);
    expect(notes()).toEqual({
      [coinOfRequest]: expect.objectContaining({
        notes: [expect.objectContaining({ outcome: 'unclear' })],
      }),
    });
  });

  it.each([
    ['the site is to send', false],
    ['the wallet is to send', true],
  ])('is told of again once the network has freed it: %s', async (_, broadcast) => {
    await signOnce({ inputs: [paymentInput, foreign(0)], signAtIndex: [0] });
    const start = Date.now();
    const later = vi.spyOn(Date, 'now');
    for (const minutes of [10, 11]) {
      later.mockReturnValue(start + minutes * 60_000 + 1_000);
      await askTouchedAmong(worker.connect, [coinOfRequest]);
    }
    later.mockRestore();
    expect(await askTouchedAmong(worker.connect, [coinOfRequest])).toEqual({
      held: new Map(),
      freed: new Set([coinOfRequest]),
    });
    openRequest({ inputs, hex: other, broadcast });
    const note = await screen.findByTestId(PsbtSelectors.PsbtCoinSignedBefore);
    expect(note.textContent).toBe(signedBefore);
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  });

  it('may be signed for again, and the dialog says so', async () => {
    await signOnce();
    openRequest({ inputs, hex: other });
    const note = await screen.findByTestId(PsbtSelectors.PsbtCoinSignedBefore);
    expect(note.textContent).toBe(signedBefore);
    await confirm();
    await signedPsbt();
  });

  it('is signed for again without a word in the same transaction', async () => {
    await signOnce();
    openRequest({ inputs });
    await confirm();
    await signedPsbt();
    expect(screen.queryByTestId(PsbtSelectors.PsbtCoinSignedBefore)).toBeNull();
  });

  it('is refused once the network knows that it is spent', async () => {
    await signOnce();
    spend.mockResolvedValue('unconfirmed');
    openRequest({ inputs, hex: other });
    await expectRefused(spentCoin);
  });

  it('is refused while the network does not answer, until it does', async () => {
    await signOnce();
    spend.mockRejectedValue(new Error('HTTP 503'));
    openRequest({ inputs, hex: other });
    await expectRefused(
      'The wallet could not check which coins are already spent, so nothing was signed.'
    );
    spend.mockResolvedValue('unspent');
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain));
    await confirm();
    await signedPsbt();
  });

  /** Opens a request the network says nothing about, and asks it again without an answer yet. */
  async function askAgain() {
    await signOnce();
    spend.mockRejectedValue(new Error('HTTP 503'));
    openRequest({ inputs, hex: other });
    await expectRefused(notKnown);
    const answer = Promise.withResolvers<CoinSpend>();
    spend.mockReset().mockReturnValue(answer.promise);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain));
    await waitFor(() => expect(spend).toHaveBeenCalledTimes(1));
    return answer;
  }

  it('stays refused while the network is asked again, and is asked for once', async () => {
    const answer = await askAgain();
    const button = screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain);
    await waitFor(() => expect(button).toHaveProperty('disabled', true));
    await expectRefused(notKnown);
    answer.resolve('unspent');
    await waitFor(() =>
      expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toBeNull()
    );
    expect(screen.getByTestId(PsbtSelectors.PsbtCoinSignedBefore).textContent).toBe(signedBefore);
    await confirm();
    await signedPsbt();
  });

  it.each<[CoinSpend, string]>([
    ['unconfirmed', spentCoin],
    ['confirmed', 'This coin has already been spent, so nothing was signed.'],
  ])(
    'is refused as spent as soon as the network says so after no answer: %s',
    async (spent, sentence) => {
      const answer = await askAgain();
      answer.resolve(spent);
      await waitFor(async () => expect(await refusalText()).toContain(sentence));
      await expectRefused(sentence);
      expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtReadAgain)).toBeNull();
    }
  );

  it('is refused as another coin at once, while the network has not said whether it is spent', async () => {
    await signOnce({ inputs: [ordinalsInput] });
    network[apis.mainnet] = {};
    spend.mockRejectedValue(new Error('HTTP 503'));
    // The signature fixes the coin, so that the request counts without an answer about it.
    const contradicted = [differing(ordinalsInput, { amount: 9_999n })];
    const to = [{ script: foreignSh.script, amount: 700n }];
    openRequest({
      inputs: contradicted,
      hex: bytesToHex(psbtOf(contradicted, to).toPSBT()),
    });
    await expectRefused(notKnown);
    spend.mockReset().mockReturnValue(Promise.withResolvers<CoinSpend>().promise);
    serveCoins([ordinalsInput]);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain));
    await waitFor(async () => expect(await refusalText()).toContain(differently));
    await expectRefused(differently);
  });

  it('waits for the answer under way, and does not go by the good one before it', async () => {
    await signOnce();
    network[apis.mainnet][txid] = 503;
    openRequest({ inputs, hex: other });
    await expectRefused(notChecked);
    const answer = Promise.withResolvers<CoinSpend>();
    spend.mockReset().mockReturnValue(answer.promise);
    serveCoins(inputs);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain));
    await waitFor(() =>
      expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toBeNull()
    );
    await waitFor(() => expect(descriptionOfConfirm()).toBe(checkingCoins));
    expect(confirmButton()).toHaveProperty('disabled', true);
    answer.resolve('unconfirmed');
    await expectRefused(spentCoin);
  });

  it('is refused without a box for the fee when it is spent and the fee is not checked', async () => {
    const both = [ordinalsInput, foreign(0)];
    await signOnce({ inputs: both });
    spend.mockResolvedValue('unconfirmed');
    network[apis.mainnet][foreignTxid] = 503;
    const hex = bytesToHex(psbtOf(both, [{ script: foreignSh.script, amount: 700n }]).toPSBT());
    openRequest({ inputs: both, hex });
    await expectRefused(spentCoin);
    expect(feeBox()).toBeNull();
  });

  it('is refused when the wallet is to send the second transaction itself', async () => {
    await signOnce();
    openRequest({ inputs, hex: other, broadcast: true });
    await expectRefused(
      'This coin may already be used by an earlier transaction, so nothing was signed. Try again in about 10 minutes.'
    );
  });

  it('is free after an ask, whose signature leaves the rest of the transaction open', async () => {
    const sighashType = btc.SigHash.SINGLE_ANYONECANPAY;
    const ask = [{ ...paymentInput, sighashType }];
    serveCoins(ask);
    openRequest({ inputs: ask, allowed: [sighashType] });
    await confirm();
    await signedPsbt();
    expect(notes()).toBeUndefined();
  });
});

describe('a coin of the wallet that another transaction spends, without a note of this wallet', () => {
  const waiting =
    'This coin is used by a transaction that is still waiting for a block, so nothing was signed. Try again once it is confirmed.';
  const alreadySpent = 'This coin has already been spent, so nothing was signed.';
  const spentNotChecked = 'The wallet could not check which coins are already spent.';
  const spentConsent =
    'I confirm although the wallet could not check which coins are already spent.';
  const inputs = [paymentInput];
  const elsewhere: CoinSpender = { txid: 'ef'.repeat(32), isConfirmed: false };
  /** The id the transaction of `coins` has once it is signed. */
  function ownTxid(coins: Input[]) {
    return listTransaction(psbtOf(coins).unsignedTx);
  }
  /** The network says this of every coin it is asked about. */
  function everyCoin(spender: CoinSpender | null) {
    return (_: string, outpoints: readonly string[]) =>
      Promise.resolve(new Map(outpoints.map(outpoint => [outpoint, spender])));
  }
  /** The network answers, and says nothing about the coins. */
  function noAnswer() {
    return Promise.resolve(new Map<string, CoinSpender | null>());
  }
  function spentBox() {
    return screen.queryByRole<HTMLInputElement>('checkbox', { name: spentConsent });
  }
  async function tickSpent() {
    fireEvent.click(await screen.findByRole('checkbox', { name: spentConsent }));
  }
  async function errorText() {
    return (await screen.findByTestId('error')).textContent;
  }
  describe.each([false, true])('sent by the wallet: %s', broadcast => {
    it.each([
      ['payment coin', paymentInput],
      ['coin with a cat', ordinalsInput],
    ])('is refused while that one waits: %s', async (_, input) => {
      if (input === ordinalsInput) mocks.scan.mockResolvedValue(hasAssets(assetDetails.cat));
      serveCoins([input]);
      spenders.mockImplementation(everyCoin(elsewhere));
      openRequest({ inputs: [input], broadcast });
      await expectRefused(waiting);
      expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtReadAgain)).toBeNull();
      expect(spentBox()).toBeNull();
    });

    it('is refused as spent once that one is in a block', async () => {
      serveCoins(inputs);
      spenders.mockImplementation(everyCoin({ ...elsewhere, isConfirmed: true }));
      openRequest({ inputs, broadcast });
      await expectRefused(alreadySpent);
      expect(await refusalText()).not.toContain('waiting');
    });
  });

  it('is signed for while nothing spends it, and asked about before Confirm and after it', async () => {
    serveCoins(inputs);
    openRequest({ inputs });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const question = [apis.mainnet, [`${txidNamed(txid)}:0`]];
    expect(spenders.mock.calls).toEqual([question]);
    expect(spentBox()).toBeNull();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
    expect(spenders.mock.calls).toEqual([question, question]);
  });

  it('is asked about in one question with the others, and a coin of others is not', async () => {
    const all = [paymentInput, foreign(1), ordinalsInput];
    serveCoins(all);
    openRequest({ inputs: all });
    await waitFor(() => expect(spenders).toHaveBeenCalledTimes(1));
    expect(spenders.mock.calls[0][1]).toEqual([`${txidNamed(txid)}:0`, `${txidNamed(txid)}:1`]);
  });

  it('is asked about at the server of the network the request is for', async () => {
    const coin = own(segwitPayment('testnet').script);
    serveCoins([coin], 'testnet');
    openRequest({ inputs: [coin], networkId: 'testnet' });
    await waitFor(() => expect(spenders).toHaveBeenCalled());
    expect(spenders.mock.calls.map(([url]) => url)).toEqual([apis.testnet]);
  });

  it.each([false, true])(
    'is signed for again in the very same transaction, in a block: %s',
    async isConfirmed => {
      serveCoins(inputs);
      spenders.mockImplementation(everyCoin({ txid: ownTxid(inputs), isConfirmed }));
      openRequest({ inputs });
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1]);
      expect(spenders).toHaveBeenCalledTimes(2);
    }
  );

  it('is refused when the network has another transaction than the one signed before', async () => {
    await signBefore({ inputs });
    spenders.mockImplementation(everyCoin(elsewhere));
    openRequest({ inputs });
    await expectRefused(waiting);
  });

  it('is not signed when it is spent between the window and Confirm', async () => {
    serveCoins(inputs);
    openRequest({ inputs });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    spenders.mockImplementation(everyCoin(elsewhere));
    fireEvent.click(confirmButton());
    expect(await errorText()).toContain(waiting);
    expectNoSignature();
  });

  it('is not signed with a descriptor when it is spent between the window and Confirm', async () => {
    const keyOnly = btc.p2wsh(btc.p2pk(segwitKey.publicKey));
    const coin = own(keyOnly.script, { witnessScript: keyOnly.witnessScript });
    serveCoins([coin]);
    const descriptor = `wsh(pk(${bytesToHex(segwitKey.publicKey)}))`;
    openRequest({ inputs: [coin], descriptor });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    spenders.mockImplementation(everyCoin(elsewhere));
    fireEvent.click(confirmButton());
    expect(await errorText()).toContain(waiting);
    expectNoSignature();
  });

  describe('when the wallet is silent after Confirm', () => {
    function pass(milliseconds: number) {
      return act(() => vi.advanceTimersByTimeAsync(milliseconds));
    }
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    /** Confirm of a request whose question gets no answer until the returned one is given. */
    async function confirmInSilence() {
      serveCoins(inputs);
      const page = openRequest({ inputs });
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      const late = Promise.withResolvers<Map<string, CoinSpender | null>>();
      spenders.mockReturnValueOnce(late.promise);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      vi.spyOn(AbortSignal, 'timeout').mockImplementation(limit => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), limit);
        return controller.signal;
      });
      fireEvent.click(confirmButton());
      await pass(14_999);
      expect(spenders).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('sign-psbt-deny-button')).toHaveProperty('disabled', true);
      expect(screen.queryByTestId('error')).toBeNull();
      await pass(1);
      vi.useRealTimers();
      return { late, page };
    }

    it('ends after 15 seconds, and a late answer signs nothing', async () => {
      const { late } = await confirmInSilence();
      expect(await errorText()).toContain(
        'The coins in this request could not be checked just now, so nothing was signed. Start the request again from the site.'
      );
      expectNoSignature();
      late.resolve(new Map([[`${txidNamed(txid)}:0`, null]]));
      await act(() => new Promise<void>(resolve => setTimeout(resolve)));
      expectNoSignature();
    });

    it('lets the site ask again, and that request is signed', async () => {
      const { page } = await confirmInSilence();
      await errorText();
      page.unmount();
      mocks.sendMessage.mockClear();
      vi.stubGlobal('chrome', chromeOf(13));
      await keepSiteRequest();
      openRequest({ inputs });
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1]);
    });

    it('lets the person cancel the request the site sends again', async () => {
      const { page } = await confirmInSilence();
      await errorText();
      page.unmount();
      mocks.sendMessage.mockClear();
      vi.stubGlobal('chrome', chromeOf(13));
      await keepSiteRequest();
      openRequest({ inputs });
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      const cancel = screen.getByTestId('sign-psbt-deny-button');
      expect(cancel).toHaveProperty('disabled', false);
      fireEvent.click(cancel);
      await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(1));
      expect(JSON.stringify(mocks.sendMessage.mock.calls)).toContain(
        'User rejected signing PSBT request'
      );
    });
  });

  it('is not signed when this wallet signed for it since the window was opened', async () => {
    serveCoins(inputs);
    openRequest({ inputs });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const { network, sentOn } = onBuiltIn(WalletDefaultNetworkConfigurationIds.mainnet);
    const builtInNote = { network, sentOn: [sentOn] };
    const earlier = 'cd'.repeat(32);
    const note = {
      id: 'try-1',
      txid: earlier,
      accountId: 'aabbccdd:0',
      at: Date.now(),
      outcome: 'unclear',
      line: 'try-1',
    };
    worker.session.set('cat21:spent-coins', {
      [`${txidNamed(txid)}:0`]: {
        ...builtInNote,
        notes: [note],
        answer: null,
        freedFrom: [],
      },
    });
    fireEvent.click(confirmButton());
    expect(await errorText()).toContain(
      'This coin may already be used by an earlier transaction, so nothing was signed.'
    );
    expectNoSignature();
  });

  describe('when the network does not say', () => {
    it('takes a tick', async () => {
      serveCoins(inputs);
      spenders.mockImplementation(noAnswer);
      openRequest({ inputs });
      await screen.findByText(spentNotChecked);
      await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
      expect(confirmButton()).toHaveProperty('disabled', true);
      expect(spentBox()?.checked).toBe(false);
      await tickSpent();
      // Without an answer after Confirm too: the person said so.
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1]);
      expect(spenders).toHaveBeenCalledTimes(2);
    });

    it('takes a tick as well when the question fails', async () => {
      serveCoins(inputs);
      spenders.mockRejectedValue(new Error('HTTP 503'));
      openRequest({ inputs });
      await tickSpent();
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1]);
    });

    it('is signed for with the tick when nothing spends it by then', async () => {
      serveCoins(inputs);
      spenders.mockImplementationOnce(noAnswer);
      openRequest({ inputs });
      await tickSpent();
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1]);
    });

    it('is not signed, tick or not, when it turns out to be spent after Confirm', async () => {
      serveCoins(inputs);
      spenders.mockImplementationOnce(noAnswer);
      openRequest({ inputs });
      await tickSpent();
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      spenders.mockImplementation(everyCoin({ ...elsewhere, isConfirmed: true }));
      fireEvent.click(confirmButton());
      expect(await errorText()).toContain(alreadySpent);
      expectNoSignature();
    });

    it('is not signed when only the question after Confirm has no answer', async () => {
      serveCoins(inputs);
      openRequest({ inputs });
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      spenders.mockImplementation(noAnswer);
      fireEvent.click(confirmButton());
      expect(await errorText()).toContain(
        'The coins in this request could not be checked just now, so nothing was signed. Start the request again from the site.'
      );
      expectNoSignature();
    });

    it('is asked about again on a press, which takes back the tick, and needs none then', async () => {
      serveCoins(inputs);
      spenders.mockImplementationOnce(noAnswer);
      openRequest({ inputs });
      await tickSpent();
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
      const answer = Promise.withResolvers<Map<string, CoinSpender | null>>();
      spenders.mockReturnValueOnce(answer.promise);
      fireEvent.click(screen.getByTestId(PsbtSelectors.PsbtAskSpentAgain));
      await waitFor(() => expect(spenders).toHaveBeenCalledTimes(2));
      expect(spentBox()?.checked).toBe(false);
      expect(confirmButton()).toHaveProperty('disabled', true);
      answer.resolve(new Map([[`${txidNamed(txid)}:0`, null]]));
      await waitFor(() => expect(spentBox()).toBeNull());
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1]);
    });

    it('is refused when asking again finds it spent', async () => {
      serveCoins(inputs);
      spenders.mockImplementationOnce(noAnswer);
      openRequest({ inputs });
      await screen.findByText(spentNotChecked);
      spenders.mockImplementation(everyCoin(elsewhere));
      fireEvent.click(screen.getByTestId(PsbtSelectors.PsbtAskSpentAgain));
      await expectRefused(waiting);
      expect(spentBox()).toBeNull();
    });

    it('has a tick of its own beside the one for the fee', async () => {
      serveCoins([ordinalsInput]);
      spenders.mockImplementation(noAnswer);
      const outputs = [{ script: foreignSh.script, amount: 700n }];
      openTyped({ inputs: [ordinalsInput, secondCoin], outputs, signAtIndex: [0] });
      await screen.findByText(spentNotChecked);
      const [first, second] = [spentBox(), feeBox()];
      if (!first || !second) throw new Error('A box is missing');
      fireEvent.click(first);
      expect(second.checked).toBe(false);
      await waitFor(() => expect(descriptionOfConfirm()).toBe(toTickAll));
      expect(confirmButton()).toHaveProperty('disabled', true);
    });

    it('is not offered a tick while another coin of the request is spent', async () => {
      const both = [paymentInput, ordinalsInput];
      serveCoins(both);
      spenders.mockImplementation((_, [first]) => Promise.resolve(new Map([[first, elsewhere]])));
      openRequest({ inputs: both });
      await expectRefused(waiting);
      expect(spentBox()).toBeNull();
    });
  });
});

describe('a request the wallet sends itself, after a transaction whose outcome is not known', () => {
  const inputs = [paymentInput];
  const alice = { script: btc.p2wpkh(foreignKey.publicKey).script, amount: 1_000n };
  const bob = { script: foreignSh.script, amount: 700n };
  const change = { script: segwitPayment().script, amount: 900n };

  /** The wallet sent a transaction to `alice`, with change; the connection broke. */
  async function sendToAlice() {
    const tx = psbtOf([{ ...paymentInput, txid: 'ef'.repeat(32) }], [alice, change]);
    tx.sign(segwitKey.privateKey);
    tx.finalize();
    const order = {
      rawTx: tx.hex,
      accountId: `${fingerprint}:0`,
      isAccountNamedByRequest: false,
      unlockId: null,
      walletId: 'this wallet',
      networkId: 'mainnet',
      isNetworkNamedBySite: false,
      replacedTxid: null,
    };
    await expect(sendOverPort(worker.connect, order)).rejects.toThrow();
  }
  function open(broadcast: boolean, outputs = [alice]) {
    serveCoins(inputs);
    const hex = bytesToHex(psbtOf(inputs, outputs).toPSBT());
    openRequest({ inputs, hex, broadcast });
  }
  function notice() {
    return screen.queryByTestId(SharedComponentsSelectors.EarlierTry)?.textContent ?? null;
  }

  it('is seen to its end again below a notice that comes later', async () => {
    const recordsChange = followSendRecords();
    open(true);
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(notice()).toBeNull();
    openWindow({ isInView: false });
    await sendToAlice();
    recordsChange();
    await waitFor(() =>
      expect(notice()).toBe(
        'The transaction may have been sent. Check your activity before you try again.'
      )
    );
    expect(confirmButton()).toHaveProperty('disabled', true);
    expect(descriptionOfConfirm()).toBe(toScroll);
    act(scrollToEnd);
    expect(confirmButton()).toHaveProperty('disabled', false);
  });

  it.each([
    ['an output pays the same recipient', true, [bob, alice], true],
    ['the site sends it', false, [alice], false],
    ['it pays somebody else', true, [bob], false],
    ['only the change goes to the same address', true, [bob, change], false],
  ])('%s: %s', async (_, broadcast, outputs, isSaid) => {
    await sendToAlice();
    open(broadcast, outputs);
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(notice()).toBe(
      isSaid
        ? 'The transaction may have been sent. Check your activity before you try again.'
        : null
    );
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  /** Questions about earlier transactions wait here: each is asked or cut by the case. */
  function holdQuestions() {
    const held: { ask(): void; cut(): void }[] = [];
    const { connect } = worker;
    Object.assign(chrome.runtime, {
      connect(info: { name: string }) {
        const port = connect(info);
        const ends: (() => void)[] = [];
        return {
          ...port,
          onDisconnect: { addListener: (listener: () => void) => ends.push(listener) },
          postMessage(message: unknown) {
            if (!JSON.stringify(message).includes('tries-to')) {
              port.postMessage(message);
              return;
            }
            held.push({
              ask: () => port.postMessage(message),
              cut: () => ends.forEach(end => end()),
            });
          },
        };
      },
    });
    return held;
  }

  it('is told that this could not be checked, also while it is asked again', async () => {
    const told = 'The wallet could not check whether an earlier transaction was sent.';
    const recordsChange = followSendRecords();
    const held = holdQuestions();
    open(true);
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => held[0].cut());
    await waitFor(() => expect(held).toHaveLength(2), { timeout: 3_000 });
    expect(notice()).toBeNull();
    act(() => held[1].cut());
    await waitFor(() => expect(notice()).toBe(told));
    expect(screen.queryByRole('checkbox')).toBeNull();
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));

    recordsChange();
    await waitFor(() => expect(held).toHaveLength(3));
    expect(notice()).toBe(told);
    expect(confirmButton()).toHaveProperty('disabled', false);
    expect(descriptionOfConfirm()).toBeNull();

    act(() => held[2].ask());
    await waitFor(() => expect(notice()).toBeNull());
  });

  it('is asked about once more when the connection was cut', async () => {
    await sendToAlice();
    const held = holdQuestions();
    open(true);
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => held[0].cut());
    await waitFor(() => expect(held).toHaveLength(2), { timeout: 3_000 });
    expect(notice()).toBeNull();
    expect(confirmButton()).toHaveProperty('disabled', true);
    expect(descriptionOfConfirm()).toBe(checkingCoins);
    act(() => held[1].ask());
    await waitFor(() =>
      expect(notice()).toBe(
        'The transaction may have been sent. Check your activity before you try again.'
      )
    );
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  });

  it('is not confirmed before that is known', async () => {
    const held = holdQuestions();
    open(true);
    await waitFor(() => expect(held).toHaveLength(1));
    await waitFor(() => expect(mocks.scan).toHaveBeenCalled());
    await act(() => new Promise(resolve => setTimeout(resolve, 100)));
    expect(confirmButton()).toHaveProperty('disabled', true);
    act(() => held.forEach(({ ask }) => ask()));
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  });
});

const sharedDescriptor = `wsh(multi(1,${bytesToHex(foreignKey.publicKey)},${segwitAccount.publicExtendedKey}/0/0))`;
const sharedCoin = own(policy.script);
const toShared = { script: policy.script, to: { script: foreignScript, amount: 2_000n } };

describe('the policy of a request whose coins are not known', () => {
  const heading = 'Amount leaving policy';
  const withoutData = { txid: foreignTxid, index: 0 };
  /** 1 000 sats, described by the coin itself. */
  const thousandOfPolicy = own(policy.script, {
    witnessUtxo: { script: policy.script, amount: 1_000n },
  });
  /** 5 000 sats, in the transaction they come from only. */
  const ofPolicyInParent = { ...withParent(sharedCoin), witnessUtxo: undefined };

  it.each<[string, string, Request]>([
    [
      'the only input has no data of its coin',
      signingPlanCopy.noCoinData,
      { inputs: [withoutData], descriptor: sharedDescriptor },
    ],
    [
      'an input beside the one of the policy has no data of its coin',
      signingPlanCopy.noCoinData,
      { inputs: [sharedCoin, withoutData], descriptor: sharedDescriptor },
    ],
    [
      'the descriptor is without our key, and an input has no data of its coin',
      signingPlanCopy.notInDescriptor,
      {
        inputs: [own(btc.p2wsh(btc.p2pk(foreignKey.publicKey)).script), withoutData],
        descriptor: `wsh(pk(${bytesToHex(foreignKey.publicKey)}))`,
      },
    ],
    [
      'the coin is described in two different ways',
      signingPlanCopy.describedTwice,
      {
        inputs: [],
        hex: handEncodedPsbt({ ...toShared, sent: amount, told: 9_999n, hasParent: true }).hex,
        descriptor: sharedDescriptor,
      },
    ],
    [
      'the coin of the policy is in its parent transaction only',
      signingPlanCopy.noOwnCoin,
      {
        inputs: [],
        hex: handEncodedPsbt({ ...toShared, sent: amount, told: null, hasParent: true }).hex,
        descriptor: sharedDescriptor,
      },
    ],
    [
      'two inputs spend the same coin of the policy',
      signingPlanCopy.sameCoinTwice,
      { inputs: [sharedCoin, sharedCoin], descriptor: sharedDescriptor },
    ],
    [
      'two inputs spend the same coin of the policy, one with its parent transaction only',
      signingPlanCopy.sameCoinTwice,
      {
        inputs: [ofPolicyInParent, { ...withParent(sharedCoin), nonWitnessUtxo: undefined }],
        descriptor: sharedDescriptor,
      },
    ],
  ])('is left out when %s, and the refusal stays', async (_, sentence, request) => {
    openRequest(request);
    await expectRefused(sentence);
    expect(screen.queryByText(heading)).toBeNull();
    expect(screen.queryByText('Policy descriptor')).toBeNull();
  });

  it('is left out when a coin of it names one transaction and carries another', async () => {
    serveCoins([sharedCoin]);
    // Without signatures the library does not compare its hash with the txid.
    const parent = new btc.Transaction();
    parent.addInput({ txid: 'ee'.repeat(32), index: 0 });
    parent.addOutput({ script: policy.script, amount });
    const other = { ...withoutData, nonWitnessUtxo: parent.toBytes(true, false) };
    const hex = bytesToHex(psbtOf([sharedCoin, other], [back]).toPSBT());
    openRequest({ inputs: [], hex, descriptor: sharedDescriptor });
    await expectRefused(signingPlanCopy.describedTwice);
    expect(screen.queryByText(heading)).toBeNull();
    expect(screen.queryByText('Policy descriptor')).toBeNull();
  });

  it.each<[string, Input[], number[]]>([
    ['first', [thousandOfPolicy, ofPolicyInParent], [1, 0]],
    ['last', [ofPolicyInParent, thousandOfPolicy], [0, 1]],
  ])('has every coin of it in its amount, the one we sign %s', async (_, inputs, signed) => {
    serveCoins([thousandOfPolicy]);
    const hex = bytesToHex(psbtOf(inputs, [{ script: policy.script, amount }]).toPSBT());
    openRequest({ inputs: [], hex, descriptor: sharedDescriptor });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const section = screen.getByText(heading).parentElement;
    expect(section?.textContent?.replaceAll('\u00a0', ' ')).toBe(`${heading}Total1 000 sats`);
    expect(feeSection()[0]).toMatch(/^Transaction fee1\s000\ssats/u);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual(signed);
  });

  it('is there, with its amounts, when every coin is known', async () => {
    serveCoins([sharedCoin]);
    const hex = bytesToHex(psbtOf([sharedCoin], [back]).toPSBT());
    openRequest({ inputs: [], hex, descriptor: sharedDescriptor });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const section = screen.getByText(heading).parentElement;
    expect(section?.textContent?.replaceAll('\u00a0', ' ')).toBe(`${heading}Total5 000 sats`);
  });
});

/** Every amount the window names with its inputs and outputs unfolded, `NaN` included. */
function amountsWithDetails() {
  fireEvent.click(screen.getAllByText('See details')[0]);
  const amounts = document.body.textContent?.match(/(?:\d[\d.\u00a0]*|NaN)\s(?:BTC|sats)/gu) ?? [];
  return amounts.map(text => text.replaceAll('\u00a0', ' '));
}

it('names no amount of an input without data of its coin, and not 0 either', async () => {
  openRequest({ inputs: [{ txid: foreignTxid, index: 0 }] });
  await expectRefused(signingPlanCopy.noCoinData);
  expect(amountsWithDetails()).toEqual(['1 000 sats']);
});

describe('a parent transaction without the output the input names, and no other data', () => {
  it.each([
    ['', ownScript, undefined],
    [' with a descriptor', policy.script, sharedDescriptor],
  ])('refuses the request%s, and names no amount of that input', async (_, script, descriptor) => {
    const { hex } = handEncodedPsbt({
      ...toShared,
      script,
      sent: amount,
      told: null,
      hasParent: true,
      index: 7,
    });
    openRequest({ inputs: [], hex, descriptor });
    await expectRefused(signingPlanCopy.noCoinData);
    expect(amountsWithDetails()).toEqual(['2 000 sats']);
  });
});

/** The part of the window about the fee, as it is read; none is an empty list. */
function feeSection() {
  return screen
    .queryAllByText('Transaction fee')
    .map(heading => heading.parentElement?.parentElement?.textContent?.replaceAll('\u00a0', ' '));
}
const paysTooMuch = 'This request pays out more than its coins hold, so nothing was signed.';
/** The kinds of signature that fix every input, so that no coin can be added. */
const fixingInputs: [string, btc.SigHash | undefined][] = [
  ['no named type', undefined],
  ['ALL', ALL],
  ['SINGLE', SINGLE],
];
const ownCoins: [string, Input][] = [
  ['payment coin', paymentInput],
  ['ordinals coin', ordinalsInput],
];
/** Two coins of 5 000 sats, one of them ours, and an output above both. */
const oneSatMore = [{ ...away, amount: 10_001n }];

describe.each(ownCoins)('outputs above the inputs, with a %s signed', (_, coin) => {
  it.each(fixingInputs)('are refused by one sat: %s', async (_name, sighashType) => {
    const inputs = [{ ...coin, sighashType }, foreign(0)];
    serveCoins(inputs);
    openTyped({ inputs, outputs: oneSatMore });
    await expectRefused(paysTooMuch);
    expect(document.body.textContent).not.toMatch(/(?<![\d.\s])0(?:\.0+)?\s(?:BTC|sats)/u);
  });

  it.each(fixingInputs)('are signed when they are as high: %s', async (_name, sighashType) => {
    const inputs = [{ ...coin, sighashType }, foreign(0)];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [{ ...away, amount: 10_000n }] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const [fee] = feeSection();
    expect(fee).toMatch(/^Transaction fee0\ssats/u);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  it.each([
    ['ALL with ANYONECANPAY', ALL_ANYONECANPAY],
    ['SINGLE with ANYONECANPAY, as for a sale above the value of the coin', SINGLE_ANYONECANPAY],
  ])('are signed with no figure for the fee: %s', async (_name, sighashType) => {
    const inputs = [{ ...coin, sighashType }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [{ script: ownScript, amount: 92_000n }] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(feeSection()).toEqual([`Transaction fee${feeCanChange[0]}`]);
    expect(document.body.textContent).not.toMatch(/(?<![\d.\s])0(?:\.0+)?\s(?:BTC|sats)/u);
    await confirm();
    expect(signedTypes(await signedPsbt(), 0)).toEqual([sighashType]);
  });
});

describe('outputs above the inputs', () => {
  it.each([
    ['ALL', 'ALL with ANYONECANPAY', ALL, ALL_ANYONECANPAY],
    ['SINGLE with ANYONECANPAY', 'SINGLE', SINGLE_ANYONECANPAY, SINGLE],
  ])('are refused with two signatures of ours, %s and %s', async (...row) => {
    const [, , first, second] = row;
    const inputs = [
      { ...paymentInput, sighashType: first },
      { ...ordinalsInput, sighashType: second },
    ];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, ...oneSatMore] });
    await expectRefused(paysTooMuch);
  });

  it('are signed with two signatures of ours that both have ANYONECANPAY', async () => {
    const inputs = [
      { ...paymentInput, sighashType: ALL_ANYONECANPAY },
      { ...ordinalsInput, sighashType: SINGLE_ANYONECANPAY },
    ];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, ...oneSatMore] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(feeSection()).toEqual([`Transaction fee${feeCanChange[0]}`]);
    await confirm();
    const tx = await signedPsbt();
    expect([...signedTypes(tx, 0), ...signedTypes(tx, 1)]).toEqual([
      ALL_ANYONECANPAY,
      SINGLE_ANYONECANPAY,
    ]);
  });

  it('are signed with ANYONECANPAY when an earlier signature of ours fixes every coin', async () => {
    const inputs = [paymentInput, { ...ordinalsInput, sighashType: ALL_ANYONECANPAY }];
    serveCoins(inputs);
    const before = psbtOf(inputs, [back, ...oneSatMore]);
    before.signIdx(segwitKey.privateKey, 0);
    openRequest({ inputs, hex: bytesToHex(before.toPSBT()), allowed: everyType });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(feeSection()).toEqual([`Transaction fee${feeCanChange[0]}`]);
    await confirm();
    const tx = await signedPsbt();
    expect([signedTypes(tx, 0), signedTypes(tx, 1)]).toEqual([[ALL], [ALL_ANYONECANPAY]]);
  });

  it('are refused for a coin the network does not have, and its parent transaction proves', async () => {
    const inputs = [withParent(paymentInput)];
    openTyped({ inputs, outputs: oneSatMore });
    await expectRefused(paysTooMuch);
  });

  it('are refused with a descriptor', async () => {
    serveCoins([sharedCoin]);
    const hex = bytesToHex(psbtOf([sharedCoin], oneSatMore).toPSBT());
    openRequest({ inputs: [], hex, descriptor: sharedDescriptor });
    await expectRefused(paysTooMuch);
  });

  it.each([
    ['', false],
    [' and to send', true],
  ])('are not signed in a request to sign%s, and the site hears so', async (_, broadcast) => {
    const inputs = [paymentInput];
    serveCoins(inputs);
    const hex = bytesToHex(psbtOf(inputs, oneSatMore).toPSBT());
    openRequest({ inputs, hex, broadcast });
    await expectRefused(paysTooMuch);
    fireEvent.click(screen.getByTestId('sign-psbt-deny-button'));
    await waitFor(expectNoSignature);
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });

  it('are not sent when the wallet is to send them, whatever the signature leaves open', async () => {
    const inputs = [{ ...paymentInput, sighashType: ALL_ANYONECANPAY }];
    serveCoins(inputs);
    const hex = bytesToHex(psbtOf(inputs, oneSatMore).toPSBT());
    openRequest({ inputs, hex, broadcast: true, allowed: [ALL_ANYONECANPAY] });
    await confirm();
    const error = await screen.findByTestId('error');
    expect(error.textContent).toContain('Outputs spends more than inputs amount');
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });

  it('go back to the site as they came when nothing is left to sign, with nothing about a fee', async () => {
    const inputs = [paymentInput];
    serveCoins(inputs);
    const before = psbtOf(inputs, oneSatMore);
    before.signIdx(segwitKey.privateKey, 0);
    openRequest({ inputs, hex: bytesToHex(before.toPSBT()) });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(feeSection()).toEqual([]);
    await confirm();
    expect((await signedPsbt()).getInput(0).partialSig).toEqual(before.getInput(0).partialSig);
  });

  // What the request says of a coin (`witnessUtxo`) does not prove it.
  it('are signed after the tick for the fee while nobody knows a coin of others', async () => {
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput, foreign(0)], outputs: oneSatMore });
    await tickFee();
    const [fee, ...others] = feeSection();
    expect(fee).toContain(feeUnknown);
    expect(fee).not.toMatch(/\d\s*(?:BTC|sats?)\b/u);
    expect(others).toEqual([]);
    expect(textOf(SendCryptoAssetSelectors.PsbtFeeNamed)).toEqual([]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });

  describe('are refused for the other reason when there is one', () => {
    it('of the kind of signature', async () => {
      const inputs = [{ ...paymentInput, sighashType: btc.SigHash.NONE }];
      serveCoins(inputs);
      const hex = bytesToHex(psbtOf(inputs, oneSatMore).toPSBT());
      openRequest({ inputs, hex, allowed: [btc.SigHash.NONE] });
      await expectRefused(signingPlanCopy.noFixedOutput);
    });

    it('of a coin the network contradicts', async () => {
      serveCoins([paymentInput]);
      const inputs = [differing(paymentInput, { amount: 9_999n })];
      openTyped({ inputs, outputs: oneSatMore });
      await expectRefused(differently);
    });

    it('of a coin that is spent', async () => {
      serveCoins([paymentInput]);
      spenders.mockImplementation((_, outpoints) =>
        Promise.resolve(
          new Map(outpoints.map(spent => [spent, { txid: 'ef'.repeat(32), isConfirmed: true }]))
        )
      );
      openTyped({ inputs: [paymentInput], outputs: oneSatMore });
      const spent = 'This coin has already been spent, so nothing was signed.';
      await waitFor(async () => expect(await refusalText()).toContain(spent));
      expect(await refusalText()).not.toContain(paysTooMuch);
      await expectRefused(spent);
    });
  });
});

describe('every amount of the window has the unit of its size', () => {
  const name = 'Inscription abababab…abababi0';
  const inscribed = hasAssets(assetDetails.inscription);
  const nbsp = '\u00a0';
  /** The text of the box, with the no-break spaces it has. */
  function statements() {
    return screen
      .getAllByTestId('cat21-asset-consent-statement')
      .map(statement => statement.textContent);
  }
  function feeRow() {
    return screen.getByText('Transaction fee').parentElement?.textContent;
  }
  /** Unfolds the inputs and outputs, and gives the amount of each. */
  function amountsOfInputsAndOutputs() {
    const title = screen.getByText('Inputs and Outputs');
    const section = title.parentElement?.parentElement;
    if (!section) throw new Error('The list has no section');
    fireEvent.click(within(section).getByText('See details'));
    return [...section.querySelectorAll('span')]
      .filter(span => span.childElementCount === 0)
      .map(span => (span.textContent ?? '').replaceAll(nbsp, ' '))
      .filter(text => /\d (?:sats|BTC)/u.test(text));
  }
  /** One of our coins with something on it goes to somebody else, who adds a coin and pays us. */
  async function openSale(networkId?: string) {
    const inputs = [ordinalsInput, foreign(0)];
    const mode = networkId === 'testnet' || networkId === 'signet' ? networkId : 'mainnet';
    mocks.scan.mockImplementation((outpoint: string) =>
      Promise.resolve(outpoint === `${txidNamed(txid)}:1` ? inscribed : cleanScan)
    );
    serveCoins(inputs, mode);
    const outputs = [
      { script: foreignScript, amount },
      { script: ownScript, amount: 4_000n },
    ];
    const hex = bytesToHex(psbtOf(inputs, outputs).toPSBT());
    openRequest({ inputs, hex, networkId });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    return shortenIdentifier(addressOf(foreignScript, mode));
  }

  it('in sats when it is small, with its value in dollars, on its lines and in its sentences', async () => {
    knowPrice(59_273);
    const taker = await openSale();
    expect(textOf(SendCryptoAssetSelectors.PsbtTransfer)[0]).toContain(
      'Bitcoin5 000 sats ($2.96)bc1p'
    );
    expect(textOf(SendCryptoAssetSelectors.PsbtReceive)[0]).toContain(
      'Bitcoin4 000 sats ($2.37)bc1q'
    );
    expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)[0]).toContain(
      'You get 4 000 sats ($2.37).'
    );
    expect(statements()).toEqual([
      `I give away ${name} and the 5${nbsp}000${nbsp}sats ($2.96) it sits on to ${taker} for 4${nbsp}000${nbsp}sats ($2.37).`,
    ]);
    expect(feeRow()).toBe(`Transaction fee1${nbsp}000${nbsp}sats ($0.59)`);
    expect(amountsOfInputsAndOutputs()).toEqual([
      '5 000 sats ($2.96)',
      '5 000 sats ($2.96)',
      '5 000 sats ($2.96)',
      '4 000 sats ($2.37)',
    ]);
  });

  it('stands in sats alone without a price', async () => {
    const taker = await openSale();
    expect(statements()).toEqual([
      `I give away ${name} and the 5${nbsp}000${nbsp}sats it sits on to ${taker} for 4${nbsp}000${nbsp}sats.`,
    ]);
    expect(feeRow()).toBe(`Transaction fee1${nbsp}000${nbsp}sats`);
    expect(document.body.textContent).not.toContain('$');
  });

  it.each(['testnet', 'signet'])('stands in sats alone on %s, with a price too', async network => {
    knowPrice(59_273);
    const taker = await openSale(network);
    expect(statements()).toEqual([
      `I give away whatever is on this coin and the 5${nbsp}000${nbsp}sats it sits on to ${taker} for 4${nbsp}000${nbsp}sats.`,
    ]);
    expect(feeRow()).toBe(`Transaction fee1${nbsp}000${nbsp}sats`);
    expect(document.body.textContent).not.toContain('$');
  });

  it('stands in sats in the sentence for several things on a coin', async () => {
    knowPrice(59_273);
    const ids = [0, 1].map(index => `${'ab'.repeat(32)}i${index}`);
    const names = ids.map(id => `Inscription ${shortenIdentifier(id)}`).join(' and ');
    mocks.scan.mockResolvedValue(hasAssets({ ...assetDetails.inscription, inscriptionIds: ids }));
    serveCoins([ordinalsInput]);
    openTyped({ inputs: [ordinalsInput], outputs: [{ script: foreignScript, amount }] });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    const taker = shortenIdentifier(addressOf(foreignScript, 'mainnet'));
    expect(statements()).toEqual([
      `I give away ${names} and the 5${nbsp}000${nbsp}sats ($2.96) they sit on to ${taker}.`,
    ]);
  });

  /** One coin with an inscription goes to somebody else, whose own coin pays us `price`. */
  async function openSaleFor(coin: bigint, price: bigint) {
    knowPrice(60_000);
    const { script } = taprootPayment();
    const input = own(script, { index: 1, witnessUtxo: { script, amount: coin } });
    const buyer = { ...foreign(0), witnessUtxo: { script: foreignScript, amount: price + 1_000n } };
    mocks.scan.mockImplementation((outpoint: string) =>
      Promise.resolve(outpoint === `${txidNamed(txid)}:1` ? inscribed : cleanScan)
    );
    serveCoins([input, buyer]);
    const outputs = [
      { script: foreignScript, amount: coin },
      { script: ownScript, amount: price },
    ];
    openRequest({ inputs: [], hex: bytesToHex(psbtOf([input, buyer], outputs).toPSBT()) });
    await waitFor(() => expect(descriptionOfConfirm()).toBe(toTick));
    return shortenIdentifier(addressOf(foreignScript, 'mainnet'));
  }

  it.each<[bigint, string, bigint, string]>([
    [999_999n, '999 999 sats ($600.00)', 1_000_000n, '0.01000000 BTC ($600.00)'],
    [1_000_000n, '0.01000000 BTC ($600.00)', 999_999n, '999 999 sats ($600.00)'],
    [5_000n, '5 000 sats ($3.00)', 468_402_609n, '4.68402609 BTC ($281,041.57)'],
  ])('a coin of %s sats is %s beside a price of %s sats, which is %s', async (...sale) => {
    const [coin, coinText, price, priceText] = sale;
    const taker = await openSaleFor(coin, price);
    expect(statements().map(text => text?.replaceAll(nbsp, ' '))).toEqual([
      `I give away ${name} and the ${coinText} it sits on to ${taker} for ${priceText}.`,
    ]);
    const [transfer] = textOf(SendCryptoAssetSelectors.PsbtTransfer);
    const [receive] = textOf(SendCryptoAssetSelectors.PsbtReceive);
    expect(transfer).toContain(`Bitcoin${coinText}bc1p`);
    expect(receive).toContain(`Bitcoin${priceText}bc1q`);
  });

  it('keeps every digit above 2^53', async () => {
    // Only the request says what the coin holds.
    const [script, value] = [taprootPayment().script, 2n ** 53n + 1n];
    const input = own(script, { index: 1, witnessUtxo: { script, amount: value } });
    openTyped({ inputs: [input], outputs: [{ script: foreignScript, amount: value }] });
    await screen.findByRole('checkbox', { name: feeConsent });
    const text = '90 071 992.54740993 BTC';
    expect(textOf(SendCryptoAssetSelectors.PsbtTransfer)[0]).toContain(`Bitcoin${text}bc1p`);
    expect(amountsOfInputsAndOutputs()).toEqual([text, text]);
  });

  it('keeps every digit of a fee above 2^53', async () => {
    const { script } = taprootPayment();
    const inputs = [1, 2].map(index =>
      own(script, { index, witnessUtxo: { script, amount: 2n ** 53n - 1n } })
    );
    serveCoins(inputs);
    openTyped({ inputs, outputs: [{ script: ownScript, amount: 1_001n }] });
    await waitFor(() =>
      expect(feeRow()?.replaceAll(nbsp, ' ')).toBe('Transaction fee180 143 985.09480981 BTC')
    );
  });

  it('reach the page after sending with every digit above 2^53', async () => {
    const { script } = taprootPayment();
    const [one, other] = [2n ** 53n - 1n, 2n ** 53n - 2n];
    const inputs = [one, other].map((value, index) =>
      own(script, { index, witnessUtxo: { script, amount: value } })
    );
    serveCoins(inputs);
    const paid = [{ script: foreignScript, amount: one + other }];
    openRequest({ inputs, hex: bytesToHex(psbtOf(inputs, paid).toPSBT()), broadcast: true });
    mocks.broadcast.mockImplementationOnce((args: { onSuccess(txid: string): Promise<void> }) =>
      args.onSuccess(txid)
    );
    await confirm();
    const page = await screen.findByTestId('error');
    expect(JSON.parse(page.textContent ?? '')).toMatchObject({
      txValue: '180 143 985.09481981 BTC'.replaceAll(' ', nbsp),
      sendingValue: '180 143 985.09481981 BTC'.replaceAll(' ', nbsp),
      fee: `0${nbsp}sats`,
    });
  });

  const single = { ...paymentInput, sighashType: SINGLE_ANYONECANPAY };
  const rich = own(taprootPayment().script, {
    index: 1,
    witnessUtxo: { script: taprootPayment().script, amount: 65_000n },
  });
  const descriptor = `wsh(multi(1,${bytesToHex(foreignKey.publicKey)},${segwitAccount.publicExtendedKey}/0/0))`;
  it.each<[string, Omit<Signing, 'outputs'>, Partial<Request>, string]>([
    ['a fixed transaction', { inputs: [paymentInput] }, {}, 'Transaction fee2 000 sats ($1.19)'],
    [
      'one protected output',
      { inputs: [single] },
      {},
      'Only this output is protected: 2 000 sats ($1.19) to ',
    ],
    [
      'a protected output per card',
      { inputs: [single, { ...ordinalsInput, sighashType: SINGLE_ANYONECANPAY }] },
      {},
      'Protected output: 2 000 sats ($1.19) to ',
    ],
    [
      'a coin with its own rules',
      { inputs: [policyInput] },
      {},
      'You also sign for 5 000 sats ($2.96) held at ',
    ],
    [
      'such a coin that is left out',
      { inputs: [paymentInput, { ...policyInput, txid: foreignTxid }], signAtIndex: [0] },
      {},
      'This transaction also spends 5 000 sats ($2.96) held at ',
    ],
    [
      'a very high fee',
      { inputs: [rich] },
      {},
      'The fee is very high: 62 000 sats ($36.75). The current fee rate could not be read.',
    ],
    [
      'a policy, what leaves it',
      { inputs: [policyInput] },
      { descriptor },
      'Amount leaving policyTotal5 000 sats ($2.96)',
    ],
    ['a policy, who is paid', { inputs: [policyInput] }, { descriptor }, '2 000 sats ($1.19)'],
  ])('is never in BTC: %s', async (_, { inputs, signAtIndex }, more, text) => {
    knowPrice(59_273);
    mocks.feeRates.mockRejectedValue(new Error('no answer'));
    serveCoins(inputs);
    const hex = bytesToHex(psbtOf(inputs, [back, away]).toPSBT());
    openRequest({ inputs, hex, signAtIndex, allowed: everyType, ...more });
    await waitFor(() => expect(document.body.textContent?.replaceAll(nbsp, ' ')).toContain(text));
    expect(amountsOfInputsAndOutputs()).not.toEqual([]);
    expect(document.body.textContent).not.toMatch(/BTC/u);
  });

  it('is never in BTC: a fee only the request names', async () => {
    knowPrice(59_273);
    openTyped({ inputs: [ordinalsInput], outputs: [away] });
    await screen.findByRole('checkbox', { name: feeConsent });
    expect(textOf(SendCryptoAssetSelectors.PsbtFeeNamed)).toEqual([
      'Fee according to the request: 4 000 sats ($2.37)',
    ]);
    expect(document.body.textContent).not.toMatch(/BTC/u);
  });
});
