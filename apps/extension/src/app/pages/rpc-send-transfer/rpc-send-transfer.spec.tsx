// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import type { ReactNode } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { EndOfRequestSelectors } from '@tests/selectors/requests.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import {
  assetDetails,
  coin,
  paymentAddress,
} from '@app/features/plain-send-coins/plain-send-coins.fixtures';

import { RpcSendTransfer } from './rpc-send-transfer';

/* HACK -- Cat21: a site's send request hands the signing account card the
   payment coins the cat probe could not check, so the card reads "Unknown"
   with why instead of the spendable total (the card's own words are pinned in
   signing-account-card.spec.tsx). The screen's collaborators are mocked; the
   card prints what it was given. */

const unchecked = [{ coin: { txid: 'cc', vout: 0 }, cause: 'cat21-ord answered HTTP 503' }];

vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => ({
    status: 'ready',
    contentCheck: 'checked',
    spendable: [],
    keptOut: { assets: [], unknown: [], scanning: [] },
    held: null,
    unchecked,
    ...mocks.coins,
  }),
}));
vi.mock('@app/features/plain-send-coins/plain-send-coins-notice', () => ({
  PlainSendCoinsNotice: () => null,
}));
vi.mock('@app/components/rpc-transaction-request/signing-account-card', () => ({
  SigningAccountCard: ({ unchecked: given }: { unchecked?: unknown }) => (
    <pre data-testid="card-unchecked">{JSON.stringify(given)}</pre>
  ),
}));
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
    recipients: mocks.recipients,
    recipientAddresses: [],
    amount: createMoney(1_000, 'BTC'),
    origin: 'https://example.com',
    isLoadingBalance: false,
    tabId: 1,
  }),
}));
const mocks = vi.hoisted(() => {
  const unchanged: Record<string, unknown> = {
    shownFee: null,
    shownRate: 2,
    droppedChange: 0,
    change: null,
    isWaitingForRates: false,
    isNotCovered: false,
    buildFailure: null,
    buildAgain: vi.fn(),
    setEnd: vi.fn(),
    setContent: vi.fn(),
    setBar: vi.fn(),
    isToScroll: false,
    endId: 'end',
    earlierPayment: { found: 'none', isTickNeeded: false, isTicked: false, onTick: vi.fn() },
  };
  const coins = {};
  const recipients = new Array<unknown>();
  return {
    endReason: vi.fn((): string | null => null),
    given: vi.fn((_args: { keptOut: string }) => ({})),
    unchanged,
    shown: unchanged,
    coins,
    recipients,
  };
});
vi.mock('./use-rpc-send-transfer-actions', () => ({
  useRpcSendTransferActions: (args: { keptOut: string }) => ({
    ...mocks.given(args),
    approverActions: [],
    endReason: mocks.endReason(),
    isBroadcasting: false,
    isSubmitted: false,
    ...mocks.shown,
  }),
}));
vi.mock('@app/common/hooks/use-convert-to-fiat-amount', () => ({
  useConvertCryptoCurrencyToFiatAmount: () => () => null,
}));
vi.mock('@app/query/common/compliance-checker/compliance-checker.query', () => ({
  useBreakOnNonCompliantEntity: () => undefined,
}));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => null,
}));
const network = vi.hoisted(() => ({ mode: 'mainnet' }));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({
    name: `The ${network.mode}`,
    chain: { bitcoin: { mode: network.mode, bitcoinUrl: 'https://api.example' } },
  }),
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
  TransactionHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock('@app/components/rpc-transaction-request/transaction-wrapper', () => ({
  TransactionWrapper: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@leather.io/ui', async importOriginal => {
  const ui = await importOriginal<object>();
  function Approver({ children }: { children: ReactNode }) {
    return <div data-testid="approver">{children}</div>;
  }
  function ApproverActions({ children }: { children: ReactNode }) {
    return <footer>{children}</footer>;
  }
  return { ...ui, Approver: Object.assign(Approver, { Actions: ApproverActions }) };
});

afterEach(() => {
  cleanup();
  mocks.shown = mocks.unchanged;
  mocks.coins = {};
  mocks.recipients = [];
});

it('says that the request sends bitcoin', () => {
  render(<RpcSendTransfer />);
  expect(screen.getByRole('heading').textContent).toBe('Send bitcoin');
});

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

describe('RpcSendTransfer: change that is part of the fee', () => {
  it.each([
    [0, null],
    [1, 'This includes 1 sat of change that is too small to send back to you.'],
    [293, 'This includes 293 sats of change that is too small to send back to you.'],
  ])('%i sat(s): %s', (droppedChange, line) => {
    mocks.shown = { ...mocks.shown, droppedChange };
    render(<RpcSendTransfer />);
    expect(screen.queryByText(/of change that is too small/u)?.textContent ?? null).toBe(line);
  });
});

describe('RpcSendTransfer: a coin that was signed for before', () => {
  it.each([
    [
      true,
      'This wallet already signed another transaction with this coin. Only one of the two can go through.',
    ],
    [false, null],
  ])('%s: %s', (isSignedBefore, note) => {
    mocks.shown = { ...mocks.shown, isSignedBefore };
    render(<RpcSendTransfer />);
    expect(screen.queryByTestId('signed-before')?.textContent ?? null).toBe(note);
  });
});

describe('RpcSendTransfer: an earlier transaction that may have been sent', () => {
  const box = 'I know that this may be a second payment';

  it.each([
    [
      'same-recipient',
      true,
      `The transaction may have been sent. Check your activity before you try again.${box}`,
    ],
    [
      'elsewhere',
      false,
      'The transaction may have been sent. Check your activity before you try again.',
    ],
    [
      'unreadable',
      true,
      `The wallet could not check whether an earlier transaction was sent.${box}`,
    ],
    ['none', false, null],
  ])('%s', (found, isTickNeeded, text) => {
    const onTick = vi.fn();
    const earlierPayment = { found, isTickNeeded, isTicked: false, onTick };
    mocks.shown = { ...mocks.shown, earlierPayment };
    render(<RpcSendTransfer />);
    expect(screen.queryByTestId('earlier-try')?.textContent ?? null).toBe(text);
    const boxes = screen.queryAllByRole('checkbox', { name: box });
    expect(boxes).toHaveLength(isTickNeeded ? 1 : 0);
    for (const one of boxes) fireEvent.click(one);
    expect(onTick.mock.calls).toEqual(isTickNeeded ? [[true]] : []);
  });
});

describe('RpcSendTransfer: what is said beside "Approve"', () => {
  const changedLines = [
    'Your coins changed, so the fee was calculated again. Check it and approve again.',
    'The fee rates changed, so the fee was calculated again. Check it and approve again.',
    'Your coins and the fee rates changed, so the fee was calculated again. Check it and approve again.',
  ];
  const [coinsLine, feeLine, bothLine] = changedLines;
  const ratesLine = 'The current fee rates could not be loaded. This window tries again by itself.';
  const fundsLine = 'Available balance insufficient';
  const buildLine = 'Why there is no transaction.';

  it.each([
    ['nothing while the shown transaction holds', {}, []],
    ['that the coins changed', { change: 'coins' }, [coinsLine]],
    ['that the fee rates changed', { change: 'rates' }, [feeLine]],
    ['that both changed', { change: 'both' }, [bothLine]],
    ['that the coins do not cover the send', { isNotCovered: true }, [fundsLine]],
    ['that the fee rates are too old', { isWaitingForRates: true }, [ratesLine]],
    [
      'that the fee is not worked out',
      { buildFailure: { isPassing: false, text: buildLine } },
      [buildLine],
    ],
  ])('says %s', (_, shown, lines) => {
    mocks.shown = { ...mocks.shown, ...shown };
    const { container } = render(<RpcSendTransfer />);
    const said = [...changedLines, ratesLine, fundsLine, buildLine].filter(line =>
      container.textContent?.includes(line)
    );
    expect(said).toEqual(lines);
  });

  it.each([
    ['coins', true],
    ['rates', true],
    ['both', true],
    [null, false],
  ])('shows the fee to check as an amount with its rate (%s: %s)', (change, isShown) => {
    const shownFee = createMoney(1_686, 'BTC');
    mocks.shown = { ...mocks.shown, change, shownFee, shownRate: 12.004 };
    render(<RpcSendTransfer />);
    const text = screen.queryByTestId('changed-fee')?.textContent?.replace(/\s/gu, ' ');
    expect(text).toBe(isShown ? 'Fee1 686 satsChosen rate: 12 sat/vB' : undefined);
  });

  it.each([
    ['"Try again" for a cause that passes', true, 1],
    ['no "Try again" for a lasting one', false, 0],
  ])('has no total while there is no transaction, and %s', (_, isPassing, count) => {
    const buildAgain = vi.fn();
    const buildFailure = { isPassing, text: buildLine };
    mocks.shown = { ...mocks.shown, buildFailure, buildAgain };
    const { container } = render(<RpcSendTransfer />);
    expect(container.textContent).toContain('Total spendN/A');
    const buttons = screen.queryAllByRole('button', { name: 'Try again' });
    expect(buttons).toHaveLength(count);
    for (const button of buttons) fireEvent.click(button);
    expect(buildAgain).toHaveBeenCalledTimes(count);
  });

  it.each([
    [
      90_000,
      'Some of your coins are used by a transaction that is still waiting for a block. Try again once it is confirmed.',
    ],
    [200, fundsLine],
  ])('says what does not cover the send: %i sats in use', (value, line) => {
    mocks.coins = {
      spendable: [],
      held: 'sent',
      heldCoins: [coin('2', paymentAddress, value)],
    };
    mocks.recipients = [{ address: paymentAddress, amount: createMoney(1_000, 'BTC') }];
    mocks.shown = { ...mocks.shown, isNotCovered: true };
    render(<RpcSendTransfer />);
    expect(screen.getByText(line)).toBeTruthy();
  });

  it('tells a screen reader at once why it is approved again', () => {
    mocks.shown = { ...mocks.shown, change: 'rates' };
    render(<RpcSendTransfer />);
    expect(screen.getByRole('alert').textContent).toBe(feeLine);
  });
});

describe('RpcSendTransfer: the end of the page', () => {
  const sentence = 'Scroll down to see the whole request.';

  it.each([true, false])('says that it has to be seen only while it has to (%s)', isToScroll => {
    mocks.shown = { ...mocks.shown, isToScroll };
    render(<RpcSendTransfer />);
    expect(screen.queryByText(sentence)?.id ?? null).toBe(isToScroll ? 'end' : null);
  });

  it('is below every line, and neither it nor the watched lines are in the footer', () => {
    const [setEnd, setContent, setBar] = [vi.fn(), vi.fn(), vi.fn()];
    mocks.shown = { ...mocks.shown, setEnd, setContent, setBar };
    render(<RpcSendTransfer />);
    const end = screen.getByTestId(EndOfRequestSelectors.SendTransfer);
    const [lines, below, footer] = screen.getByTestId('approver').children;
    expect(setEnd.mock.calls).toEqual([[end]]);
    expect(setContent.mock.calls).toEqual([[lines]]);
    expect(lines.contains(screen.getByRole('heading', { name: 'Send bitcoin' }))).toBe(true);
    // The lines move while the page opens, and their end does not.
    expect(below.classList.contains('skip-animation')).toBe(true);
    expect(below.firstElementChild).toBe(end);
    expect(setBar).toHaveBeenCalledTimes(1);
    expect(footer.tagName).toBe('FOOTER');
    expect(footer.contains(setBar.mock.calls[0][0])).toBe(true);
  });

  const kept = {
    assets: [{ coin: coin('3', paymentAddress, 1_000), assets: assetDetails.inscription }],
    unknown: [],
    scanning: [],
  };
  it.each([
    ['the fee', '32px', {}, {}],
    ['the change in the fee', '24px', { droppedChange: 7 }, {}],
    ['a coin that is kept out', '24px', {}, { keptOut: kept }],
    ['coins in use', '24px', {}, { spendable: [], held: 'sent', heldCoins: [] }],
    ['coins that are not checked', '24px', {}, { contentCheck: 'not-checkable' }],
  ])('is above the empty room below the last line: %s', (_, bottom, shown, coins) => {
    mocks.shown = { ...mocks.shown, ...shown };
    mocks.coins = coins;
    render(<RpcSendTransfer />);
    expect(screen.getByTestId(EndOfRequestSelectors.SendTransfer).style.bottom).toBe(bottom);
  });

  it('is told what is said of the coins that are kept out', () => {
    function keptOut() {
      mocks.given.mockClear();
      render(<RpcSendTransfer />);
      return mocks.given.mock.calls[0][0].keptOut;
    }
    const asset = coin('3', paymentAddress, 1_000);
    const before = keptOut();
    mocks.coins = {
      keptOut: {
        assets: [{ coin: asset, assets: assetDetails.inscription }],
        unknown: [],
        scanning: [],
      },
    };
    expect(keptOut()).not.toBe(before);
  });
});

it('names the network of the request when it is not mainnet', () => {
  const { rerender } = render(<RpcSendTransfer />);
  expect(screen.queryByText(/^Network:/u)).toBeNull();
  network.mode = 'testnet';
  rerender(<RpcSendTransfer />);
  expect(screen.getByText(/^Network:/u).textContent).toBe('Network: The testnet');
  network.mode = 'mainnet';
});
