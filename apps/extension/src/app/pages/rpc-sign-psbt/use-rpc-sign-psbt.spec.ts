import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { HDKey } from '@scure/bip32';
import * as btc from '@scure/btc-signer';
import { requestWindow } from '@tests/unit/request-window';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';

import { compileWshDescriptor } from '@leather.io/bitcoin';
import { RpcErrorCode, createRpcErrorResponse, createRpcSuccessResponse } from '@leather.io/rpc';
import { createMoney } from '@leather.io/utils';

import { SEND_REFUSALS, SendRefusedError } from '@shared/cat21/send-refusals';
import { keepAnswerOnClose, keepRequest } from '@shared/messaging/answer-on-window-close';
import { RouteUrls } from '@shared/route-urls';
import { RpcErrorMessage } from '@shared/rpc/methods/validation.utils';

import type { ApprovedCoin } from '@app/features/psbt-signer/psbt-signing.types';
import { FeeKnownError } from '@app/features/psbt-signer/signature-not-given';

import { useRpcSignPsbt } from './use-rpc-sign-psbt';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  closeWindow: vi.fn(),
  track: vi.fn(),
  sendMessage: vi.fn(),
  useRpcSignPsbtParams: vi.fn(),
  useCryptoCurrencyMarketDataMeanAverage: vi.fn(),
  network: { mode: 'mainnet' },
  getDefaultSigningConfig: vi.fn(),
  signDescriptorPsbt: vi.fn(),
  signPsbt: vi.fn(),
  getPsbtAsTransaction: vi.fn(),
  broadcastTx: vi.fn(),
  invalidateQueries: vi.fn(),
  readEndAgain: vi.fn(),
  noteTransaction: vi.fn(),
  lookOnceMore: vi.fn(),
  useOwnPublicKeys: vi.fn(),
  isOpen: vi.fn(),
  sentFrom: vi.fn(),
}));

vi.mock('@app/routes/hooks/use-send-result', () => ({ useSentFrom: () => mocks.sentFrom }));

vi.mock('react-router', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router')>();
  return { ...actual, useNavigate: () => mocks.navigate };
});

vi.mock('@shared/utils', async importOriginal => {
  const actual = await importOriginal<typeof import('@shared/utils')>();
  return { ...actual, closeWindow: mocks.closeWindow };
});

vi.mock('@shared/utils/analytics', () => ({
  analytics: { track: mocks.track },
}));

vi.mock('@app/common/made-for', () => ({ useSignedFor: () => 'signed for' }));
vi.mock('@app/common/assert-signing-own-wallet', () => ({
  assertSignedForOwnWallet: mocks.lookOnceMore,
}));

vi.mock('@app/common/request-key', () => ({ requestKeyOfPage: () => 'request-key' }));

vi.mock('@app/common/psbt/use-psbt-request-params', () => ({
  useRpcSignPsbtParams: mocks.useRpcSignPsbtParams,
}));

vi.mock('@app/features/psbt-signer/hooks/use-psbt-signer', () => ({
  usePsbtSigner: () => ({
    signPsbt: mocks.signPsbt,
    getPsbtAsTransaction: mocks.getPsbtAsTransaction,
  }),
}));

vi.mock('@app/features/psbt-signer/hooks/use-own-public-keys', () => ({
  useOwnPublicKeys: mocks.useOwnPublicKeys,
}));

vi.mock('@app/features/psbt-signer/hooks/use-open-request', () => ({
  useOpenRequest: () => ({ isOpen: mocks.isOpen, close: () => undefined }),
}));

vi.mock('@app/features/psbt-signer/hooks/use-request-end', () => ({
  useRequestEnd: () => ({ isReading: false, reason: null, readAgain: mocks.readEndAgain }),
}));

vi.mock('@app/features/psbt-signer/hooks/use-signing-network', () => ({
  useSigningNetwork: () => ({ bitcoinUrl: 'https://main.example/api', ...mocks.network }),
}));

vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBroadcastWithoutCoinRead: () => ({
    broadcastTx: mocks.broadcastTx,
    isBroadcasting: false,
  }),
}));

vi.mock('@app/query/bitcoin/transaction/use-send-transaction', () => ({
  useNoteTransaction: () => mocks.noteTransaction,
}));

vi.mock('@app/common/persistence', () => ({
  queryClient: { invalidateQueries: mocks.invalidateQueries },
}));

vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: mocks.useCryptoCurrencyMarketDataMeanAverage,
}));

vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin.hooks', () => ({
  useGetAssumedZeroIndexSigningConfig: () => mocks.getDefaultSigningConfig,
}));

vi.mock('./descriptor-psbt.hooks', () => ({
  useSignDescriptorPsbt: () => mocks.signDescriptorPsbt,
}));

interface MockBroadcastTxArgs {
  tx: string;
  skipTaprootWarning?: boolean;
  onSuccess?(txid: string): void | Promise<void>;
  onError?(error: Error): void;
}

function requireBytes(bytes: Uint8Array | null) {
  if (!bytes) throw new Error('Expected key bytes to be defined');
  return bytes;
}

