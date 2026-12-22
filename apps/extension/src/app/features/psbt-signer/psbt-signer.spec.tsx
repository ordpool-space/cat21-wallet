// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { Route, Routes, useLocation } from 'react-router';

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import * as btc from '@scure/btc-signer';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { type EsploraAnswer, esploraTxFetch } from '@tests/unit/esplora-tx-fetch';
import {
  foreignKey,
  psbtOf,
  segwitAccount,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
  walletWrapper,
} from '@tests/unit/psbt-signing-wallet';
import { createUnsecuredToken } from 'jsontokens';
import { type UtxoClassification } from 'ordpool-sdk/core';

import { getPsbtTxInputs } from '@leather.io/bitcoin';
import {
  BITCOIN_API_BASE_URL_SIGNET,
  BITCOIN_API_BASE_URL_TESTNET3,
  type BitcoinNetworkModes,
} from '@leather.io/models';

import { cleanScan } from '@app/features/plain-send-coins/plain-send-coins.fixtures';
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
  scan: vi.fn(),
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
  useBitcoinBroadcastTransaction: () => ({ broadcastTx: vi.fn(), isBroadcasting: false }),
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ refetchUtxos: vi.fn() }),
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@shared/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  closeWindow: () => undefined,
}));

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
let api: ReturnType<typeof esploraTxFetch>;

type WayIn = 'signPsbt' | 'legacy';
interface Request {
  inputs: Input[];
  networkId?: string;
  signAtIndex?: number[];
  descriptor?: string;
}

function LocationState() {
  const { state } = useLocation();
  return <output data-testid="error">{JSON.stringify(state)}</output>;
}

function openRequest(wayIn: WayIn, { inputs, networkId, signAtIndex, descriptor }: Request) {
  const hex = bytesToHex(psbtOf(inputs).toPSBT());
  mocks.params = new URLSearchParams({
    origin: 'https://site.example',
    tabId: '7',
    documentId: 'DOC',
    ...(networkId ? { network: networkId } : {}),
  });
  if (wayIn === 'signPsbt') {
    mocks.params.set('requestId', 'request');
    mocks.params.set('hex', hex);
    if (descriptor) mocks.params.set('descriptor', descriptor);
    signAtIndex?.forEach(index => mocks.params.append('signAtIndex', String(index)));
  } else {
    mocks.params.set('request', createUnsecuredToken({ hex, signAtIndex: signAtIndex ?? [] }));
  }
  const Wrapper = walletWrapper();
  render(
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
function namedCoins() {
  const section = screen.queryByTestId(SendCryptoAssetSelectors.PsbtSignedInputContent);
  return [...(section?.querySelectorAll('[title*=":"]') ?? [])].map(node =>
    node.getAttribute('title')
  );
}

beforeEach(() => {
  for (const key of Object.keys(network)) delete network[key];
  api = esploraTxFetch(network);
  vi.stubGlobal('fetch', api.fetch);
  vi.stubGlobal('chrome', { ...chrome, tabs: { sendMessage: mocks.sendMessage } });
  mocks.sendMessage.mockReset();
  mocks.scan.mockReset();
  mocks.scan.mockResolvedValue(cleanScan);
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
    network[apis.mainnet] = { [txid]: [outputOf(input)] };
    openRequest(wayIn, {
      inputs: [
        foreign(0),
        input,
        { ...foreign(1), witnessUtxo: { script: foreignSh.script, amount } },
      ],
    });
    expect(namedCoins()).toEqual([`${txid}:0`]);
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([0, 1, 0]);
  });

  it('leaves a foreign taproot input as it came', async () => {
    const script = btc.p2tr(foreignKey.publicKey.slice(1)).script;
    network[apis.mainnet] = { [txid]: [outputOf(paymentInput)] };
    openRequest(wayIn, {
      inputs: [paymentInput, { ...foreign(0), witnessUtxo: { script, amount } }],
    });
    await confirm();
    const tx = await signedPsbt();
    expect(signatures(tx)).toEqual([1, 0]);
    expect(tx.getInput(1).tapInternalKey).toBeUndefined();
  });

  it('refuses an index the site named that the account has no key for', async () => {
    network[apis.mainnet] = { [txid]: [outputOf(paymentInput)] };
    openRequest(wayIn, { inputs: [paymentInput, foreign(0)], signAtIndex: [0, 1] });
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
    expect(refusal.textContent).toContain('describes a coin differently from the network');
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

  it('says that a mainnet coin could not be checked, reads it again on Retry, and can sign', async () => {
    network[apis.mainnet] = { [txid]: 503 };
    openRequest(wayIn, { inputs: [paymentInput] });
    const line = await screen.findByTestId(SendCryptoAssetSelectors.PsbtCoinReadFailed);
    expect(line.textContent).toBe('This coin could not be checked on the network.');
    expect(confirmButton()).toHaveProperty('disabled', false);
    network[apis.mainnet] = { [txid]: [outputOf(paymentInput)] };
    fireEvent.click(screen.getByText('Retry'));
    await waitFor(() =>
      expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtCoinReadFailed)).toBeNull()
    );
    await confirm();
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
    expect(error.textContent).toContain('describes a coin differently from the network');
    expect(api.calls).toHaveLength(2);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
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
    expect(confirmButton()).toHaveProperty('disabled', false);
  });

  it('keeps Confirm disabled and says so while the coin is read', async () => {
    const answer = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', () => answer.promise);
    openRequest(wayIn, { inputs: [paymentInput] });
    const line = await screen.findByTestId(SendCryptoAssetSelectors.PsbtCoinReading);
    expect(line.textContent).toBe('Checking this coin on the network…');
    expect(confirmButton()).toHaveProperty('disabled', true);
    answer.resolve(Response.json({ txid, vout: [outputOf(paymentInput)] }));
    await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false));
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtCoinReading)).toBeNull();
  });
});

describe('a request with a descriptor', () => {
  const descriptor = `wsh(multi(1,${bytesToHex(foreignKey.publicKey)},${segwitAccount.publicExtendedKey}/0/0))`;
  const locked = own(policy.script);

  it('signs the locked input only', async () => {
    network[apis.mainnet] = { [txid]: [outputOf(locked)] };
    openRequest('signPsbt', {
      inputs: [locked, { ...paymentInput, txid: foreignTxid }],
      descriptor,
    });
    await confirm();
    expect(signatures(await signedPsbt())).toEqual([1, 0]);
    expect(api.calls).toEqual(Array(2).fill(`${apis.mainnet}/tx/${txid}`));
  });

  it('refuses it on a test network that does not have the coin', async () => {
    openRequest('signPsbt', { inputs: [locked], descriptor, networkId: 'testnet' });
    const refusal = await screen.findByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    expect(refusal.textContent).toContain('This request is for Testnet3');
    expect(confirmButton()).toHaveProperty('disabled', true);
  });
});

describe('every input of a request', () => {
  it.todo('refuses when the script or amount of any input differs from the network');
  it.todo('refuses when any input could not be read, on every network');
  it.todo('refuses when an own input that is not named differs');
  it.todo('shows no fee figure while an input is not known to the network');
  it.todo('takes script and amount of an unknown coin from its whole parent transaction');
  it.todo('refuses when the two copies of a coin in the request differ');
  it.todo('refuses a request without a coin of the wallet');
  it.todo('refuses a sighash type that is not allowed');
});

describe('Confirm', () => {
  it.todo('starts one signature for two clicks');
  it.todo('signs nothing once the dialog is closed');
});
