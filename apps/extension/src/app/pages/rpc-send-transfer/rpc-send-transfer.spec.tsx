// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { cleanup, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { RpcSendTransfer } from './rpc-send-transfer';

/* HACK -- Cat21: a site's send request hands the signing account card the
   payment coins the cat probe could not check, so the card reads "Unknown"
   with why instead of the spendable total (the card's own words are pinned in
   signing-account-card.spec.tsx). The screen's collaborators are mocked; the
   card prints what it was given. */

const unchecked = [{ coin: { txid: 'cc', vout: 0 }, cause: 'cat21-ord answered HTTP 503' }];

vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => ({ unchecked }),
}));
vi.mock('@app/features/plain-send-coins/plain-send-coins-notice', () => ({
  PlainSendCoinsNotice: () => null,
}));
vi.mock(
  '@app/features/rpc-stacks-transaction-request/signing-account-card/signing-account-card',
  () => ({
    SigningAccountCard: ({ unchecked: given }: { unchecked?: unknown }) => (
      <pre data-testid="card-unchecked">{JSON.stringify(given)}</pre>
    ),
  })
);
vi.mock('@app/features/fee-editor/fee-editor.context', () => ({
  useFeeEditorContext: () => ({
    availableBalance: createMoney(7_000, 'BTC'),
    isLoadingFees: false,
    marketData: undefined,
    onUserActivatesFeeEditor: () => undefined,
    selectedFee: undefined,
  }),
}));
vi.mock('@app/features/fee-editor/fee-editor', () => ({
  FeeEditor: { Trigger: () => null },
}));
vi.mock('./rpc-send-transfer.context', () => ({
  useRpcSendTransferContext: () => ({
    recipients: [],
    recipientAddresses: [],
    amount: createMoney(1_000, 'BTC'),
    origin: 'https://example.com',
    isLoadingBalance: false,
    tabId: 1,
  }),
}));
const mocks = vi.hoisted(() => ({ endReason: vi.fn((): string | null => null) }));
vi.mock('./use-rpc-send-transfer-actions', () => ({
  useRpcSendTransferActions: () => ({
    approverActions: [],
    endReason: mocks.endReason(),
    isBroadcasting: false,
    isSubmitted: false,
  }),
}));
vi.mock('@app/common/hooks/use-convert-to-fiat-amount', () => ({
  useConvertCryptoCurrencyToFiatAmount: () => () => null,
}));
vi.mock('@app/query/common/compliance-checker/compliance-checker.query', () => ({
  useBreakOnNonCompliantEntity: () => undefined,
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'f', accountIndex: 0 }),
}));
vi.mock('@app/components/account/account-bitcoin-address', () => ({
  AccountBitcoinAddress: () => null,
}));
vi.mock('@app/components/rpc-transaction-request/transaction-recipients.layout', () => ({
  TransactionRecipientsLayout: () => null,
}));
vi.mock('@app/components/rpc-transaction-request/transaction-header', () => ({
  TransactionHeader: () => null,
}));
vi.mock('@app/components/rpc-transaction-request/transaction-wrapper', () => ({
  TransactionWrapper: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@leather.io/ui', async importOriginal => {
  const ui = await importOriginal<object>();
  function Approver({ children }: { children: ReactNode }) {
    return <div>{children}</div>;
  }
  function ApproverActions({ children }: { children: ReactNode }) {
    return <div>{children}</div>;
  }
  return { ...ui, Approver: Object.assign(Approver, { Actions: ApproverActions }) };
});

afterEach(cleanup);

describe('RpcSendTransfer: an unchecked coin', () => {
  it('hands the signing account card the unchecked payment coins', () => {
    render(<RpcSendTransfer />);
    expect(JSON.parse(screen.getByTestId('card-unchecked').textContent ?? '')).toEqual(unchecked);
  });
});

describe('RpcSendTransfer: a request that ended', () => {
  it('says why it is not approved any more', () => {
    mocks.endReason.mockReturnValueOnce('This request was already answered.');
    render(<RpcSendTransfer />);
    expect(screen.getByText('This request was already answered.')).toBeDefined();
  });

  it('says nothing of the kind before', () => {
    render(<RpcSendTransfer />);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toBeNull();
  });
});
