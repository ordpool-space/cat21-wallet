// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { Route, Routes, useLocation } from 'react-router';

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import * as btc from '@scure/btc-signer';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import {
  type EsploraAnswer,
  type EsploraOutput,
  esploraTransaction,
  esploraTxFetch,
} from '@tests/unit/esplora-tx-fetch';
import {
  foreignKey,
  psbtOf,
  secondAccountKeys,
  segwitAccount,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
  walletWrapper,
} from '@tests/unit/psbt-signing-wallet';
import { requestWindow } from '@tests/unit/request-window';
import { openWindow, scrollToEnd } from '@tests/unit/scrolled-window';
import { createUnsecuredToken } from 'jsontokens';
import { type UtxoClassification } from 'ordpool-sdk/core';

import { getPsbtTxInputs } from '@leather.io/bitcoin';
import {
  BITCOIN_API_BASE_URL_SIGNET,
  BITCOIN_API_BASE_URL_TESTNET3,
  type BitcoinNetworkModes,
} from '@leather.io/models';
import { truncateMiddle } from '@leather.io/utils';

import { keepRequest, requestKeyParam } from '@shared/messaging/answer-on-window-close';

import {
  assetDetails,
  cleanScan,
  hasAssets,
} from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import { PsbtRequest } from '@app/pages/psbt-request/psbt-request';
import { RpcSignPsbt } from '@app/pages/rpc-sign-psbt/rpc-sign-psbt';

/**
 * A site's request to sign a PSBT through the real page, the real signer and a
 * real account key, on both ways in: the signPsbt request and the legacy popup.
 * The bitcoin API is answered at `fetch`, the content scan at its own boundary.
 */

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams(),
  sendMessage: vi.fn(),
  broadcast: vi.fn(),
  scan: vi.fn(),
  highestUsedIndices: vi.fn(),
}));
// No scan ran yet: the wallet knows its addresses from its keys alone.
vi.mock('@leather.io/services', async importOriginal => ({
  ...(await importOriginal<object>()),
  getAddressScanService: () => ({ highestUsedIndices: mocks.highestUsedIndices }),
}));
vi.mock('@app/common/initial-search-params', () => ({
  get initialSearchParams() {
    return mocks.params;
  },
}));
vi.mock('@app/features/plain-send-coins/classify-coin', () => ({ classifyOutpointAt: mocks.scan }));
vi.mock('@app/features/container/headers/popup.header', () => ({ PopupHeader: () => null }));
vi.mock('@app/features/legacy-request-callout/legacy-request-callout', () => ({
  LegacyRequestCallout: () => null,
}));
vi.mock('@app/query/common/compliance-checker/compliance-checker.query', () => ({
  useBreakOnNonCompliantEntity: () => undefined,
}));
vi.mock('@app/routes/hooks/use-on-tab-closed', () => ({ useOnOriginTabClose: () => undefined }));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => undefined,
  useCalculateBitcoinFiatValue: () => () => undefined,
}));
vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBitcoinBroadcastTransaction: () => ({ broadcastTx: mocks.broadcast, isBroadcasting: false }),
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ refetchUtxos: vi.fn() }),
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@shared/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  closeWindow: () => undefined,
}));

const differently =
  'This request describes a coin differently than the network does, so nothing was signed.';
const inTwoWays = 'This request describes a coin in two different ways, so nothing was signed.';
const notChecked =
  'The coins in this request could not be checked, so nothing was signed. Try again in a moment.';
const feeUnknown =
  'The fee could not be checked, because this transaction spends a coin that the network does not know yet.';

const txid = 'ab'.repeat(32);
const foreignTxid = 'cd'.repeat(32);
const apis = {
  mainnet: 'https://api.ordpool.space/api',
  testnet: BITCOIN_API_BASE_URL_TESTNET3,
  signet: BITCOIN_API_BASE_URL_SIGNET,
};

type Input = Parameters<btc.Transaction['addInput']>[0];
const amount = 5_000n;

function own(script: Uint8Array, extra: Input = {}): Input {
  return { txid, index: 0, witnessUtxo: { script, amount }, ...extra };
}
function foreign(index: number): Input {
  const { script } = btc.p2wpkh(foreignKey.publicKey);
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
  const { script } = input.witnessUtxo;
  return {
    scriptpubkey: bytesToHex(script),
    scriptpubkey_address: addressOf(script, mode),
    value: Number(amount),
  };
}