function makeNativeSegwitAccountXpub(seedByte: number) {
  return HDKey.fromMasterSeed(new Uint8Array(32).fill(seedByte)).derive("m/84'/0'/0'")
    .publicExtendedKey;
}

function deriveAddressIndexKey(seedByte: number) {
  return HDKey.fromMasterSeed(new Uint8Array(32).fill(seedByte))
    .derive("m/84'/0'/0'")
    .deriveChild(0)
    .deriveChild(0);
}

const xpubA = makeNativeSegwitAccountXpub(1);
const xpubB = makeNativeSegwitAccountXpub(2);
const singleSigDescriptor = `wsh(pk(${xpubA}/0/0))`;
const multiSigDescriptor = `wsh(multi(2,${xpubB}/0/0,${xpubA}/0/0))`;
const requestId = 'request-id';
const origin = 'https://example.com';
/* HACK -- Cat21: expects answers to the requesting document only (documentId). */
const documentId = 'DOC-4F2A';
const tabId = 7;
const requestKey = 'request-key';
/** What the background kept before the window of the request opened. */
const keptRequest = {
  frame: { documentId, tabId },
  response: 'rejected',
  ifUnreadable: 'unknown',
};

function buildPolicyTx(descriptor: string, signWith: number[]) {
  const { scriptPubKey, witnessScript } = compileWshDescriptor(descriptor);
  const tx = new btc.Transaction({ allowUnknownInputs: true });
  tx.addInput({
    txid: hexToBytes('00'.repeat(32)),
    index: 0,
    witnessUtxo: { script: scriptPubKey, amount: 20_000n },
    witnessScript,
  });
  tx.addOutput({
    script: btc.p2wpkh(requireBytes(deriveAddressIndexKey(3).publicKey)).script,
    amount: 18_000n,
  });
  for (const seedByte of signWith)
    tx.signIdx(requireBytes(deriveAddressIndexKey(seedByte).privateKey), 0);
  return tx;
}

function buildTransferTx({ signed }: { signed: boolean }) {
  const key = deriveAddressIndexKey(5);
  const tx = new btc.Transaction();
  tx.addInput({
    txid: hexToBytes('22'.repeat(32)),
    index: 0,
    witnessUtxo: { script: btc.p2wpkh(requireBytes(key.publicKey)).script, amount: 20_000n },
  });
  tx.addOutput({
    script: btc.p2wpkh(requireBytes(deriveAddressIndexKey(6).publicKey)).script,
    amount: 18_000n,
  });
  if (signed) tx.sign(requireBytes(key.privateKey));
  return tx;
}

/** The payment key of the wallet is the one of this seed. */
function ownKeyIs(seedByte: number) {
  mocks.useOwnPublicKeys.mockReturnValue({
    segwit: requireBytes(deriveAddressIndexKey(seedByte).publicKey),
    taproot: requireBytes(deriveAddressIndexKey(9).publicKey),
  });
}

function setRpcSignPsbtParams({
  broadcast,
  descriptor,
  psbtHex,
}: {
  broadcast: boolean;
  descriptor?: string;
  psbtHex: string;
}) {
  mocks.useRpcSignPsbtParams.mockReturnValue({
    broadcast,
    descriptor,
    documentId,
    origin,
    psbtHex,
    requestId,
    signAtIndex: undefined,
    tabId,
  });
}

function mockBroadcastSuccess(txid: string) {
  const broadcastedTxs: string[] = [];
  mocks.broadcastTx.mockImplementation(async ({ tx, onSuccess }: MockBroadcastTxArgs) => {
    broadcastedTxs.push(tx);
    await onSuccess?.(txid);
    return txid;
  });
  return broadcastedTxs;
}

const approvedCoins: ApprovedCoin[] = [{ outpoint: `${'00'.repeat(32)}:0`, shown: 'found' }];

const transferTotals = {
  sent: { total: 20_000n, parts: { sending: 18_000n, fee: 2_000n } },
};

