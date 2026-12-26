// @vitest-environment jsdom
import type { ReactElement } from 'react';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConnectAccountLayout } from '@app/components/connect-account/connect-account.layout';
import { makeCat21ConfirmationCopy } from '@app/features/cat21-confirmation/cat21-confirmation-copy';
import { Cat21ConfirmationDialog } from '@app/features/cat21-confirmation/cat21-confirmation-dialog';
import { SignMessageActions } from '@app/features/message-signer/stacks-sign-message-action';

import { ApproveButton } from './approve-button';
import { textOfShown } from './text-of-shown';

const mocks = vi.hoisted(() => ({ account: { accountIndex: 0 }, network: 'mainnet' }));
vi.mock('@app/components/favicon-displayer/favicon-displayer', () => ({
  FaviconDisplayer: () => null,
}));
vi.mock('@app/common/use-wallet-type', () => ({
  useWalletType: () => ({ whenWallet: ({ software }: { software: string }) => software }),
}));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => mocks.account }));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ id: mocks.network }),
}));

const onApprove = vi.fn();

function button(name: string) {
  return screen.getByRole<HTMLButtonElement>('button', { name });
}
function pass(ms: number) {
  act(() => void vi.advanceTimersByTime(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
  onApprove.mockClear();
  mocks.account = { accountIndex: 0 };
  mocks.network = 'mainnet';
  // jsdom has no layout, so nothing is ever resized.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = () => undefined;
      disconnect = () => undefined;
    }
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ApproveButton', () => {
  function Approve(props: { disabled?: boolean; 'aria-busy'?: boolean }) {
    return (
      <ApproveButton shown="one" onApprove={onApprove} {...props}>
        Approve
      </ApproveButton>
    );
  }

  it.each([{ disabled: true }, { 'aria-busy': true }])(
    'begins its second when it is no longer off for %o',
    off => {
      const { rerender } = render(<Approve {...off} />);
      pass(5_000);
      expect(button('Approve').disabled).toBe(true);
      rerender(<Approve />);
      pass(999);
      expect(button('Approve').disabled).toBe(true);
      pass(1);
      expect(button('Approve').disabled).toBe(false);
    }
  );

  it('is not the element in focus when it appears or turns on', () => {
    render(<Approve />);
    expect(document.activeElement).toBe(document.body);
    pass(1_000);
    expect(document.activeElement).toBe(document.body);
  });
});

it('the text of what is shown tells values apart, large numbers too', () => {
  const texts = [[1n], [2n], ['1', null], ['1', undefined, 2], [{ a: 1n }], [{ a: 2n }]];
  expect(new Set(texts.map(textOfShown)).size).toBe(texts.length);
  expect(textOfShown([{ a: 1n }])).toBe(textOfShown([{ a: 1n }]));
});

function connect(requester = 'https://site.example', shown = 'account') {
  return (
    <ConnectAccountLayout
      requester={requester}
      shown={shown}
      switchAccount={null}
      onBeforeAnimation={onApprove}
      onUserApprovesGetAddresses={() => undefined}
      onClickRequestedByLink={() => undefined}
    />
  );
}
function message(shown = 'message') {
  return (
    <SignMessageActions
      shown={shown}
      toSee={null}
      isLoading={false}
      onSignMessage={onApprove}
      onSignMessageCancel={() => undefined}
    />
  );
}
const copy = makeCat21ConfirmationCopy(
  { recipient: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', feeRate: 5, mode: 'manual' },
  null
);
function dialog({
  shown = 'cost',
  price = '$1',
  submitError = '',
  label = copy.approveButtonLabel,
} = {}) {
  return (
    <Cat21ConfirmationDialog
      copy={{ ...copy, approveButtonLabel: label }}
      shown={shown}
      submitError={submitError || undefined}
      costLine={<p>{price}</p>}
      approveDisabled={false}
      onApprove={onApprove}
      onReject={() => undefined}
      onOpenLimits={null}
    />
  );
}

interface RequestWindow {
  window: string;
  name: string;
  open(): ReactElement;
  /** What makes the window ask anew. */
  changes: [string, () => ReactElement][];
  /** The same window with something else on it that is not approved. */
  same(): ReactElement;
}

describe.each<RequestWindow>([
  {
    window: 'connect',
    name: 'Confirm',
    open: () => connect(),
    changes: [
      ['another site', () => connect('https://other.example')],
      ['another account or network', () => connect(undefined, 'other')],
    ],
    same: () => connect(),
  },
  {
    window: 'a message to sign',
    name: 'Sign',
    open: () => message(),
    changes: [
      ['another message', () => message('other')],
      [
        'another account',
        () => {
          mocks.account = { accountIndex: 1 };
          return message();
        },
      ],
      [
        'another network',
        () => {
          mocks.network = 'testnet';
          return message();
        },
      ],
    ],
    same: () => message(),
  },
  {
    window: 'the cat21 dialog',
    name: copy.approveButtonLabel,
    open: () => dialog(),
    changes: [
      ['another cost', () => dialog({ shown: 'other' })],
      ['an error', () => dialog({ submitError: 'It failed.' })],
    ],
    same: () => dialog({ price: '$2' }),
  },
])('$window', ({ name, open, changes, same }) => {
  it('takes the first press of a series after one second, and no press before', () => {
    render(open());
    expect(document.activeElement).not.toBe(button(name));
    fireEvent.click(button(name), { detail: 1 });
    pass(999);
    expect(button(name).disabled).toBe(true);
    pass(1);
    fireEvent.click(button(name), { detail: 2 });
    expect(fireEvent.keyDown(button(name), { key: ' ', repeat: true })).toBe(false);
    expect(onApprove).not.toHaveBeenCalled();
    fireEvent.click(button(name), { detail: 1 });
    expect(onApprove).toHaveBeenCalledTimes(1);
  });

  it.each(changes)('begins again with %s', (_, changed) => {
    const { rerender } = render(open());
    pass(1_000);
    expect(button(name).disabled).toBe(false);
    rerender(changed());
    expect(button(name).disabled).toBe(true);
    pass(1_000);
    expect(button(name).disabled).toBe(false);
  });

  it('does not begin again when nothing it approves changed', () => {
    const { rerender } = render(open());
    pass(1_000);
    rerender(same());
    expect(button(name).disabled).toBe(false);
  });
});

it('the cat21 dialog begins again with another amount on its button', () => {
  const { rerender } = render(dialog({ label: 'Mint for 1 311 sats' }));
  pass(1_000);
  expect(button('Mint for 1 311 sats').disabled).toBe(false);
  rerender(dialog({ label: 'Mint for 1 500 sats' }));
  expect(button('Mint for 1 500 sats').disabled).toBe(true);
  pass(1_000);
  expect(button('Mint for 1 500 sats').disabled).toBe(false);
});