const network: Record<string, Record<string, EsploraAnswer>> = {};
/** The bitcoin API of `mode` holds the coins of these inputs, as the inputs give them. */
function serveCoins(inputs: Input[], mode: keyof typeof apis = 'mainnet') {
  const answers: Record<string, EsploraOutput[]> = {};
  for (const input of inputs) {
    const outputs = (answers[String(input.txid)] ??= []);
    outputs[input.index ?? 0] = outputOf(input, mode);
  }
  network[apis[mode]] = answers;
}
let api: ReturnType<typeof esploraTxFetch>;

type WayIn = 'signPsbt' | 'legacy';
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
  return <output data-testid="error">{JSON.stringify(state)}</output>;
}

const requestKey = 'request-key';

function openRequest(wayIn: WayIn, request: Request) {
  const { inputs, networkId, signAtIndex, descriptor, broadcast } = request;
  const hex = request.hex ?? bytesToHex(psbtOf(inputs).toPSBT());
  mocks.params = new URLSearchParams({
    origin: 'https://site.example',
    tabId: '7',
    documentId: 'DOC',
    ...(networkId ? { network: networkId } : {}),
  });
  if (wayIn === 'signPsbt') {
    mocks.params.set('requestId', 'request');
    mocks.params.set(requestKeyParam, requestKey);
    mocks.params.set('hex', hex);
    if (descriptor) mocks.params.set('descriptor', descriptor);
    request.allowed?.forEach(type => mocks.params.append('allowedSighash', String(type)));
    if (broadcast) mocks.params.set('broadcast', 'true');
    signAtIndex?.forEach(index => mocks.params.append('signAtIndex', String(index)));
  } else {
    mocks.params.set('request', createUnsecuredToken({ hex, signAtIndex: signAtIndex ?? [] }));
  }
  const Wrapper = walletWrapper();
  return render(
    <Wrapper>
      <RadixTooltip.Provider>
        <Routes>
          <Route path="/" element={wayIn === 'signPsbt' ? <RpcSignPsbt /> : <PsbtRequest />} />
          <Route path="*" element={<LocationState />} />
        </Routes>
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
/** After Confirm signed nothing: a signPsbt has the wallet's refusal, the legacy popup no answer yet. */
function expectNoSignature(wayIn: WayIn) {
  const refusal = {
    jsonrpc: '2.0',
    id: 'request',
    error: { code: -32600, message: 'The wallet did not sign this request.' },
  };
  expect(mocks.sendMessage.mock.calls).toEqual(
    wayIn === 'signPsbt' ? [[7, refusal, { documentId: 'DOC' }]] : []
  );
}
function namedCoins() {
  const section = screen.queryByTestId(SendCryptoAssetSelectors.PsbtSignedInputContent);
  return [...(section?.querySelectorAll('[title*=":"]') ?? [])].map(node =>
    node.getAttribute('title')
  );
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
  vi.stubGlobal('chrome', {
    ...requestWindow().chrome,
    tabs: { sendMessage: mocks.sendMessage },
  });
  mocks.sendMessage.mockReset();
  mocks.broadcast.mockReset();
  mocks.scan.mockReset();
  mocks.highestUsedIndices.mockReturnValue({ receive: -1, change: -1 });
  mocks.scan.mockResolvedValue(cleanScan);
  await keepSiteRequest();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each<WayIn>(['signPsbt', 'legacy'])('a request through %s', wayIn => {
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
    openRequest(wayIn, { inputs });
    expect(namedCoins()).toEqual([`${txid}:0`]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([0, 1, 0]);
  });

  it('leaves a foreign taproot input as it came', async () => {
    const script = btc.p2tr(foreignKey.publicKey.slice(1)).script;
    const inputs = [paymentInput, { ...foreign(0), witnessUtxo: { script, amount } }];
    serveCoins(inputs);
    openRequest(wayIn, { inputs });
    await confirm();
    const tx = await signedPsbt();
    expect(signatures(tx)).toEqual([1, 0]);
    expect(tx.getInput(1).tapInternalKey).toBeUndefined();
  });

  it('refuses an index the site named that the account has no key for', async () => {
    const inputs = [paymentInput, foreign(0)];
    serveCoins(inputs);
    openRequest(wayIn, { inputs, signAtIndex: [0, 1] });
    const refusal = await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    expect(refusal.textContent).toContain('This account has no key for input 2');
    expect(confirmButton()).toHaveProperty('disabled', true);
  });

  it('signs only the index the site named', async () => {
    network[apis.mainnet] = { [txid]: [outputOf(paymentInput), outputOf(paymentInput)] };
    openRequest(wayIn, {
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
    openRequest(wayIn, { inputs: [paymentInput], networkId });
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

  it('signs a testnet coin the testnet has, and shows the network', async () => {
    network[apis.testnet] = { [txid]: [outputOf(paymentInput, 'testnet')] };
    openRequest(wayIn, { inputs: [paymentInput], networkId: 'testnet' });
    expect(screen.getByTestId(SendCryptoAssetSelectors.PsbtNetwork).textContent).toBe(
      'Network: Testnet3'
    );
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('shows no network line on mainnet', async () => {
    network[apis.mainnet] = { [txid]: [outputOf(paymentInput)] };
    openRequest(wayIn, { inputs: [paymentInput] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtNetwork)).toBeNull();
  });

  it('refuses a mainnet coin whose amount differs from the network', async () => {
    network[apis.mainnet] = { [txid]: [{ ...outputOf(paymentInput), value: 9_999 }] };
    openRequest(wayIn, { inputs: [paymentInput] });
    const refusal = await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    expect(refusal.textContent).toContain(differently);
    expect(confirmButton()).toHaveProperty('disabled', true);
  });

  it('says that a mainnet coin was not found, and signs it', async () => {
    openRequest(wayIn, { inputs: [paymentInput] });
    expect((await screen.findByTestId(SendCryptoAssetSelectors.PsbtCoinNotFound)).textContent).toBe(
      'This coin was not found on the network.'
    );
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it('refuses while a mainnet coin could not be read, and signs after Retry read it', async () => {
    network[apis.mainnet] = { [txid]: 503 };
    openRequest(wayIn, { inputs: [paymentInput] });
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
    openRequest(wayIn, { inputs: [paymentInput] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(api.calls).toHaveLength(1);
    network[apis.mainnet] = { [txid]: [{ ...outputOf(paymentInput), value: 1 }] };
    fireEvent.click(confirmButton());
    const error = await screen.findByTestId('error');
    expect(error.textContent).toContain(differently);
    expect(api.calls).toHaveLength(2);
    expectNoSignature(wayIn);
  });

  it('names the way that is left when the coin cannot be read after Confirm', async () => {
    serveCoins([paymentInput]);
    openRequest(wayIn, { inputs: [paymentInput] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    network[apis.mainnet] = { [txid]: 503 };
    fireEvent.click(confirmButton());
    expect((await screen.findByTestId('error')).textContent).toContain(
      'The coins in this request could not be checked, so nothing was signed. Start the request again from the site.'
    );
    expectNoSignature(wayIn);
  });

  it('keeps Confirm disabled while the content scan runs, and live once it ended unknown', async () => {
    network[apis.mainnet] = { [txid]: [outputOf(paymentInput)] };
    const scan = Promise.withResolvers<UtxoClassification>();
    mocks.scan.mockReturnValue(scan.promise);
    openRequest(wayIn, { inputs: [paymentInput] });
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(await screen.findByText('Checking…')).toBeTruthy();
    expect(confirmButton()).toHaveProperty('disabled', true);
    scan.reject(new Error('ord answered HTTP 503'));
    await screen.findByTestId(SendCryptoAssetSelectors.PsbtSignedInputUnknown);
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  });

  it('keeps Confirm disabled and says so while the coin is read', async () => {
    const answer = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', () => answer.promise);
    openRequest(wayIn, { inputs: [paymentInput] });
    const line = await screen.findByTestId(SendCryptoAssetSelectors.PsbtCoinReading);
    expect(line.textContent).toBe('Checking this coin on the network…');
    expect(confirmButton()).toHaveProperty('disabled', true);
    answer.resolve(Response.json(esploraTransaction(txid, [outputOf(paymentInput)])));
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
    openRequest('signPsbt', { inputs, descriptor });
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
    const reads = [`${apis.mainnet}/tx/${txid}`, `${apis.mainnet}/tx/${foreignTxid}`];
    expect(api.calls).toEqual([...reads, ...reads]);
  });

  it('refuses it on a test network that does not have the coin', async () => {
    openRequest('signPsbt', { inputs: [locked], descriptor, networkId: 'testnet' });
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
const ordinalsInput = own(taprootPayment().script, { index: 1 });

describe.each<WayIn>(['signPsbt', 'legacy'])('every input of a request through %s', wayIn => {
  it.each<[string, Partial<EsploraOutput>]>([
    ['amount', { value: 9_999 }],
    ['script', { scriptpubkey: bytesToHex(ordinalsInput.witnessUtxo?.script ?? new Uint8Array()) }],
  ])('has the %s of the network, or the request is refused', async (_, difference) => {
    serveCoins([paymentInput, foreign(0)]);
    network[apis.mainnet][foreignTxid] = [{ ...outputOf(foreign(0)), ...difference }];
    openRequest(wayIn, { inputs: [paymentInput, foreign(0)], signAtIndex: [0] });
    await expectRefused(differently);
  });

  it('refuses a coin of the wallet that the request gives as somebody else’s', async () => {
    serveCoins([paymentInput, ordinalsInput]);
    openRequest(wayIn, { inputs: [paymentInput, { ...foreign(1), txid }] });
    await expectRefused(differently);
  });

  it.each([
    ['second', [0]],
    ['first', [1]],
  ])('refuses when the %s own input differs and is not named', async (_, signAtIndex) => {
    const inputs = [paymentInput, ordinalsInput];
    serveCoins(inputs);
    const differing = inputs.map((input, position) =>
      signAtIndex.includes(position) || !input.witnessUtxo
        ? input
        : { ...input, witnessUtxo: { ...input.witnessUtxo, amount: 1n } }
    );
    openRequest(wayIn, { inputs: differing, signAtIndex });
    await expectRefused(differently);
  });

  it.each(['mainnet', 'testnet'] as const)('is read on %s, or refused', async mode => {
    serveCoins([paymentInput], mode);
    network[apis[mode]][foreignTxid] = 503;
    openRequest(wayIn, { inputs: [paymentInput, foreign(0)], networkId: mode });
    await expectRefused(notChecked);
  });

  it.each(['mainnet', 'testnet'] as const)(
    'may be unknown to %s when it is not ours, and then no fee figure is shown',
    async mode => {
      serveCoins([paymentInput], mode);
      openRequest(wayIn, { inputs: [paymentInput, foreign(0)], networkId: mode });
      const fee = await screen.findByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown);
      expect(fee.textContent).toBe(feeUnknown);
      expect(screen.queryByText('0.00009 BTC')).toBeNull();
      await confirm();
      expect(signatures(await signedPsbt())).toEqual([1, 0]);
    }
  );

  it('shows the fee once every coin is known', async () => {
    serveCoins([paymentInput, foreign(0)]);
    openRequest(wayIn, { inputs: [paymentInput, foreign(0)] });
    expect(await screen.findByText('0.00009 BTC')).toBeTruthy();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown)).toBeNull();
  });

  it('shows the fee of an unknown coin whose whole parent the request carries', async () => {
    serveCoins([paymentInput]);
    openRequest(wayIn, { inputs: [paymentInput, withParent(foreign(0))] });
    expect(await screen.findByText('0.00009 BTC')).toBeTruthy();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown)).toBeNull();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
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
    openRequest(wayIn, {
      inputs: [],
      hex: `${hex.slice(0, second)}8913${hex.slice(second + 4)}`,
    });
    if (version === 0) return expectRefused(inTwoWays);
    expect(await screen.findByTestId('error')).toBeTruthy();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('refuses a parent transaction that is not the one the input names', async () => {
    // Without signatures the library does not compare its hash with the txid.
    const parent = new btc.Transaction();
    parent.addInput({ txid: 'ee'.repeat(32), index: 0 });
    parent.addOutput({ script: segwitPayment().script, amount });
    serveCoins([paymentInput]);
    openRequest(wayIn, {
      inputs: [{ ...paymentInput, nonWitnessUtxo: parent.toBytes(true, false) }],
    });
    await expectRefused(inTwoWays);
  });

  it('refuses an input without the data of its coin', async () => {
    serveCoins([paymentInput]);
    openRequest(wayIn, { inputs: [paymentInput, { txid: foreignTxid, index: 0 }] });
    await expectRefused('This request does not say which coins it spends, so nothing was signed.');
  });

  it('refuses an own coin a test network does not have, also when it is not named', async () => {
    serveCoins([paymentInput], 'testnet');
    openRequest(wayIn, {
      inputs: [paymentInput, { ...ordinalsInput, txid: foreignTxid }],
      signAtIndex: [0],
      networkId: 'testnet',
    });
    await expectRefused(
      'This request is for Testnet3, but a coin in it could not be found there, so nothing was signed.'
    );
  });

  it('offers Retry for a failed read only, not while a coin differs', async () => {
    serveCoins([paymentInput]);
    network[apis.mainnet][foreignTxid] = 503;
    openRequest(wayIn, { inputs: [foreign(0), paymentInput] });
    await expectRefused(notChecked);
    expect(screen.getByTestId(SendCryptoAssetSelectors.PsbtReadAgain)).toBeTruthy();
    cleanup();

    network[apis.mainnet][txid] = [{ ...outputOf(paymentInput), value: 9_999 }];
    openRequest(wayIn, { inputs: [foreign(0), paymentInput] });
    await expectRefused(differently);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtReadAgain)).toBeNull();
  });

  it.each([5_000.5, -1])(
    'ends in a refusal when the network answers the amount %d',
    async value => {
      network[apis.mainnet] = { [txid]: [{ ...outputOf(paymentInput), value }] };
      openRequest(wayIn, { inputs: [paymentInput] });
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
    openRequest(wayIn, { inputs, hex: bytesToHex(before.toPSBT()) });
    await confirm();
    const tx = await signedPsbt();
    expect(tx.getInput(0).finalScriptWitness).toEqual(before.getInput(0).finalScriptWitness);
    expect(signatures(tx)).toEqual([0, 1]);
  });

  it('refuses a request without a coin of the wallet', async () => {
    serveCoins([foreign(0)]);
    openRequest(wayIn, { inputs: [foreign(0)] });
    await expectRefused('This request has no coin this wallet can sign, so nothing was signed.');
  });

  it('refuses the same coin at two inputs', async () => {
    serveCoins([paymentInput]);
    openRequest(wayIn, { inputs: [paymentInput, paymentInput] });
    await expectRefused('This request spends the same coin twice, so nothing was signed.');
  });

  it('refuses a sighash type that is not allowed, for the whole request', async () => {
    const single = { ...ordinalsInput, sighashType: btc.SigHash.SINGLE };
    serveCoins([paymentInput, ordinalsInput]);
    openRequest(wayIn, { inputs: [paymentInput, single] });
    await expectRefused(
      'This request asks for a kind of signature this wallet does not give, so nothing was signed.'
    );
  });

  it('leaves a foreign input with such a sighash type alone', async () => {
    const inputs = [paymentInput, { ...foreign(0), sighashType: btc.SigHash.SINGLE }];
    serveCoins(inputs);
    openRequest(wayIn, { inputs });
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
  });
});

describe.each([
  ['signPsbt', undefined],
  ['legacy', undefined],
  ['signPsbt', 'descriptor'],
] as const)('Confirm of a request through %s (%s)', (wayIn, kind) => {
  const descriptor = kind && `wsh(pk(${segwitAccount.publicExtendedKey}/0/0))`;
  const input = descriptor ? own(btc.p2wsh(btc.p2pk(segwitKey.publicKey)).script) : paymentInput;

  async function clickWhileTheCoinIsRead(broadcast = false) {
    vi.stubGlobal('fetch', api.fetch);
    serveCoins([input]);
    const { unmount } = openRequest(wayIn, { inputs: [input], descriptor, broadcast });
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
      const response = Response.json(esploraTransaction(txid, [outputOf(input)]));
      held.resolve(response);
      await waitFor(() => expect(response.bodyUsed).toBe(true));
    }
    return { reads, unmount, answer };
  }

  it('makes one signature for two clicks', async () => {
    const { reads, answer } = await clickWhileTheCoinIsRead();
    if (wayIn === 'signPsbt') {
      await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', true));
      expect(confirmButton().getAttribute('aria-busy')).toBe('true');
    }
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

  it.runIf(wayIn === 'signPsbt')('broadcasts once, and not after the dialog closed', async () => {
    const first = await clickWhileTheCoinIsRead(true);
    await first.answer();
    await waitFor(() => expect(mocks.broadcast).toHaveBeenCalledTimes(1));
    first.unmount();
    // The second request, in a window of its own.
    vi.stubGlobal('chrome', {
      ...requestWindow(12).chrome,
      tabs: { sendMessage: mocks.sendMessage },
    });
    await keepSiteRequest();
    const second = await clickWhileTheCoinIsRead(true);
    second.unmount();
    await second.answer();
    await new Promise(resolve => setTimeout(resolve));
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
  });

  it('goes on when Cancel is pressed after Confirm', async () => {
    const { answer } = await clickWhileTheCoinIsRead();
    const cancel = screen.queryByTestId('sign-psbt-deny-button');
    if (wayIn === 'signPsbt') expect(cancel).toHaveProperty('disabled', true);
    cancel?.click();
    await answer();
    expect(signatures(await signedPsbt())).toEqual([1]);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('goes on when Cancel is pressed within the render of Confirm', async () => {
    serveCoins([input]);
    openRequest(wayIn, { inputs: [input], descriptor });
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

describe.each<WayIn>(['signPsbt', 'legacy'])('a signature a request through %s carries', wayIn => {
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
    openRequest(wayIn, { inputs, hex: bytesToHex(before.toPSBT()) });
    await confirm();
    const tx = await signedPsbt();
    expect(signatures(tx)).toEqual([1, 1]);
    expect(tx.getInput(0).tapScriptSig).toEqual(before.getInput(0).tapScriptSig);
  });

  it('refuses the request before Confirm when it is ours and not valid', async () => {
    serveCoins(inputs);
    const before = carrying([leafInput, foreign(0)]);
    openRequest(wayIn, { inputs, hex: bytesToHex(before.toPSBT()) });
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
    openRequest('signPsbt', { inputs, hex: bytesToHex(before.toPSBT()), broadcast: true });
    await confirm();
    await waitFor(() => expect(mocks.broadcast).toHaveBeenCalledTimes(1));
    const sent = btc.Transaction.fromRaw(hexToBytes(mocks.broadcast.mock.calls[0][0].tx));
    expect(sent.getInput(0).finalScriptWitness).toEqual(before.getInput(0).finalScriptWitness);
    expect(sent.getInput(1).finalScriptWitness).toHaveLength(1);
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
/** Opens a signPsbt whose inputs carry the sighash types they name, all of them allowed. */
function openTyped({ inputs, outputs, signAtIndex }: Signing) {
  const hex = bytesToHex(psbtOf(inputs, outputs).toPSBT());
  return openRequest('signPsbt', { inputs, hex, signAtIndex, allowed: everyType });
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
    return row ? [/^[\d.]+ BTC/u.exec(row)?.[0]] : [];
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
const onlyPaymentIsFixed = `Others can still change this transaction after you sign it. Only this output is protected: 0.00002 BTC to ${addressOf(ownScript, 'mainnet')}.`;
const back = { script: ownScript, amount: 2_000n };
const away = { script: foreignScript, amount: 1_000n };

describe.each(formsOfOurKeys())('a signature for a coin of the form %s', (_, spentBy, input) => {
  const script = input.witnessUtxo?.script ?? new Uint8Array();

  it('is for the amount the dialog shows, at its address', async () => {
    serveCoins([input]);
    openTyped({ inputs: [input], outputs: [away] });
    if (spentBy === 'own rules') {
      expect(textOf(SendCryptoAssetSelectors.PsbtOwnRules)).toEqual([
        `You also sign for 0.00005 BTC held at ${addressOf(script, 'mainnet')}. This coin has its own spending rules.`,
      ]);
      expect(textOf(SendCryptoAssetSelectors.PsbtTransfer)).toEqual([]);
    } else {
      expect(rowsOf(SendCryptoAssetSelectors.PsbtTransfer, [script])).toEqual(['0.00005 BTC']);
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
    expect(rowsOf(SendCryptoAssetSelectors.PsbtTransfer, [ownScript])).toEqual(['0.00005 BTC']);
    expect(textOf(SendCryptoAssetSelectors.PsbtReceive)).toEqual([]);
  });

  it('count only what the signature fixes as coming back', () => {
    const inputs = [{ ...paymentInput, sighashType: SINGLE_ANYONECANPAY }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [away, back] });
    expect(rowsOf(SendCryptoAssetSelectors.PsbtTransfer, [ownScript])).toEqual(['0.00005 BTC']);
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
    expect(cards[0]).toContain('0.00004 BTC');
    expect(cards[0]).not.toContain("You'll transfer");
    expect(cards[1]).toContain("Input 2You'll transfer");
    expect(cards[1]).toContain('0.00005 BTC');
    expect(cards[1]).not.toContain("You'll receive");
  });
});

describe('what stays open after signing', () => {
  it('is decided by the input that leaves the most open', async () => {
    const inputs = [paymentInput, { ...ordinalsInput, sighashType: SINGLE_ANYONECANPAY }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, away] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)).toEqual([
      `Others can still change this transaction after you sign it. Only this output is protected: 0.00001 BTC to ${addressOf(foreignScript, 'mainnet')}.`,
    ]);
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

/** What a screen reader reads after the name of the button. */
function descriptionOfConfirm() {
  const id = confirmButton().getAttribute('aria-describedby');
  return id === null ? null : document.getElementById(id)?.textContent;
}

describe('Confirm of a request that leaves something open', () => {
  it('says nothing about the amounts any more when only the tick is missing', async () => {
    openWindow({ isInView: false });
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    const inputs = [{ ...paymentInput, sighashType: SINGLE_ANYONECANPAY }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back] });
    const box = await screen.findByTestId('cat21-asset-consent-checkbox');
    await waitFor(() => expect(screen.queryByText('Checking…')).toBeNull());
    expect(descriptionOfConfirm()).toBe('Scroll down to see all amounts.');
    act(scrollToEnd);
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([]);
    expect(descriptionOfConfirm()).toBeNull();
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(box);
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
  });

  it('is free at once when everything is in the window', async () => {
    const inputs = [{ ...paymentInput, sighashType: SINGLE_ANYONECANPAY }];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back] });
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([]);
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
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

  it('waits until the amounts and the text below them were in the window', async () => {
    openWindow({ isInView: false });
    const inputs = [
      { ...paymentInput, sighashType: SINGLE_ANYONECANPAY },
      { ...ordinalsInput, sighashType: SINGLE_ANYONECANPAY },
    ];
    serveCoins(inputs);
    openTyped({ inputs, outputs: [back, away] });
    await waitFor(() => expect(screen.queryByText('Checking…')).toBeNull());
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([
      'Scroll down to see all amounts.',
    ]);
    expect(confirmButton()).toHaveProperty('disabled', true);
    expect(descriptionOfConfirm()).toBe('Scroll down to see all amounts.');
    act(scrollToEnd);
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([]);
    expect(descriptionOfConfirm()).toBeNull();
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 1]);
  });

  it('does not wait when the signatures fix everything', async () => {
    openWindow({ isInView: false });
    serveCoins([paymentInput]);
    openTyped({ inputs: [paymentInput], outputs: [back, away] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(textOf(SendCryptoAssetSelectors.PsbtToRead)).toEqual([]);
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
      `Protected output: 0.00002 BTC to ${addressOf(ownScript, 'mainnet')}`,
      `Protected output: 0.00001 BTC to ${addressOf(foreignScript, 'mainnet')}`,
    ]);
    const cards = textOf(SendCryptoAssetSelectors.PsbtAmounts);
    expect(cards[0]).toContain('Input 1, spent together with input 2');
    expect(cards[1]).toContain('Input 2, spent together with input 1');
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 1]);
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
    expect(rowsOf(SendCryptoAssetSelectors.PsbtTransfer, [script])).toEqual(['0.00005 BTC']);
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

  async function openWithContent(scan: Promise<UtxoClassification>) {
    mocks.scan.mockImplementation((outpoint: string) =>
      outpoint === `${foreignTxid}:0` ? scan : Promise.resolve(cleanScan)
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
    const line = await openWithContent(Promise.resolve(hasAssets(four)));
    const names = ids.map(id => `Inscription ${id.slice(0, 8)}…${id.slice(-8)}`);
    expect(line.textContent).toBe(
      `${lineFor(ofSecondAccount)} It carries ${names.slice(0, 3).join(', ')} and ${names[3]}.`
    );
    const titles = [...line.querySelectorAll('[title]')].map(name => name.getAttribute('title'));
    expect(titles).toEqual(ids);
  });

  it('says so when what it carries could not be checked, in whole or in part', async () => {
    const line = await openWithContent(Promise.reject(new Error('no answer')));
    expect(line.textContent).toBe(
      `${lineFor(ofSecondAccount)} What it carries could not be checked.`
    );
    cleanup();
    const partly = { ...assetDetails.inscription, incomplete: true };
    expect((await openWithContent(Promise.resolve(hasAssets(partly)))).textContent).toBe(
      `${lineFor(ofSecondAccount)} It carries Inscription abababab…abababi0. What else it carries could not be checked.`
    );
  });

  it('leaves the card without its amount when only the request says it', async () => {
    const inputs = [paymentInput, ofSecondAccount];
    serveCoins([paymentInput]);
    openTyped({ inputs, outputs: [away] });
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    const script = ofSecondAccount.witnessUtxo.script;
    expect(textOf(SendCryptoAssetSelectors.PsbtMissingAmount)).toEqual([
      `Not complete: the amount of your coin at ${addressOf(script, 'mainnet')} is not known.`,
    ]);
    expect(rowsOf(SendCryptoAssetSelectors.PsbtTransfer, [script])).toEqual([]);
    screen.getAllByText('See details').forEach(link => fireEvent.click(link));
    expect(screen.getAllByText('Amount not known')).toHaveLength(1);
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
      `Whoever completes this transaction gets ${name}. You get 0.00004 BTC at ${addressOf(ownScript, 'mainnet')}.`
    );
    expect(text).toContain(`I give away ${name} and the 0.00005 BTC it sits on for 0.00004 BTC.`);
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(box());
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1]);
  });

  it.each([
    ['another output is protected', SINGLE_ANYONECANPAY, [away, price]],
    ['others can add coins', ALL_ANYONECANPAY, [price]],
  ])('needs a tick for its loss when %s', async (_, sighashType, outputs) => {
    const inputs = [{ ...inscribed, sighashType }];
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    serveCoins(inputs);
    openTyped({ inputs, outputs });
    await scanned();
    const [text = ''] = textOf(SendCryptoAssetSelectors.PsbtCanChange);
    expect(text).toContain(
      `Others can change this transaction so that ${name} goes to someone else.`
    );
    expect(text).toContain(`I understand that I may lose ${name}.`);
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
      'I give away whatever is on this coin and the 0.00005 BTC it sits on for 0.00004 BTC.'
    );
    fireEvent.click(box());
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(box().checked).toBe(false));
    expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)[0]).toContain(`I give away ${name}`);
    expect(confirmButton()).toHaveProperty('disabled', true);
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

  it('needs one where the amount of a coin before it is not known', async () => {
    mocks.scan.mockResolvedValue(hasAssets(assetDetails.inscription));
    const inputs = [foreign(0), { ...inscribed, sighashType: ALL }];
    serveCoins([inputs[1]]);
    openTyped({ inputs, outputs: [price] });
    await waitFor(() =>
      expect(textOf(SendCryptoAssetSelectors.PsbtCanChange)[0]).toContain(
        `The amount of a coin before yours is not known, so ${name} may go to someone else.`
      )
    );
    expect(confirmButton()).toHaveProperty('disabled', true);
    fireEvent.click(box());
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([0, 1]);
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
    openRequest('signPsbt', { inputs, hex, allowed: [sighashType] });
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
    openRequest('signPsbt', { inputs, descriptor: `wsh(pk(${bytesToHex(foreignKey.publicKey)}))` });
    await expectRefused('This account is not part of the descriptor in this request');
  });

  it('for a P2PKH coin without its parent transaction', async () => {
    const inputs = [own(btc.p2pkh(segwitKey.publicKey).script)];
    serveCoins(inputs);
    openRequest('signPsbt', { inputs });
    await expectRefused('does not carry the transaction the coin of input 1 comes from');
  });
});
