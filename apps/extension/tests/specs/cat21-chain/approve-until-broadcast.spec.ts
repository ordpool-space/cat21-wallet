import { expect, test } from '@playwright/test';

import {
  APPROVE_ACTION_TIMEOUT_MS,
  type ConfirmationControl,
  approveUntilBroadcast,
} from './approve-until-broadcast';

/**
 * approveUntilBroadcast against a fake confirmation dialog: the broadcast is
 * recorded and the dialog closes at a chosen point of a poll iteration. No
 * browser and no regtest stack: the helper's only inputs are the two
 * controls it reads and the broadcast capture.
 *
 * The fake answers as a Playwright locator does: on a closed dialog, a call
 * that waits for its element (textContent, isEnabled, click) ends only at its
 * timeout and rejects then; with a timeout of 0 it never ends.
 */

const TXID = 'ab'.repeat(32);

type Moment = 'errorRead' | 'count' | 'isEnabled' | 'click';

function fakeDialog(closesAt: Moment) {
  const capture = { txids: [] as string[] };
  let open = true;
  const calls: string[] = [];

  function broadcastAndClose() {
    capture.txids.push(TXID);
    open = false;
  }

  function waitsForElement<T>(timeout: number, value: () => T): Promise<T> {
    if (open) return Promise.resolve(value());
    if (timeout <= 0) return new Promise<T>(() => undefined);
    return new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`timeout ${timeout}ms exceeded`)), timeout)
    );
  }

  const errorLabel: ConfirmationControl = {
    waitFor: () => Promise.resolve(),
    isVisible: () => {
      calls.push('error.isVisible');
      if (closesAt === 'errorRead') broadcastAndClose();
      return Promise.resolve(false);
    },
    textContent: ({ timeout }) => waitsForElement(timeout, () => ''),
    count: () => Promise.resolve(0),
    isEnabled: ({ timeout }) => waitsForElement(timeout, () => false),
    click: ({ timeout }) => waitsForElement(timeout, () => undefined),
  };

  const approve: ConfirmationControl = {
    waitFor: () => Promise.resolve(),
    isVisible: () => Promise.resolve(open),
    textContent: ({ timeout }) => waitsForElement(timeout, () => 'Approve'),
    count: () => {
      calls.push('approve.count');
      if (closesAt === 'count') broadcastAndClose();
      return Promise.resolve(open ? 1 : 0);
    },
    isEnabled: ({ timeout }) => {
      calls.push('approve.isEnabled');
      // The dialog closes while the read waits for it, with no broadcast seen.
      if (closesAt === 'isEnabled') open = false;
      return waitsForElement(timeout, () => true);
    },
    click: ({ timeout }) => {
      calls.push('approve.click');
      const clicked = waitsForElement(timeout, () => undefined);
      // The click starts the broadcast; it lands and the dialog closes after.
      if (closesAt === 'click') setTimeout(broadcastAndClose, 100);
      return clicked;
    },
  };

  const page = {
    getByTestId: (testId: string) =>
      testId === 'cat21-confirmation-approve' ? approve : errorLabel,
  };
  return { page, capture, calls };
}

test.describe('approveUntilBroadcast', () => {
  // A helper that hangs shows as this test's timeout, well before the lane's.
  test.describe.configure({ timeout: 20_000 });

  test('the dialog closes between the txid check and the Approve read: it returns the txid promptly', async () => {
    const { page, capture, calls } = fakeDialog('errorRead');
    const started = Date.now();
    await expect(approveUntilBroadcast(page, capture)).resolves.toBe(TXID);
    expect(Date.now() - started).toBeLessThan(1_000);
    // The helper read the txids again and never touched the closed Approve.
    expect(calls).toEqual(['error.isVisible']);
  });

  test('the dialog closes as Approve is counted: that iteration ends and the next returns the txid', async () => {
    const { page, capture, calls } = fakeDialog('count');
    await expect(approveUntilBroadcast(page, capture)).resolves.toBe(TXID);
    expect(calls).toEqual(['error.isVisible', 'approve.count']);
  });

  test('the dialog closes while Approve is read: the read fails loudly within its timeout', async () => {
    const { page, capture } = fakeDialog('isEnabled');
    const started = Date.now();
    await expect(approveUntilBroadcast(page, capture)).rejects.toThrow(
      `timeout ${APPROVE_ACTION_TIMEOUT_MS}ms exceeded`
    );
    expect(Date.now() - started).toBeLessThan(APPROVE_ACTION_TIMEOUT_MS + 2_000);
  });

  test('an enabled Approve is clicked and the broadcast that follows is returned', async () => {
    const { page, capture, calls } = fakeDialog('click');
    await expect(approveUntilBroadcast(page, capture)).resolves.toBe(TXID);
    expect(calls).toEqual([
      'error.isVisible',
      'approve.count',
      'approve.isEnabled',
      'approve.click',
    ]);
  });
});
