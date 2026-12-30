// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import type { ComponentProps } from 'react';
import { Outlet, Route, Routes } from 'react-router';

import { bytesToHex } from '@noble/hashes/utils';
import { cleanup, render, screen } from '@testing-library/react';
import { psbtOf, segwitPayment, walletWrapper } from '@tests/unit/psbt-signing-wallet';
import { keepLog } from '@tests/unit/stored-log';

import { RouteUrls } from '@shared/route-urls';

import type { TxSigningFlow } from '@app/features/ledger/generic-flows/tx-signing/tx-signing-flow';

import { listenForBitcoinTxLedgerSigning } from './bitcoin-tx-signing-event-listeners';
import { ledgerBitcoinTxSigningRoutes } from './ledger-bitcoin-sign-tx-container';

const mocks = vi.hoisted(() => ({
  sign: vi.fn(),
  signOnDevice: vi.fn<(app: unknown) => Promise<void>>(),
}));
vi.mock('pino', async () => (await import('@tests/unit/stored-log')).pinoOfTheBrowser());
vi.mock('@app/common/initial-search-params', () => ({
  initialSearchParams: new URLSearchParams(),
}));
vi.mock('@leather.io/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  delay: () => Promise.resolve(),
}));
vi.mock('@app/features/ledger/generic-flows/tx-signing/use-ledger-sign-tx', () => ({
  useLedgerSignTx: ({
    signTransactionWithDevice,
  }: {
    signTransactionWithDevice(app: unknown): Promise<void>;
  }) => {
    mocks.signOnDevice.mockImplementation(signTransactionWithDevice);
    return { awaitingDeviceConnection: false };
  },
}));
vi.mock('@app/features/ledger/generic-flows/tx-signing/tx-signing-flow', async () => {
  const { LedgerTxSigningProvider } = await import(
    '@app/features/ledger/generic-flows/tx-signing/ledger-sign-tx.context'
  );
  return {
    TxSigningFlow: ({ context }: Pick<ComponentProps<typeof TxSigningFlow>, 'context'>) => (
      <LedgerTxSigningProvider value={context}>
        <Outlet />
      </LedgerTxSigningProvider>
    ),
  };
});
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin.hooks', () => ({
  useSignLedgerBitcoinTx: () => mocks.sign,
}));
vi.mock('@app/features/ledger/generic-steps/broadcast-error/broadcast-error', () => ({
  LedgerBroadcastError: () => null,
}));
vi.mock('lottie-react', () => ({ default: () => null }));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({}) }));
vi.mock('./use-sign-ledger-descriptor-tx', () => ({ useSignLedgerDescriptorTx: () => vi.fn() }));
vi.mock('@app/features/ledger/hooks/use-ledger-analytics.hook', () => ({
  useLedgerAnalytics: () => ({ transactionSignedOnLedgerRejected: () => undefined }),
}));

const psbt = bytesToHex(
  psbtOf([
    {
      txid: 'ab'.repeat(32),
      index: 0,
      witnessUtxo: { script: segwitPayment().script, amount: 5_000n },
    },
  ]).toPSBT()
);

function openLedgerFlow() {
  const Wrapper = walletWrapper({
    type: 'ledger',
    initialEntries: [
      { pathname: `/${RouteUrls.ConnectLedger}`, state: { tx: psbt, inputsToSign: [] } },
    ],
  });
  render(
    <Wrapper>
      <Routes>
        <Route path="/">{ledgerBitcoinTxSigningRoutes}</Route>
      </Routes>
    </Wrapper>
  );
}

afterEach(() => cleanup());

const declined = 'The operation on device was rejected';

describe('a signature the Ledger does not make', () => {
  it.each([
    ['a failure', 'Input 1 was not signed by the Ledger', 'Input 1 was not signed by the Ledger'],
    ['a "no" on the device', 'Ledger device: denied (0x6985)', declined],
  ])('shows the reason of %s and settles the request once', async (_, message, reason) => {
    mocks.sign.mockRejectedValue(new Error(message));
    const settled = vi.fn();
    void listenForBitcoinTxLedgerSigning(psbt).catch(settled);
    openLedgerFlow();

    await mocks.signOnDevice({ transport: { close: () => Promise.resolve() } });

    expect(await screen.findByText(reason)).toBeTruthy();
    expect(settled.mock.calls).toEqual([[new Error(reason)]]);
  });

  it('leaves the kind of an error of the device in the stored log, and nothing else of it', async () => {
    const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
    const lines = keepLog();
    const error = Object.assign(new Error(`Ledger device: 51000 sats to ${address}`), {
      name: 'TransportStatusError',
      paidTo: address,
    });
    mocks.sign.mockRejectedValue(error);
    void listenForBitcoinTxLedgerSigning(psbt).catch(() => undefined);
    openLedgerFlow();
    await mocks.signOnDevice({ transport: { close: () => Promise.resolve() } });
    await vi.waitFor(() => expect(lines()).not.toEqual([]));
    vi.unstubAllGlobals();
    expect(lines()).toEqual([
      ['error', 'Unable to sign tx with ledger', { error: 'TransportStatusError' }],
    ]);
  });
});
