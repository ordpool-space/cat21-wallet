// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { getTransactionActions } from './get-transaction-actions';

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
