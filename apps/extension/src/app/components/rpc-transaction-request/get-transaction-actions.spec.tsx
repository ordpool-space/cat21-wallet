// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { getTransactionActions } from './get-transaction-actions';

afterEach(cleanup);

it('hands the press on "Approve" to the handlers of the window', () => {
  const [onClick, onKeyDown] = [vi.fn(), vi.fn()];
  render(
    <>
      {getTransactionActions({
        isLoading: false,
        isError: false,
        isBroadcasting: false,
        isSubmitted: false,
        approveProps: { onClick, onKeyDown },
        onCancel: vi.fn(),
        onApprove: vi.fn(),
      })}
    </>
  );
  const approve = screen.getByRole('button', { name: 'Approve' });
  fireEvent.keyDown(approve, { key: 'Enter', repeat: true });
  expect(onKeyDown.mock.calls[0][0].repeat).toBe(true);
  fireEvent.click(approve, { detail: 2 });
  expect(onClick.mock.calls[0][0].detail).toBe(2);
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
