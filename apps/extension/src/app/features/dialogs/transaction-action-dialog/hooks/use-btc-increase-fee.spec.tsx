// @vitest-environment jsdom
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { sendingWorker } from '@tests/unit/sending-worker';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { sendOverPort } from '@shared/cat21/send-messages';

import { otherOwnerText } from '@app/common/nothing-signed';
import {
  assetDetails,
  cleanScan,
  hasAssets,
} from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import { useKeptMessages } from '@app/features/toasts/use-kept-messages';

import {
  generatorPublicKey as PUBLIC_KEY,
  signedTransaction,
} from './original-transaction.fixtures';
import { useBtcIncreaseFee } from './use-btc-increase-fee';

/**
 * The fee bump replaces a pending transaction with one that spends exactly the
 * original's inputs and pays the higher fee out of its change: it adds no
 * coin, so it cannot spend a coin carrying an asset that the original did not
 * already spend (HARD RULE #2). The account's coin set holds an extra coin the
 * replacement must not take. Submitting checks the inputs afresh and signs
 * nothing unless they are clean. Mocked at the hook's collaborators: the
 * account, the coin set and the transactions its coins come from, the wallet's
 * own copy of the original, the content scan, the fee rates, the signer and the
 * broadcast. The signatures of the original are checked in cat21-bump-guard.spec.ts:
 * the library that does it does not load in jsdom.
 */

const payment = btc.p2wpkh(PUBLIC_KEY, btc.NETWORK);
const OWN_ADDRESS = payment.address ?? '';
const RECIPIENT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

/** Another account of the wallet, with a coin of its own. */
const otherPublicKey = hex.decode(
  '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'
);
const otherPayment = btc.p2wpkh(otherPublicKey, btc.NETWORK);
const OTHER_ADDRESS = otherPayment.address ?? '';

const ORIGINAL_INPUT = { txid: 'a'.repeat(64), vout: 1, value: 80_000 };
const EXTRA_COIN = { txid: 'b'.repeat(64), vout: 0, value: 500_000 };

const ownAddresses = vi.hoisted(() => ({ current: new Set<string>() }));
const collaborators = vi.hoisted(() => ({
  readFreshUtxos: vi.fn(),
  classify: vi.fn(),
  sign: vi.fn(),
  broadcast: vi.fn(),
  readDescendants: vi.fn(),
  toastError: vi.fn(),
  toastKeep: vi.fn(),
  toastEndKept: vi.fn(),
  invalidateQueries: vi.fn(),
  bitcoinMode: { current: 'mainnet' },
  sentFrom: vi.fn(() => 'the wallet at the click'),
  isOtherAccount: { current: false },
  sentBytes: vi.fn(),
  named: { current: { descendants: [{ txid: 'e'.repeat(64), feeSats: 0 }], feeSats: 0 } },
  verify: vi.fn(),
  createReplacement: vi.fn<(locktime: number) => btc.Transaction>(),
}));

vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@app/routes/hooks/use-send-result', () => ({ useSentFrom: () => collaborators.sentFrom }));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({
    id: 'mainnet',
    name: 'Mainnet',
    chain: {
      bitcoin: { mode: collaborators.bitcoinMode.current, bitcoinUrl: 'https://esplora.test/api' },
    },
  }),
}));
vi.mock('@app/features/plain-send-coins/classify-coin', () => ({
  classifyReplacedInputAt: collaborators.classify,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-keychain', () => ({
  useBitcoinScureLibNetworkConfig: () => btc.NETWORK,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentAccountNativeSegwitIndexZeroPayer: () => ({
    address: collaborators.isOtherAccount.current ? OTHER_ADDRESS : OWN_ADDRESS,
    publicKey: collaborators.isOtherAccount.current ? otherPublicKey : PUBLIC_KEY,
    keyOrigin: 'abcd1234/84h/0h/0h/0/0',
  }),
}));
vi.mock('@shared/cat21/send-messages', async importOriginal => ({
  ...(await importOriginal<object>()),
  askSentBytes: collaborators.sentBytes,
}));
vi.mock('@app/features/psbt-signer/existing-signature', () => ({
  ecdsaSighashOf: (signature: Uint8Array) => signature.at(-1),
  verifyEcdsa: collaborators.verify,
}));
vi.mock('@app/features/psbt-signer/coin-on-network', () => ({
  readCoinsOnNetwork: (coins: { outpoint: string }[]) =>
    Promise.resolve(new Map(coins.map(({ outpoint }) => [outpoint, { state: 'found' }]))),
}));
vi.mock('./cat21-rbf-descendants', async importOriginal => ({
  ...(await importOriginal<object>()),
  readEvictableDescendants: collaborators.readDescendants,
}));
vi.mock('./cat21-rbf-replacement', async importOriginal => {
  const real = await importOriginal<typeof import('./cat21-rbf-replacement')>();
  collaborators.createReplacement.mockImplementation(real.createLocktimePreservingReplacement);
  return { ...real, createLocktimePreservingReplacement: collaborators.createReplacement };
});
vi.mock('./use-own-addresses', () => ({ useReadOwnAddresses: () => () => ownAddresses.current }));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-payer', () => ({
  useBitcoinPayerFromInput: () => () => ({
    address: collaborators.isOtherAccount.current ? OTHER_ADDRESS : OWN_ADDRESS,
    payment: { script: (collaborators.isOtherAccount.current ? otherPayment : payment).script },
    publicKey: collaborators.isOtherAccount.current ? otherPublicKey : PUBLIC_KEY,
    keyOrigin: 'abcd1234/84h/0h/0h/0/0',
  }),
}));
vi.mock('@leather.io/crypto', () => ({ keyOriginToDerivationPath: () => "m/84'/0'/0'/0/0" }));
vi.mock('@leather.io/bitcoin', async () => {
  const { Address, NETWORK, OutScript } = await import('@scure/btc-signer');
  return {
    getAddressFromOutScript: (script: Uint8Array) =>
      Address(NETWORK).encode(OutScript.decode(script)),
  };
});
vi.mock('@leather.io/services', () => ({
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentNativeSegwitUtxos: () => ({
    readFreshUtxos: collaborators.readFreshUtxos,
    refetchUtxos: () => Promise.resolve(),
  }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin.hooks', () => ({
  useSignBitcoinTx: () => collaborators.sign,
}));
vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBitcoinBroadcastTransaction: () => ({
    broadcastTx: collaborators.broadcast,
    isBroadcasting: false,
  }),
}));
vi.mock('@app/query/bitcoin/fees/bitcoin-fee-rates.hooks', () => ({
  useBitcoinFeeRates: () => ({ data: undefined }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({
  useToast: () => ({
    error: collaborators.toastError,
    success: vi.fn(),
    keep: collaborators.toastKeep,
    endKept: collaborators.toastEndKept,
  }),
}));
vi.mock('@app/common/persistence', () => ({
  queryClient: { invalidateQueries: collaborators.invalidateQueries },
}));
vi.mock('@app/components/bitcoin-custom-fee/hooks/use-bitcoin-custom-fee', () => ({
  MAX_FEE_RATE_MULTIPLIER: 50,
}));
vi.mock('./use-replacement-descendants', () => ({
  replacementDescendantsKey: 'cat21-replacement-descendants',
  useReplacementDescendants: () => ({ status: 'known', ...collaborators.named.current }),
}));

/** A transaction of the account as the wallet kept it. */
function sent({
  inputs = [ORIGINAL_INPUT],
  recipient = 30_000,
  change = 49_000,
}: { inputs?: (typeof ORIGINAL_INPUT)[]; recipient?: number; change?: number } = {}) {
  return signedTransaction({
    locktime: 21,
    inputs,
    outputs: [
      { address: RECIPIENT, value: recipient },
      { address: OWN_ADDRESS, value: change },
    ],
  });
}
type Sent = ReturnType<typeof sent>;
const original = sent();

/** The coin set as the network has it: the original's input is spent by the original. */
const coinSet = {
  available: [{ ...EXTRA_COIN, address: OWN_ADDRESS, path: '', keyOrigin: '' }],
  outbound: [{ ...ORIGINAL_INPUT, address: OWN_ADDRESS, path: '', keyOrigin: '' }],
};

const queryClient = new QueryClient();

function answerEveryRead({ rawTx }: Sent) {
  collaborators.sentBytes.mockResolvedValue(rawTx);
  collaborators.verify.mockReturnValue('valid');
  collaborators.readFreshUtxos.mockResolvedValue(coinSet);
  collaborators.classify.mockResolvedValue(cleanScan);
  collaborators.readDescendants.mockResolvedValue({ status: 'known', descendants: [], feeSats: 0 });
  // The generator point's private key is 1.
  collaborators.sign.mockImplementation((psbt: Uint8Array) => {
    const signed = btc.Transaction.fromPSBT(psbt);
    signed.sign(hex.decode('1'.padStart(64, '0')));
    return Promise.resolve(signed);
  });
}
interface ErrorEnd {
  onError(error: Error): void;
}
function openBump({ txid }: Sent) {
  return renderHook(() => useBtcIncreaseFee(txid), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

function renderBump(tx: Sent) {
  answerEveryRead(tx);
  return openBump(tx);
}

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.clearAllMocks();
  collaborators.broadcast.mockReset();
  collaborators.bitcoinMode.current = 'mainnet';
  collaborators.isOtherAccount.current = false;
});

describe('useBtcIncreaseFee', () => {
  it('the replacement spends exactly the original inputs and adds no coin', async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    await result.current.onSubmit({ feeRate: '10' }, () => '10');
    expect(collaborators.sentBytes).toHaveBeenCalledWith(
      expect.anything(),
      'mainnet',
      original.txid
    );
    expect(collaborators.toastError).not.toHaveBeenCalled();
    expect(collaborators.broadcast).toHaveBeenCalledTimes(1);
    const [{ tx: raw, replacedTxid }] = collaborators.broadcast.mock.calls[0];
    expect(replacedTxid).toBe(original.txid);
    const tx = btc.Transaction.fromRaw(hex.decode(raw));
    const inputs = Array.from({ length: tx.inputsLength }, (_, i) => tx.getInput(i));
    expect(inputs.map(input => [hex.encode(input.txid ?? new Uint8Array()), input.index])).toEqual([
      [ORIGINAL_INPUT.txid, ORIGINAL_INPUT.vout],
    ]);
    expect(tx.lockTime).toBe(21);
    // The recipient's output is untouched; the change alone pays.
    expect(tx.getOutput(0).amount).toBe(30_000n);
    expect(Number(tx.getOutput(1).amount)).toBeLessThan(49_000);
  });

  it('says what it is doing, then that the fee may be raised', async () => {
    const { result } = renderBump(original);
    expect(result.current.bumpCheck).toEqual({ status: 'checking' });
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
  });

  it('checks again on Submit: an asset found since the dialog opened signs nothing', async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    collaborators.classify.mockResolvedValue(hasAssets(assetDetails.cat));
    await result.current.onSubmit({ feeRate: '10' }, () => '10');
    expect(collaborators.toastError).toHaveBeenCalledWith(
      'The fee of this transaction cannot be raised, because it could move or lose a cat, an inscription, a rune or a rare sat.'
    );
    expect(collaborators.sign).not.toHaveBeenCalled();
    expect(collaborators.broadcast).not.toHaveBeenCalled();
  });

  it("asks who spends each input of this transaction at the network's own bitcoin API", async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    expect(
      collaborators.classify.mock.calls.map(([outpoint, , options]) => [outpoint, options])
    ).toEqual([
      [
        `${ORIGINAL_INPUT.txid}:${ORIGINAL_INPUT.vout}`,
        expect.objectContaining({
          esploraApiUrl: 'https://esplora.test/api',
          pendingTxid: original.txid,
        }),
      ],
    ]);
  });

  it.each([
    [
      'confirmed',
      { spentBy: original.txid, height: 850_000 },
      'The fee cannot be raised any more, because this transaction has confirmed.',
    ],
    [
      'replaced',
      { spentBy: 'e'.repeat(64), height: null },
      'The fee cannot be raised any more, because another transaction has replaced this one.',
    ],
    [
      'gone from the server',
      { spentBy: null, height: null },
      'The fee cannot be raised right now, because the server does not know this transaction.',
    ],
  ])(
    'a transaction %s while the dialog was open signs nothing and says so',
    async (_, answer, message) => {
      const { result } = renderBump(original);
      await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
      collaborators.classify.mockResolvedValue(answer);
      await result.current.onSubmit({ feeRate: '10' }, () => '10');
      expect(collaborators.toastError).toHaveBeenCalledWith(message);
      expect(collaborators.sign).not.toHaveBeenCalled();
      expect(collaborators.broadcast).not.toHaveBeenCalled();
    }
  );

  it('checks again on Submit: a transaction that spends from it since signs nothing', async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    collaborators.readDescendants.mockResolvedValue({
      status: 'blocked',
      reason: 'own-spend',
      detail: 'd'.repeat(64),
    });
    await result.current.onSubmit({ feeRate: '10' }, () => '10');
    expect(collaborators.toastError).toHaveBeenCalledWith(
      'The fee of this transaction cannot be raised, because your later transaction dddddddd…dddddddd spends from it.'
    );
    expect(collaborators.sign).not.toHaveBeenCalled();
  });

  it.each<[string, Error, string[], string[]]>([
    [
      'says that it may have been sent when that is not known',
      new BroadcastOutcomeUnknownError('broadcast HTTP 502: an error, it failed'),
      [],
      ['The transaction may have been sent. Check your activity before you try again.'],
    ],
    ['shows any other error as it is', new Error('insufficient fee'), ['insufficient fee'], []],
  ])('%s', async (_, error, errors, messages) => {
    collaborators.broadcast.mockImplementationOnce((args: { onError(e: Error): void }) =>
      Promise.resolve(args.onError(error))
    );
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    const submitted = result.current.onSubmit({ feeRate: '10' }, () => '10');
    // Read at the click, whatever the wallet shows by the time of the answer.
    expect(collaborators.sentFrom).toHaveBeenCalledTimes(1);
    await submitted;
    expect(collaborators.sentFrom).toHaveBeenCalledTimes(1);
    const [{ tx: raw }] = collaborators.broadcast.mock.calls[0];
    // About the transaction and the one that takes its place.
    const txids = [original.txid, btc.Transaction.fromRaw(hex.decode(raw)).id];
    expect(collaborators.toastError.mock.calls.flat()).toEqual(errors);
    expect(collaborators.toastKeep.mock.calls.flat()).toEqual(
      messages.map(message => ({ message, txids, sentFrom: 'the wallet at the click' }))
    );
    expect(collaborators.toastEndKept).not.toHaveBeenCalled();
  });

  it('says the same when the node turns down only a later try of the same replacement', async () => {
    const answers = [
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => Promise.resolve(new Response('min relay fee not met', { status: 400 })),
    ];
    const post = vi.fn(() => answers[post.mock.calls.length - 1]());
    const { connect } = sendingWorker(post);
    collaborators.broadcast.mockImplementation(
      ({ tx, replacedTxid, onError }: Record<'tx' | 'replacedTxid', string> & ErrorEnd) =>
        sendOverPort(connect, {
          rawTx: tx,
          accountId: 'abcd1234:0',
          isAccountNamedByRequest: false,
          unlockId: null,
          walletId: 'this wallet',
          networkId: 'mainnet',
          isNetworkNamedBySite: false,
          replacedTxid,
        }).then(() => undefined, onError)
    );
    for (let count = 1; count <= 2; count++) {
      const { result } = renderBump(original);
      await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
      await result.current.onSubmit({ feeRate: '10' }, () => '10');
      expect(post).toHaveBeenCalledTimes(count);
      expect(collaborators.toastKeep).toHaveBeenCalledTimes(count);
    }
    const [first, second] = collaborators.toastKeep.mock.calls;
    expect(second).toEqual(first);
    expect(collaborators.toastError).not.toHaveBeenCalled();
  });

  it('takes the message of an earlier try away once a transaction was sent', async () => {
    collaborators.broadcast.mockImplementationOnce((args: { onSuccess(txid: string): unknown }) =>
      Promise.resolve(args.onSuccess('d'.repeat(64)))
    );
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    await result.current.onSubmit({ feeRate: '10' }, () => '10');
    expect(collaborators.toastEndKept.mock.calls).toEqual([[original.txid]]);
    expect(collaborators.toastKeep).not.toHaveBeenCalled();
  });

  it('keeps the message while only another waiting transaction is replaced', async () => {
    const shown = renderHook(() => useKeptMessages());
    collaborators.toastKeep.mockImplementation(kept => act(() => shown.result.current.keep(kept)));
    collaborators.toastEndKept.mockImplementation(txid =>
      act(() => shown.result.current.endKept(txid))
    );
    type Ends = Record<'onError' | 'onSuccess', (end: unknown) => unknown>;
    async function raiseFee(tx: Sent, end: (ends: Ends) => unknown) {
      collaborators.broadcast.mockImplementationOnce(async (ends: Ends) => {
        await end(ends);
      });
      const { result } = renderBump(tx);
      await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
      await result.current.onSubmit({ feeRate: '10' }, () => '10');
      return shown.result.current.kept.length;
    }
    const other = sent({ recipient: 30_001, change: 48_999 });
    function isOpen({ onError }: Ends) {
      return onError(new BroadcastOutcomeUnknownError('no answer'));
    }
    function isSent({ onSuccess }: Ends) {
      return onSuccess('d'.repeat(64));
    }

    expect(await raiseFee(original, isOpen)).toBe(1);
    expect(await raiseFee(other, isSent)).toBe(1);
    expect(await raiseFee(original, ({ onError }) => onError(new Error('refused')))).toBe(1);
    expect(await raiseFee(original, isSent)).toBe(0);
  });

  it("walks the original's outputs with the wallet's own addresses", async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    const [txid, outputs, , readOwnAddresses] = collaborators.readDescendants.mock.calls[0];
    expect([txid, outputs]).toEqual([original.txid, 2]);
    expect(readOwnAddresses()).toBe(ownAddresses.current);
  });

  it('a dialog closed during the check on Submit signs nothing', async () => {
    const { result, unmount } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    const scan = Promise.withResolvers<typeof cleanScan>();
    collaborators.classify.mockReturnValue(scan.promise);
    const submitted = result.current.onSubmit({ feeRate: '10' }, () => '10');
    await waitFor(() => expect(collaborators.classify).toHaveBeenCalledTimes(2));
    unmount();
    scan.resolve(cleanScan);
    await submitted;
    expect(collaborators.sign).not.toHaveBeenCalled();
    expect(collaborators.broadcast).not.toHaveBeenCalled();
    expect(collaborators.toastError).not.toHaveBeenCalled();
  });

  it.each(['its first check', 'the check on Submit'])(
    'gives up the coin checks of a dialog that is closed during %s',
    async during => {
      const { result, unmount } = renderBump(original);
      if (during === 'the check on Submit') {
        await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
        collaborators.classify.mockClear();
      }
      const scan = Promise.withResolvers<typeof cleanScan>();
      collaborators.classify.mockReturnValue(scan.promise);
      const submitted =
        during === 'the check on Submit'
          ? result.current.onSubmit({ feeRate: '10' }, () => '10')
          : null;
      await waitFor(() => expect(collaborators.classify).toHaveBeenCalledTimes(1));
      const signal: unknown = collaborators.classify.mock.calls[0][2]?.signal;
      if (!(signal instanceof AbortSignal)) throw new Error('the check names no signal');
      expect(signal.aborted).toBe(false);
      unmount();
      expect(signal.aborted).toBe(true);
      scan.resolve(cleanScan);
      await submitted;
      expect(collaborators.sign).not.toHaveBeenCalled();
    }
  );

  it('a dialog closed while the coins are read and opened again checks afresh', async () => {
    answerEveryRead(original);
    const read = Promise.withResolvers<typeof coinSet>();
    collaborators.readFreshUtxos.mockReturnValue(read.promise);
    // A check whose caller has gone is rejected, as `classifyReplacedInputAt` does.
    function classifyForCaller(
      _outpoint: string,
      _indexes: unknown,
      { signal }: { signal: AbortSignal }
    ) {
      return signal.aborted
        ? Promise.reject(new Error('The coin check was given up.'))
        : Promise.resolve(cleanScan);
    }
    collaborators.classify.mockImplementation(classifyForCaller);
    const closed = openBump(original);
    await waitFor(() => expect(collaborators.readFreshUtxos).toHaveBeenCalledTimes(1));
    closed.unmount();

    const { result } = openBump(original);
    read.resolve(coinSet);
    await waitFor(() => expect(result.current.bumpCheck.status).not.toBe('checking'));
    expect(result.current.bumpCheck.status).toBe('allowed');
    expect(collaborators.readFreshUtxos).toHaveBeenCalledTimes(2);
  });

  it('a coin read that fails on Submit signs nothing', async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    collaborators.readFreshUtxos.mockRejectedValue(new Error('funding-read-failed: HTTP 503'));
    await result.current.onSubmit({ feeRate: '10' }, () => '10');
    expect(collaborators.toastError).toHaveBeenCalledWith(
      'The fee cannot be raised right now, because the coins of this transaction could not be checked. Try again in a moment.'
    );
    expect(collaborators.sign).not.toHaveBeenCalled();
  });

  it.each(['testnet', 'signet'])('refuses on %s, which has no content index', async mode => {
    collaborators.bitcoinMode.current = mode;
    const { result } = renderBump(original);
    await waitFor(() =>
      expect(result.current.bumpCheck).toMatchObject({ reason: 'not-checkable-here' })
    );
    await result.current.onSubmit({ feeRate: '10' }, () => '10');
    expect(collaborators.sign).not.toHaveBeenCalled();
  });

  /** The fee of the one broadcast transaction: what its inputs leave over. */
  function paidSats(inputs: { value: number }[]): number {
    expect(collaborators.broadcast).toHaveBeenCalledTimes(1);
    const [{ tx: raw }] = collaborators.broadcast.mock.calls[0];
    const tx = btc.Transaction.fromRaw(hex.decode(raw));
    let out = 0;
    for (let i = 0; i < tx.outputsLength; i++) out += Number(tx.getOutput(i).amount);
    return inputs.reduce((sum, input) => sum + input.value, 0) - out;
  }

  const secondInput = { txid: 'd'.repeat(64), vout: 3, value: 7_000 };
  const twoInputs = sent({ inputs: [ORIGINAL_INPUT, secondInput], change: 49_000 });

  it.each([
    ['a whole rate', original, [ORIGINAL_INPUT], '10', 1_420],
    ['a fractional rate', original, [ORIGINAL_INPUT], '10.013', 1_422],
    ['a fractional rate over two inputs', twoInputs, [ORIGINAL_INPUT, secondInput], '50.7', 10_647],
  ])('the fee shown is the fee paid: %s', async (_name, tx, inputs, feeRate, sats) => {
    const { result } = renderBump(tx);
    collaborators.readFreshUtxos.mockResolvedValue({
      ...coinSet,
      outbound: inputs.map(coin => ({ ...coin, address: OWN_ADDRESS, path: '', keyOrigin: '' })),
    });
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    expect(result.current.quoteFee(feeRate)).toEqual({ feeSats: sats, error: null });
    await result.current.onSubmit({ feeRate }, () => feeRate);
    expect(collaborators.toastError).not.toHaveBeenCalled();
    expect(paidSats(inputs)).toBe(sats);
  });

  it('another rate in the field after the check signs nothing and says the fee changed', async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    await act(() => result.current.onSubmit({ feeRate: '10' }, () => '11'));
    expect(result.current.heldBack).toBe('fee-changed');
    expect(collaborators.sign).not.toHaveBeenCalled();
    expect(collaborators.broadcast).not.toHaveBeenCalled();

    await act(() => result.current.onSubmit({ feeRate: '11' }, () => '11'));
    expect(result.current.heldBack).toBeNull();
    expect(paidSats([ORIGINAL_INPUT])).toBe(1_562);
  });

  it('a rate that no longer pays for what the replacement evicts signs nothing and is read again', async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    collaborators.readDescendants.mockResolvedValue({
      status: 'known',
      descendants: [{ txid: 'e'.repeat(64), feeSats: 900 }],
      feeSats: 900,
    });
    await act(() => result.current.onSubmit({ feeRate: '10' }, () => '10'));
    expect(result.current.heldBack).toBe('fee-changed');
    expect(collaborators.sign).not.toHaveBeenCalled();
    expect(collaborators.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['cat21-replacement-descendants'],
    });
  });

  it('a transaction the dialog did not name signs nothing at the same fee, and is read anew', async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    collaborators.readDescendants.mockResolvedValue({
      status: 'known',
      descendants: [
        { txid: 'e'.repeat(64), feeSats: 0 },
        { txid: 'f'.repeat(64), feeSats: 0 },
      ],
      feeSats: 0,
    });
    await act(() => result.current.onSubmit({ feeRate: '10' }, () => '10'));
    expect(result.current.heldBack).toBe('evicts-more');
    expect(collaborators.sign).not.toHaveBeenCalled();
    expect(collaborators.toastError).not.toHaveBeenCalled();
    expect(collaborators.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['cat21-replacement-descendants'],
    });
  });

  it('a named transaction that is gone since does not stop the replacement', async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    // `answerEveryRead` answers that nothing spends it any more.
    await act(() => result.current.onSubmit({ feeRate: '10' }, () => '10'));
    expect(result.current.heldBack).toBeNull();
    expect(paidSats([ORIGINAL_INPUT])).toBe(1_420);
  });

  it.each([
    ['a change that would fall below its dust floor', '351'],
    ['no number', '0x10'],
    ['an empty field', ''],
  ])('%s has no fee to show and signs nothing', async (_name, feeRate) => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    expect(result.current.quoteFee(feeRate)).toMatchObject({ feeSats: null });
    await result.current.onSubmit({ feeRate }, () => feeRate);
    expect(collaborators.sign).not.toHaveBeenCalled();
  });

  const elsewhere: [string, () => void][] = [
    ['account', () => void (collaborators.isOtherAccount.current = true)],
    ['network', () => void (collaborators.bitcoinMode.current = 'testnet4')],
  ];
  it.each(elsewhere)('signs nothing once the wallet is on another %s', async (_what, change) => {
    const { result, rerender } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    change();
    collaborators.readFreshUtxos.mockResolvedValue({
      available: [{ ...EXTRA_COIN, address: OTHER_ADDRESS, path: '', keyOrigin: '' }],
      outbound: [],
    });
    rerender();
    await act(() => result.current.onSubmit({ feeRate: '10' }, () => '10'));
    expect(collaborators.sign).not.toHaveBeenCalled();
    expect(collaborators.broadcast).not.toHaveBeenCalled();
  });

  it('sends nothing and says why when the signature is refused for another account', async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    collaborators.sign.mockRejectedValue(new Error(otherOwnerText));
    await result.current.onSubmit({ feeRate: '10' }, () => '10');
    expect(collaborators.toastError).toHaveBeenCalledWith(otherOwnerText);
    expect(collaborators.broadcast).not.toHaveBeenCalled();
  });

  it('shows and signs no fee before the wallet stands behind the original', async () => {
    const { result } = renderBump(original);
    expect(result.current.originalFeeSats).toBeNull();
    expect(result.current.minimumFeeRate).toBeNull();
    expect(result.current.quoteFee('10')).toMatchObject({ feeSats: null });
    await result.current.onSubmit({ feeRate: '10' }, () => '10');
    expect(collaborators.sign).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.originalFeeSats).toBe(1_000));
    expect(result.current.minimumFeeRate).not.toBeNull();
  });

  it('checks again on Submit: a signature that no longer holds signs nothing', async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    collaborators.verify.mockReturnValue('invalid');
    await result.current.onSubmit({ feeRate: '10' }, () => '10');
    expect(collaborators.toastError).toHaveBeenCalledWith(
      'The fee of this transaction cannot be raised, because this wallet did not sign all of it in the usual way.'
    );
    expect(collaborators.sign).not.toHaveBeenCalled();
  });

  function withoutLocktime() {
    return new btc.Transaction();
  }
  function withAnOutputMore(locktime: number) {
    const tx = new btc.Transaction({ lockTime: locktime });
    tx.addOutput({ script: payment.script, amount: 600n });
    return tx;
  }
  it.each([
    ['another locktime than the original', withoutLocktime, /locktime/i],
    [
      'another fee than the one shown',
      withAnOutputMore,
      /^The fee of the replacement is not the fee shown. Nothing was signed.$/,
    ],
  ])('a replacement with %s is not signed', async (_name, create, message) => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    collaborators.createReplacement.mockImplementationOnce(create);
    await result.current.onSubmit({ feeRate: '10' }, () => '10');
    expect(collaborators.createReplacement.mock.calls).toEqual([[21]]);
    expect(collaborators.toastError.mock.calls).toEqual([[expect.stringMatching(message)]]);
    expect(collaborators.sign).not.toHaveBeenCalled();
    expect(collaborators.broadcast).not.toHaveBeenCalled();
  });

  it('names the bytes it stands behind, and whether a server gave them', async () => {
    const kept = renderBump(original).result;
    expect(kept.current.original).toBeNull();
    await waitFor(() => expect(kept.current.original?.txid).toBe(original.txid));
    expect(kept.current.isReadFromServer).toBe(false);
    cleanup();
    queryClient.clear();

    answerEveryRead(original);
    collaborators.sentBytes.mockResolvedValue(null);
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(original.rawTx)));
    const { result } = openBump(original);
    await waitFor(() => expect(result.current.original?.txid).toBe(original.txid));
    expect(result.current.isReadFromServer).toBe(true);
    vi.unstubAllGlobals();
  });

  it('reads the bytes once: what the dialog opened with is what Submit replaces', async () => {
    const { result } = renderBump(original);
    await waitFor(() => expect(result.current.bumpCheck.status).toBe('allowed'));
    collaborators.sentBytes.mockResolvedValue(sent({ recipient: 1_000, change: 78_000 }).rawTx);
    await result.current.onSubmit({ feeRate: '10' }, () => '10');
    expect(collaborators.sentBytes).toHaveBeenCalledTimes(1);
    const [{ tx: raw }] = collaborators.broadcast.mock.calls[0];
    expect(btc.Transaction.fromRaw(hex.decode(raw)).getOutput(0).amount).toBe(30_000n);
  });
});
