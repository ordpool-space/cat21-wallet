// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { getTransactionActions } from './get-transaction-actions';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('has an "Approve" that takes a deliberate press only', () => {
  vi.useFakeTimers();
  const onApprove = vi.fn();
  function buttons(shown: string) {
    return (
      <>
        {getTransactionActions({
          isLoading: false,
          isError: false,
          isBroadcasting: false,
          isSubmitted: false,
          shown,
          onCancel: vi.fn(),
          onApprove,
        })}
      </>
    );
  }
  const { rerender } = render(buttons('one'));
  for (const shown of ['one', 'two']) {
    rerender(buttons(shown));
    const approve = screen.getByRole<HTMLButtonElement>('button', { name: 'Approve' });
    expect(approve.disabled).toBe(true);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(approve.disabled).toBe(false);
    // A browser clicks the button for a keydown whose default is not prevented.
    expect(fireEvent.keyDown(approve, { key: 'Enter', repeat: true })).toBe(false);
    fireEvent.click(approve, { detail: 2 });
  }
  expect(onApprove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }), { detail: 1 });
  expect(onApprove).toHaveBeenCalledTimes(1);
});

it.each([
  ['only "Cancel", which works, where the window keeps it', true, ['Cancel']],
  ['no button elsewhere', false, []],
])('has with an error %s', (_, isCancelKept, names) => {
  const onCancel = vi.fn();
  render(
    <>
      {getTransactionActions({
        isLoading: false,
        isError: true,
        isBroadcasting: false,
        isSubmitted: false,
        isCancelKept,
        shown: 'one',
        onCancel,
        onApprove: vi.fn(),
      })}
    </>
  );
  const buttons = screen.queryAllByRole('button');
  expect(buttons.map(button => button.textContent)).toEqual(names);
  for (const button of buttons) fireEvent.click(button);
  expect(onCancel).toHaveBeenCalledTimes(names.length);
});

it.each(['why', undefined])('describes "Approve" by the sentence that is named (%s)', id => {
  render(
    <>
      {getTransactionActions({
        isLoading: false,
        isError: false,
        isBroadcasting: false,
        isSubmitted: false,
        isApproveOff: true,
        approveDescribedBy: id,
        shown: 'one',
        onCancel: vi.fn(),
        onApprove: vi.fn(),
      })}
    </>
  );
  const approve = screen.getByRole('button', { name: 'Approve' });
  expect(approve.getAttribute('aria-describedby')).toBe(id ?? null);
});