describe(useRpcSignPsbt.name, () => {
  let browser: ReturnType<typeof requestWindow>;

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.noteTransaction.mockReset().mockResolvedValue(undefined);
    mocks.lookOnceMore.mockReset().mockResolvedValue(undefined);
    mocks.isOpen.mockReset().mockReturnValue(true);
    mocks.sentFrom
      .mockReset()
      .mockReturnValueOnce('the wallet at the click')
      .mockReturnValue('later');
    ownKeyIs(1);
    browser = requestWindow();
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      tabs: { sendMessage: mocks.sendMessage },
    });
    mocks.useCryptoCurrencyMarketDataMeanAverage.mockReturnValue({
      price: createMoney(0, 'USD'),
    });
    mocks.getDefaultSigningConfig.mockReturnValue([]);
    await keepRequest(requestKey, keptRequest);
  });

  test('throws when required request params are missing', () => {
    mocks.useRpcSignPsbtParams.mockReturnValue({
      broadcast: false,
      descriptor: undefined,
      documentId,
      origin,
      psbtHex: null,
      requestId,
      signAtIndex: undefined,
      tabId,
    });
    expect(() => useRpcSignPsbt()).toThrow('Invalid params in useRpcSignPsbt');
  });

  test.each([undefined, singleSigDescriptor])(
    'hands the limit in time of the dialog to the signer, with the descriptor %s',
    async descriptor => {
      const signedTx = buildPolicyTx(singleSigDescriptor, [1]);
      const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
      setRpcSignPsbtParams({ broadcast: false, descriptor, psbtHex });
      mocks.getPsbtAsTransaction.mockReturnValue(signedTx);
      mocks.signPsbt.mockResolvedValue(signedTx);
      mocks.signDescriptorPsbt.mockResolvedValue(signedTx);
      const wait = { signal: new AbortController().signal, over: () => undefined };

      await useRpcSignPsbt().onSignPsbt({ inputs: [], approvedCoins, wait, ...transferTotals });

      const approval = descriptor
        ? mocks.signDescriptorPsbt.mock.calls[0][2]
        : mocks.signPsbt.mock.calls[0][0].approval;
      expect(approval.wait).toBe(wait);
    }
  );

  test('finalizes and broadcasts a descriptor psbt when the policy is satisfiable', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    const signedTx = buildPolicyTx(singleSigDescriptor, [1]);
    const signedPsbtHex = bytesToHex(signedTx.toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockResolvedValue(signedTx);
    const broadcastedTxs = mockBroadcastSuccess('txid-123');

    await useRpcSignPsbt().onSignPsbt({ inputs: [], approvedCoins });

    expect(mocks.signDescriptorPsbt).toHaveBeenCalledWith(
      psbtHex,
      singleSigDescriptor,
      expect.objectContaining({ coins: approvedCoins })
    );
    expect(mocks.track).toHaveBeenCalledWith('user_approved_sign_and_broadcast_psbt', { origin });
    expect(broadcastedTxs).toHaveLength(1);
    const decoded = btc.Transaction.fromRaw(hexToBytes(broadcastedTxs[0]), {
      allowUnknownInputs: true,
    });
    expect(decoded.getInput(0).finalScriptWitness?.length).toBeGreaterThan(0);
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      createRpcSuccessResponse('signPsbt', {
        id: requestId,
        result: { hex: signedPsbtHex, txid: 'txid-123' },
      }),
      { documentId }
    );
    // The stored coins are old now, and this window reads none.
    expect(mocks.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: ['utxos-service-get-account-utxos'], refetchType: 'none' }],
    ]);
    expect(mocks.navigate).toHaveBeenCalledWith(
      RouteUrls.RpcSignPsbtSummary,
      expect.objectContaining({ state: expect.objectContaining({ txId: 'txid-123' }) })
    );
    expect(mocks.closeWindow).not.toHaveBeenCalled();
  });

  test('keeps for a closed window that an approved descriptor psbt is not signed yet', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: false, descriptor: singleSigDescriptor, psbtHex });
    const storedAtSigning: unknown[] = [];
    mocks.signDescriptorPsbt.mockImplementation(() => {
      storedAtSigning.push(...browser.stored());
      return Promise.resolve(buildPolicyTx(singleSigDescriptor, [1]));
    });

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(storedAtSigning).toEqual([
      keptRequest,
      expect.objectContaining({
        answer: {
          kind: 'answer',
          response: createRpcErrorResponse('signPsbt', {
            id: requestId,
            error: { code: 4002, message: RpcErrorMessage.ClosedBeforeSigning },
          }),
        },
      }),
    ]);
  });

  test('keeps for a closed window that a signed descriptor psbt was not sent', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockResolvedValue(buildPolicyTx(singleSigDescriptor, [1]));
    mocks.broadcastTx.mockResolvedValue(undefined);

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.broadcastTx).toHaveBeenCalledTimes(1);
    expect(browser.stored()).toEqual([
      keptRequest,
      expect.objectContaining({
        answer: {
          kind: 'answer',
          response: createRpcErrorResponse('signPsbt', {
            id: requestId,
            error: { code: 4002, message: RpcErrorMessage.ClosedBeforeSending },
          }),
        },
      }),
    ]);
  });

  test('sends no signed descriptor psbt when that cannot be recorded', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockImplementation(() => {
      browser.failWrites(1);
      return Promise.resolve(buildPolicyTx(singleSigDescriptor, [1]));
    });

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.broadcastTx).not.toHaveBeenCalled();
    expect(mocks.sendMessage.mock.calls).toEqual([
      [
        tabId,
        createRpcErrorResponse('signPsbt', {
          id: requestId,
          error: { code: 4002, message: RpcErrorMessage.NotSent },
        }),
        { documentId },
      ],
    ]);
  });

  test('falls back to returning the partially signed psbt when the policy cannot be satisfied', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(multiSigDescriptor, []).toPSBT());
    const signedTx = buildPolicyTx(multiSigDescriptor, [1]);
    const signedPsbtHex = bytesToHex(signedTx.toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: multiSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockResolvedValue(signedTx);

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.broadcastTx).not.toHaveBeenCalled();
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      createRpcSuccessResponse('signPsbt', {
        id: requestId,
        result: { hex: signedPsbtHex },
      }),
      { documentId }
    );
    expect(mocks.closeWindow).toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  test('returns the signed descriptor psbt without broadcasting when broadcast is not requested', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    const signedTx = buildPolicyTx(singleSigDescriptor, [1]);
    const signedPsbtHex = bytesToHex(signedTx.toPSBT());
    setRpcSignPsbtParams({ broadcast: false, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockResolvedValue(signedTx);

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.broadcastTx).not.toHaveBeenCalled();
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      createRpcSuccessResponse('signPsbt', {
        id: requestId,
        result: { hex: signedPsbtHex },
      }),
      { documentId }
    );
    expect(mocks.closeWindow).toHaveBeenCalled();
  });

  test.each([
    ['a transfer', undefined, () => buildTransferTx({ signed: true })],
    ['a descriptor', singleSigDescriptor, () => buildPolicyTx(singleSigDescriptor, [1])],
  ])('notes the finished transaction before the site gets it: %s', async (_, descriptor, tx) => {
    setRpcSignPsbtParams({ broadcast: false, descriptor, psbtHex: bytesToHex(tx().toPSBT()) });
    mocks.getPsbtAsTransaction.mockReturnValue(tx());
    mocks.signPsbt.mockResolvedValue(tx());
    mocks.signDescriptorPsbt.mockResolvedValue(tx());
    mocks.noteTransaction.mockImplementation(() => {
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      return Promise.resolve();
    });
    if (!descriptor) ownKeyIs(5);
    await useRpcSignPsbt().onSignPsbt({ inputs: [] });
    expect(mocks.noteTransaction.mock.calls).toEqual([
      [expect.anything(), { mayShareUnclear: true }],
    ]);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['a transfer', undefined, () => buildTransferTx({ signed: true })],
    ['a descriptor', singleSigDescriptor, () => buildPolicyTx(singleSigDescriptor, [1])],
  ])('gives the site one refusal when it cannot be noted: %s', async (_, descriptor, tx) => {
    setRpcSignPsbtParams({ broadcast: false, descriptor, psbtHex: bytesToHex(tx().toPSBT()) });
    mocks.getPsbtAsTransaction.mockReturnValue(tx());
    mocks.signPsbt.mockResolvedValue(tx());
    mocks.signDescriptorPsbt.mockResolvedValue(tx());
    mocks.noteTransaction.mockRejectedValue(new SendRefusedError('coin-already-spent'));
    if (!descriptor) ownKeyIs(5);
    await useRpcSignPsbt().onSignPsbt({ inputs: [] });
    expect(mocks.sendMessage.mock.calls).toEqual([
      [
        tabId,
        createRpcErrorResponse('signPsbt', {
          id: requestId,
          error: { code: RpcErrorCode.INVALID_REQUEST, message: RpcErrorMessage.RefusedByWallet },
        }),
        { documentId },
      ],
    ]);
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.RequestError, {
      replace: true,
      state: {
        message:
          'This coin is used by a transaction that is still waiting for a block, so the website got no signature. Try again once it is confirmed.',
        title: 'Request not completed',
      },
    });
  });

  test.each([
    ['the wallet was to send it', true, 'nothing was sent', 'Failed to broadcast'],
    ['the site is to send it', false, 'the website got no signature', 'Request not completed'],
  ])('says after a lock what did not happen: %s', async (_, broadcast, whatDidNotHappen, title) => {
    const tx = buildTransferTx({ signed: true });
    setRpcSignPsbtParams({ broadcast, psbtHex: bytesToHex(tx.toPSBT()) });
    mocks.getPsbtAsTransaction.mockReturnValue(tx);
    mocks.signPsbt.mockResolvedValue(tx);
    const refused = new SendRefusedError('locked');
    mocks.noteTransaction.mockRejectedValue(refused);
    ownKeyIs(5);
    mocks.broadcastTx.mockImplementation(({ onError }: MockBroadcastTxArgs) => onError?.(refused));
    await useRpcSignPsbt().onSignPsbt({ inputs: [], ...transferTotals });
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    const message = `The wallet was locked or reloaded after this was signed, so ${whatDidNotHappen}. Start the request again from the site.`;
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.RequestError, {
      replace: true,
      state: { message, title },
    });
  });

  test.each([
    ['a transfer without one', undefined, false, 'Failed to sign'],
    ['a transfer with one', undefined, true, 'Request not completed'],
    ['a descriptor without one', singleSigDescriptor, false, 'Failed to sign'],
    ['a descriptor with one', singleSigDescriptor, true, 'Request not completed'],
  ])(
    'says that signing failed only without a signature: %s',
    async (_, descriptor, made, title) => {
      const tx = descriptor ? buildPolicyTx(descriptor, [1]) : buildTransferTx({ signed: true });
      setRpcSignPsbtParams({ broadcast: false, descriptor, psbtHex: bytesToHex(tx.toPSBT()) });
      mocks.getPsbtAsTransaction.mockReturnValue(tx);
      if (!descriptor) ownKeyIs(5);
      const failure = new Error('The reason');
      const sign = descriptor ? mocks.signDescriptorPsbt : mocks.signPsbt;
      if (made) sign.mockResolvedValue(tx);
      else sign.mockRejectedValue(failure);
      mocks.noteTransaction.mockRejectedValue(failure);
      await useRpcSignPsbt().onSignPsbt({ inputs: [] });
      expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.RequestError, {
        replace: true,
        state: { message: 'The reason', title },
      });
    }
  );

  test.each(SEND_REFUSALS)(
    'tells the site the same for every reason, and no coin: %s',
    async reason => {
      const tx = buildTransferTx({ signed: true });
      setRpcSignPsbtParams({ broadcast: false, psbtHex: bytesToHex(tx.toPSBT()) });
      mocks.getPsbtAsTransaction.mockReturnValue(tx);
      mocks.signPsbt.mockResolvedValue(tx);
      mocks.noteTransaction.mockRejectedValue(new SendRefusedError(reason));
      ownKeyIs(5);
      await useRpcSignPsbt().onSignPsbt({ inputs: [] });
      const refusal = createRpcErrorResponse('signPsbt', {
        id: requestId,
        error: { code: RpcErrorCode.INVALID_REQUEST, message: RpcErrorMessage.RefusedByWallet },
      });
      expect(mocks.sendMessage.mock.calls).toEqual([[tabId, refusal, { documentId }]]);
    }
  );

  test.each([
    ['the site is to send it', false],
    ['the wallet was to send it', true],
  ])('notes a transaction that still lacks a signature: %s', async (_, broadcast) => {
    const signedTx = buildPolicyTx(multiSigDescriptor, [1]);
    setRpcSignPsbtParams({
      broadcast,
      descriptor: multiSigDescriptor,
      psbtHex: bytesToHex(buildPolicyTx(multiSigDescriptor, []).toPSBT()),
    });
    mocks.signDescriptorPsbt.mockResolvedValue(signedTx);
    mocks.noteTransaction.mockImplementation(() => {
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      return Promise.resolve();
    });
    await useRpcSignPsbt().onSignPsbt({ inputs: [] });
    expect(mocks.noteTransaction.mock.calls).toEqual([
      [
        { rawTx: bytesToHex(signedTx.unsignedTx), outpoints: [`${'00'.repeat(32)}:0`] },
        { mayShareUnclear: true },
      ],
    ]);
    expect(mocks.broadcastTx).not.toHaveBeenCalled();
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  test('gives the site no part of a transaction that cannot be noted', async () => {
    setRpcSignPsbtParams({
      broadcast: true,
      descriptor: multiSigDescriptor,
      psbtHex: bytesToHex(buildPolicyTx(multiSigDescriptor, []).toPSBT()),
    });
    mocks.signDescriptorPsbt.mockResolvedValue(buildPolicyTx(multiSigDescriptor, [1]));
    mocks.noteTransaction.mockRejectedValue(new SendRefusedError('spent-coins-unreadable'));
    await useRpcSignPsbt().onSignPsbt({ inputs: [] });
    const refusal = createRpcErrorResponse('signPsbt', {
      id: requestId,
      error: { code: RpcErrorCode.INVALID_REQUEST, message: RpcErrorMessage.RefusedByWallet },
    });
    expect(mocks.sendMessage.mock.calls).toEqual([[tabId, refusal, { documentId }]]);
  });

  test.each([
    ['a transaction', undefined],
    ['a descriptor psbt', singleSigDescriptor],
  ])('gives the site no signature of %s once the wallet was locked', async (_, descriptor) => {
    const signedTx = buildPolicyTx(singleSigDescriptor, [1]);
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: false, descriptor, psbtHex });
    mocks.getPsbtAsTransaction.mockReturnValue(signedTx);
    mocks.signPsbt.mockResolvedValue(signedTx);
    mocks.signDescriptorPsbt.mockResolvedValue(signedTx);
    mocks.lookOnceMore.mockRejectedValue(new SendRefusedError('locked'));
    await useRpcSignPsbt().onSignPsbt({ inputs: [], approvedCoins });
    const refusal = createRpcErrorResponse('signPsbt', {
      id: requestId,
      error: { code: RpcErrorCode.INVALID_REQUEST, message: RpcErrorMessage.RefusedByWallet },
    });
    expect(mocks.sendMessage.mock.calls).toEqual([[tabId, refusal, { documentId }]]);
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.RequestError, {
      replace: true,
      state: {
        message:
          'The wallet was locked or reloaded after this was signed, so the website got no signature. Start the request again from the site.',
        title: 'Request not completed',
      },
    });
  });

  test('notes nothing itself of a transaction the wallet sends', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockResolvedValue(buildPolicyTx(singleSigDescriptor, [1]));
    mockBroadcastSuccess('cd'.repeat(32));
    await useRpcSignPsbt().onSignPsbt({ inputs: [] });
    // The service worker notes it in the step that sends it.
    expect(mocks.broadcastTx).toHaveBeenCalledTimes(1);
    expect(mocks.noteTransaction).not.toHaveBeenCalled();
  });

  test.each([
    ['a fee that is known by now asks for no report', new FeeKnownError('Known now.'), false],
    ['any other end asks for one', new Error('Not signed.'), undefined],
  ])('a descriptor psbt that is not signed: %s', async (_, error, isToReport) => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: false, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockRejectedValue(error);

    await useRpcSignPsbt().onSignPsbt({ inputs: [], approvedCoins });

    expect(mocks.navigate.mock.calls).toEqual([
      [
        RouteUrls.RequestError,
        { replace: true, state: { message: error.message, title: 'Failed to sign', isToReport } },
      ],
    ]);
  });

  test('responds with an error and navigates when descriptor signing fails', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockRejectedValue(new Error('Ledger rejected'));

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.broadcastTx).not.toHaveBeenCalled();
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      createRpcErrorResponse('signPsbt', {
        id: requestId,
        error: {
          code: RpcErrorCode.INVALID_REQUEST,
          message: RpcErrorMessage.RefusedByWallet,
        },
      }),
      { documentId }
    );
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.RequestError, {
      replace: true,
      state: { message: 'Ledger rejected', title: 'Failed to sign' },
    });
  });

  test('signs no descriptor psbt of a request that was answered', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    await keepAnswerOnClose(requestKey, 'answered', { kind: 'answered' });

    await useRpcSignPsbt().onSignPsbt({ inputs: [], approvedCoins });

    expect(mocks.readEndAgain).toHaveBeenCalledTimes(1);
    expect(mocks.signDescriptorPsbt).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  test('responds without the signed psbt when the broadcast fails', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockResolvedValue(buildPolicyTx(singleSigDescriptor, [1]));
    mocks.broadcastTx.mockImplementation(({ onError }: MockBroadcastTxArgs) =>
      onError?.(new Error('mempool rejected'))
    );

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      createRpcErrorResponse('signPsbt', {
        id: requestId,
        error: { code: 4002, message: 'Failed to broadcast transaction' },
      }),
      { documentId }
    );
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.RequestError, {
      replace: true,
      state: { message: 'mempool rejected', title: 'Failed to broadcast' },
    });
  });

  test('does not tell the person that sending failed when its outcome is unknown', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockResolvedValue(buildPolicyTx(singleSigDescriptor, [1]));
    mocks.broadcastTx.mockImplementation(({ onError }: MockBroadcastTxArgs) =>
      onError?.(new BroadcastOutcomeUnknownError('broadcast HTTP 502: bad gateway'))
    );

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.RequestError, {
      replace: true,
      state: {
        message:
          'Check your activity before you try again. If you send again now, you could pay twice.',
        title: 'The transaction may have been sent',
        isOutcomeUnknown: true,
        of: 'the wallet at the click',
      },
    });
    // Not read again: the window may be on another account or network by then.
    expect(mocks.sentFrom).toHaveBeenCalledTimes(1);
  });

  test.each([
    [new BroadcastOutcomeUnknownError('no answer'), { isOutcomeUnknown: true }],
    [new Error('any other answer'), { isOutcomeUnknown: true }],
    [new SendRefusedError('locked'), { late: 'failed' }],
  ])('says it in few words once the page is gone: %s', async (error, told) => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockResolvedValue(buildPolicyTx(singleSigDescriptor, [1]));
    mocks.broadcastTx.mockImplementation(({ onError }: MockBroadcastTxArgs) => {
      mocks.isOpen.mockReturnValue(false);
      return onError?.(error);
    });

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.RequestError, {
      replace: true,
      state: { ...told, of: 'the wallet at the click' },
    });
  });

  test('says that it was sent once the page is gone, without what was sent', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockResolvedValue(buildPolicyTx(singleSigDescriptor, [1]));
    mocks.broadcastTx.mockImplementation(({ onSuccess }: MockBroadcastTxArgs) => {
      mocks.isOpen.mockReturnValue(false);
      return onSuccess?.('the-txid');
    });

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.RpcSignPsbtSummary, {
      replace: true,
      state: { late: 'sent', of: 'the wallet at the click', txid: 'the-txid' },
    });
  });

  test('says that nothing was sent when the signing fails once the page is gone', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockImplementation(() => {
      mocks.isOpen.mockReturnValue(false);
      return Promise.reject(new Error('no key'));
    });

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.RequestError, {
      replace: true,
      state: { late: 'failed', of: 'the wallet at the click' },
    });
  });

  test('sends the person back to the site when the signature is from before a lock', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockResolvedValue(buildPolicyTx(singleSigDescriptor, [1]));
    mocks.broadcastTx.mockImplementation(({ onError }: MockBroadcastTxArgs) =>
      onError?.(new SendRefusedError('locked'))
    );

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessage.mock.calls[0][1]).toMatchObject({ error: { code: 4002 } });
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.RequestError, {
      replace: true,
      state: {
        message:
          'The wallet was locked or reloaded after this was signed, so nothing was sent. Start the request again from the site.',
        title: 'Failed to broadcast',
      },
    });
  });

  test('finalizes and broadcasts a fully signed non-descriptor psbt', async () => {
    const psbtHex = bytesToHex(buildTransferTx({ signed: false }).toPSBT());
    const signedTx = buildTransferTx({ signed: true });
    const signedPsbtHex = bytesToHex(signedTx.toPSBT());
    setRpcSignPsbtParams({ broadcast: true, psbtHex });
    mocks.getPsbtAsTransaction.mockImplementation((hex: string) =>
      btc.Transaction.fromPSBT(hexToBytes(hex))
    );
    mocks.signPsbt.mockResolvedValue(signedTx);
    const broadcastedTxs = mockBroadcastSuccess('txid-456');

    await useRpcSignPsbt().onSignPsbt({ inputs: [], ...transferTotals });

    expect(broadcastedTxs).toEqual([signedTx.hex]);
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      createRpcSuccessResponse('signPsbt', {
        id: requestId,
        result: { hex: signedPsbtHex, txid: 'txid-456' },
      }),
      { documentId }
    );
    expect(mocks.navigate).toHaveBeenCalledWith(
      RouteUrls.RpcSignPsbtSummary,
      expect.objectContaining({ state: expect.objectContaining({ txId: 'txid-456' }) })
    );
  });

  test('names no fee and no total on the page after sending when the fee is not known', async () => {
    const psbtHex = bytesToHex(buildTransferTx({ signed: false }).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, psbtHex });
    mocks.getPsbtAsTransaction.mockImplementation((hex: string) =>
      btc.Transaction.fromPSBT(hexToBytes(hex))
    );
    mocks.signPsbt.mockResolvedValue(buildTransferTx({ signed: true }));
    mockBroadcastSuccess('txid-456');

    await useRpcSignPsbt().onSignPsbt({ inputs: [], sent: null });

    expect(mocks.navigate).toHaveBeenCalledWith(
      RouteUrls.RpcSignPsbtSummary,
      expect.objectContaining({
        state: { txId: 'txid-456', txLink: { blockchain: 'bitcoin', txId: 'txid-456' } },
      })
    );
  });

  test('names no fee and no total of a descriptor psbt whose details are not known', async () => {
    const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
    mocks.signDescriptorPsbt.mockResolvedValue(buildPolicyTx(singleSigDescriptor, [1]));
    mockBroadcastSuccess('txid-123');

    await useRpcSignPsbt().onSignPsbt({ inputs: [], approvedCoins, sent: null });

    expect(mocks.navigate).toHaveBeenCalledWith(
      RouteUrls.RpcSignPsbtSummary,
      expect.objectContaining({
        state: { txId: 'txid-123', txLink: { blockchain: 'bitcoin', txId: 'txid-123' } },
      })
    );
  });

  test('navigates to an error when the non-descriptor psbt cannot be finalized', async () => {
    const psbtHex = bytesToHex(buildTransferTx({ signed: false }).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, psbtHex });
    mocks.getPsbtAsTransaction.mockImplementation((hex: string) =>
      btc.Transaction.fromPSBT(hexToBytes(hex))
    );
    mocks.signPsbt.mockResolvedValue(buildTransferTx({ signed: false }));

    await useRpcSignPsbt().onSignPsbt({ inputs: [], ...transferTotals });

    expect(mocks.broadcastTx).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith(
      RouteUrls.RequestError,
      expect.objectContaining({
        replace: true,
        state: expect.objectContaining({ title: 'Failed to finalize tx' }),
      })
    );
  });

  test('sends no response at all when broadcast is requested without transfer totals', async () => {
    const psbtHex = bytesToHex(buildTransferTx({ signed: false }).toPSBT());
    setRpcSignPsbtParams({ broadcast: true, psbtHex });
    mocks.getPsbtAsTransaction.mockImplementation((hex: string) =>
      btc.Transaction.fromPSBT(hexToBytes(hex))
    );
    mocks.signPsbt.mockResolvedValue(buildTransferTx({ signed: true }));

    await useRpcSignPsbt().onSignPsbt({ inputs: [] });

    expect(mocks.broadcastTx).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.closeWindow).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  test('rejects the request when the user cancels', async () => {
    const psbtHex = bytesToHex(buildTransferTx({ signed: false }).toPSBT());
    setRpcSignPsbtParams({ broadcast: false, psbtHex });

    await useRpcSignPsbt().onCancel();

    expect(mocks.sendMessage).toHaveBeenCalledWith(
      tabId,
      createRpcErrorResponse('signPsbt', {
        id: requestId,
        error: {
          code: RpcErrorCode.USER_REJECTION,
          message: 'User rejected signing PSBT request',
        },
      }),
      { documentId }
    );
    expect(mocks.closeWindow).toHaveBeenCalled();
  });

  describe('what the page after a sent request shows', () => {
    afterEach(() => {
      mocks.network.mode = 'mainnet';
    });
    const paths = ['a request', 'a request with a policy'] as const;
    interface Sent {
      amount: bigint;
      fee: bigint;
      mode?: string;
      dollars?: number;
    }

    /** Readies the request, and gives what the window hands over with Confirm. */
    function given(path: (typeof paths)[number], { amount, fee, mode = 'mainnet', dollars }: Sent) {
      mocks.network.mode = mode;
      mocks.useCryptoCurrencyMarketDataMeanAverage.mockReturnValue(
        dollars === undefined ? null : { price: createMoney(dollars * 100, 'USD') }
      );
      mockBroadcastSuccess('the-txid');
      if (path === 'a request') {
        const psbtHex = bytesToHex(buildTransferTx({ signed: false }).toPSBT());
        setRpcSignPsbtParams({ broadcast: true, psbtHex });
        mocks.signPsbt.mockResolvedValue(buildTransferTx({ signed: true }));
      } else {
        const psbtHex = bytesToHex(buildPolicyTx(singleSigDescriptor, []).toPSBT());
        setRpcSignPsbtParams({ broadcast: true, descriptor: singleSigDescriptor, psbtHex });
        mocks.signDescriptorPsbt.mockResolvedValue(buildPolicyTx(singleSigDescriptor, [1]));
      }
      return { inputs: [], sent: { total: amount + fee, parts: { sending: amount, fee } } };
    }
    /** What the page after sending is opened with. */
    function page() {
      const [[route, { state }]] = mocks.navigate.mock.calls;
      expect(route).toBe(RouteUrls.RpcSignPsbtSummary);
      expect(state.txLink).toEqual({ blockchain: 'bitcoin', txId: 'the-txid' });
      return state;
    }
    /** The texts with spaces that do not break: every one but the space before a bracket. */
    function inOnePiece(texts: Record<string, string>) {
      return Object.fromEntries(
        Object.entries(texts).map(([key, text]) => [key, text.replace(/ (?!\()/gu, '\u00a0')])
      );
    }

    describe.each(paths)('for %s', path => {
      test('is in sats with the value in dollars when it is small', async () => {
        const sent = given(path, { amount: 5_000n, fee: 500n, dollars: 59_273 });
        await useRpcSignPsbt().onSignPsbt(sent);
        expect(page()).toMatchObject(
          inOnePiece({
            txValue: '5 000 sats',
            txFiatValue: '$2.96',
            txFiatValueSymbol: 'USD',
            totalSpend: '5 500 sats ($3.26)',
            sendingValue: '5 000 sats ($2.96)',
            fee: '500 sats ($0.30)',
          })
        );
      });

      test('is in bitcoin with the value in dollars from 0.01 BTC on', async () => {
        const large = { amount: 8_400_000n, fee: 1_200_000n, dollars: 59_273 };
        const sent = given(path, large);
        await useRpcSignPsbt().onSignPsbt(sent);
        expect(page()).toMatchObject(
          inOnePiece({
            txValue: '0.08400000 BTC',
            txFiatValue: '$4,978.93',
            totalSpend: '0.09600000 BTC ($5,690.21)',
            sendingValue: '0.08400000 BTC ($4,978.93)',
            fee: '0.01200000 BTC ($711.28)',
          })
        );
      });

      test.each([
        ['without a price', {}],
        ['on testnet', { mode: 'testnet', dollars: 59_273 }],
        ['on signet', { mode: 'signet', dollars: 59_273 }],
      ])('has no value in dollars %s', async (_, other) => {
        const sent = given(path, { amount: 5_000n, fee: 500n, ...other });
        await useRpcSignPsbt().onSignPsbt(sent);
        expect(page()).toMatchObject(
          inOnePiece({
            txValue: '5 000 sats',
            txFiatValue: '',
            totalSpend: '5 500 sats',
            sendingValue: '5 000 sats',
            fee: '500 sats',
          })
        );
      });

      test('keeps every digit above 2^53', async () => {
        const large = 2n ** 53n + 1n;
        const sent = given(path, { amount: large, fee: large });
        await useRpcSignPsbt().onSignPsbt(sent);
        expect(page()).toMatchObject(
          inOnePiece({
            txValue: '90 071 992.54740993 BTC',
            totalSpend: '180 143 985.09481986 BTC',
            sendingValue: '90 071 992.54740993 BTC',
            fee: '90 071 992.54740993 BTC',
          })
        );
      });

      test('has the total alone when that is all the window names', async () => {
        const { inputs, sent } = given(path, { amount: 5_000n, fee: 500n, dollars: 59_273 });
        await useRpcSignPsbt().onSignPsbt({ inputs, sent: { ...sent, parts: null } });
        expect(page()).toEqual({
          ...inOnePiece({
            txValue: '5 500 sats',
            txFiatValue: '$3.26',
            txFiatValueSymbol: 'USD',
            totalSpend: '5 500 sats ($3.26)',
          }),
          txId: 'the-txid',
          txLink: { blockchain: 'bitcoin', txId: 'the-txid' },
        });
      });

      test('has no amount when the window names none', async () => {
        const { inputs } = given(path, { amount: 5_000n, fee: 500n });
        await useRpcSignPsbt().onSignPsbt({ inputs, sent: null });
        expect(Object.keys(page())).toEqual(['txId', 'txLink']);
      });
    });
  });
});
