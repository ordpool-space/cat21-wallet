// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { TransferSheet } from './transfer-sheet';

afterEach(cleanup);

it('the sheet of Transfer names nothing that this wallet does not do', () => {
  const onSend = vi.fn();
  const onReceive = vi.fn();
  render(<TransferSheet isShowing onClose={vi.fn()} onReceive={onReceive} onSend={onSend} />);
  const [send, receive, ...others] = screen
    .getAllByRole('button')
    .filter(button => button.textContent !== '');
  expect(others).toEqual([]);
  expect(send.textContent).toMatch(/^Send.*bitcoin/u);
  expect(receive.textContent).toMatch(/^Receive.*bitcoin.*cats/u);
  expect(screen.getByRole('dialog').textContent).not.toMatch(
    /tokens?|n[ft][ft]|stacks|runes?|inscriptions?|collectibles?|swap/iu
  );
  fireEvent.click(send);
  expect([onSend.mock.calls.length, onReceive.mock.calls.length]).toEqual([1, 0]);
  fireEvent.click(receive);
  expect([onSend.mock.calls.length, onReceive.mock.calls.length]).toEqual([1, 1]);
});
