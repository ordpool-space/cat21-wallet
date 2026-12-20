import { expect, test } from '@playwright/test';

import {
  APPROVE_ACTION_TIMEOUT_MS,
  type ConfirmationControl,
  approveUntilBroadcast,
} from './approve-until-broadcast';

/**
 * approveUntilBroadcast against a fake confirmation dialog: the broadcast is
 * recorded and the dialog closes at a chosen call of a poll iteration. No
 * browser and no regtest stack: the helper's only inputs are the two
 * controls it reads and the broadcast capture.
 *
 * The fake answers as a Playwright locator does: count and isVisible answer
 * at once; on a closed dialog a call that waits for its element (textContent,
 * isEnabled, click) ends only at its timeout and rejects then; with a timeout
 * of 0 it never ends.
 */

const TXID = 'ab'.repeat(32);

type Call = 'error.isVisible' | 'error.textContent' | 'approve.count' | 'approve.isEnabled';

interface FakeDialogOptions {
  /** The call during which the broadcast is recorded. */
  recordsAt?: Call;
  /** The call during which the dialog closes. */
  closesAt?: Call;
  /** The call right after which the dialog closes, once it has answered. */
  closesAfter?: Call;
  /** The click starts a broadcast that lands, and closes the dialog, 100 ms later. */
  clickBroadcasts?: boolean;
  /** The error label's text; it is visible while set. */
  errorText?: string;
}

function fakeDialog({
  recordsAt,
  closesAt,
  closesAfter,
  clickBroadcasts,
  errorText,
}: FakeDialogOptions) {
  const capture: { txids: string[] } = { txids: [] };
  let open = true;
  const calls: string[] = [];

  function at(call: Call) {
    calls.push(call);
    if (recordsAt === call) capture.txids.push(TXID);
    if (closesAt === call) open = false;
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
      at('error.isVisible');
      return Promise.resolve(errorText !== undefined);
    },
    textContent: ({ timeout }) => {
      at('error.textContent');
      return waitsForElement(timeout, () => errorText ?? null);
    },
    count: () => Promise.resolve(errorText === undefined ? 0 : 1),
    isEnabled: ({ timeout }) => waitsForElement(timeout, () => false),
    click: ({ timeout }) => waitsForElement(timeout, () => undefined),
  };

  const approve: ConfirmationControl = {
    waitFor: () => Promise.resolve(),
    isVisible: () => Promise.resolve(open),
    textContent: ({ timeout }) => waitsForElement(timeout, () => 'Approve'),
    count: () => {
      at('approve.count');
      return Promise.resolve(open ? 1 : 0);
    },
    isEnabled: ({ timeout }) => {
      at('approve.isEnabled');
      const enabled = waitsForElement(timeout, () => true);
      if (closesAfter === 'approve.isEnabled') open = false;
      return enabled;
    },
    click: ({ timeout }) => {
      calls.push('approve.click');
      const clicked = waitsForElement(timeout, () => undefined);
      if (clickBroadcasts) {
        setTimeout(() => {
          capture.txids.push(TXID);
          open = false;
        }, 100);
      }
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
    const { page, capture, calls } = fakeDialog({
      recordsAt: 'error.isVisible',
      closesAt: 'error.isVisible',
    });
    const started = Date.now();
    await expect(approveUntilBroadcast(page, capture)).resolves.toBe(TXID);
    expect(Date.now() - started).toBeLessThan(1_000);
    // The helper read the txids again and never touched the closed Approve.
    expect(calls).toEqual(['error.isVisible']);
  });

  test('the dialog closes as Approve is counted: that iteration ends and the next returns the txid', async () => {
    const { page, capture, calls } = fakeDialog({
      recordsAt: 'approve.count',
      closesAt: 'approve.count',
    });
    await expect(approveUntilBroadcast(page, capture)).resolves.toBe(TXID);
    expect(calls).toEqual(['error.isVisible', 'approve.count']);
  });

  test('the broadcast lands while Approve is counted and is still shown: Approve is not read', async () => {
    const { page, capture, calls } = fakeDialog({ recordsAt: 'approve.count' });
    const started = Date.now();
    await expect(approveUntilBroadcast(page, capture)).resolves.toBe(TXID);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(calls).toEqual(['error.isVisible', 'approve.count']);
  });

  test('the broadcast lands while Approve is read and it reads enabled: Approve is not clicked', async () => {
    const { page, capture, calls } = fakeDialog({ recordsAt: 'approve.isEnabled' });
    const started = Date.now();
    await expect(approveUntilBroadcast(page, capture)).resolves.toBe(TXID);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(calls).toEqual(['error.isVisible', 'approve.count', 'approve.isEnabled']);
  });

  test('the dialog closes while Approve is read: the read fails loudly within its timeout', async () => {
    const { page, capture } = fakeDialog({ closesAt: 'approve.isEnabled' });
    const started = Date.now();
    await expect(approveUntilBroadcast(page, capture)).rejects.toThrow(
      `timeout ${APPROVE_ACTION_TIMEOUT_MS}ms exceeded`
    );
    expect(Date.now() - started).toBeLessThan(APPROVE_ACTION_TIMEOUT_MS + 2_000);
  });

  test('a shown error that is not a transient race rejects with its text', async () => {
    const { page, capture } = fakeDialog({ errorText: 'cat-utxo-refused' });
    await expect(approveUntilBroadcast(page, capture)).rejects.toThrow(
      'cat21 action rejected: cat-utxo-refused'
    );
  });

  test('the broadcast lands while a transient error is read: Approve is not counted', async () => {
    const { page, capture, calls } = fakeDialog({
      errorText: 'funding-pick-failed',
      recordsAt: 'error.textContent',
    });
    const started = Date.now();
    await expect(approveUntilBroadcast(page, capture)).resolves.toBe(TXID);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(calls).toEqual(['error.isVisible', 'error.textContent']);
  });

  test('the dialog closes while the error is read: the read fails loudly within its timeout', async () => {
    const { page, capture } = fakeDialog({
      errorText: 'funding-pick-failed',
      closesAt: 'error.isVisible',
    });
    const started = Date.now();
    await expect(approveUntilBroadcast(page, capture)).rejects.toThrow(
      `timeout ${APPROVE_ACTION_TIMEOUT_MS}ms exceeded`
    );
    expect(Date.now() - started).toBeLessThan(APPROVE_ACTION_TIMEOUT_MS + 2_000);
  });

  test('the dialog closes after Approve reads enabled: the click fails loudly within its timeout', async () => {
    const { page, capture, calls } = fakeDialog({ closesAfter: 'approve.isEnabled' });
    const started = Date.now();
    await expect(approveUntilBroadcast(page, capture)).rejects.toThrow(
      `timeout ${APPROVE_ACTION_TIMEOUT_MS}ms exceeded`
    );
    expect(Date.now() - started).toBeLessThan(APPROVE_ACTION_TIMEOUT_MS + 2_000);
    expect(calls).toEqual([
      'error.isVisible',
      'approve.count',
      'approve.isEnabled',
      'approve.click',
    ]);
  });

  test('an enabled Approve is clicked and the broadcast that follows is returned', async () => {
    const { page, capture, calls } = fakeDialog({ clickBroadcasts: true });
    await expect(approveUntilBroadcast(page, capture)).resolves.toBe(TXID);
    expect(calls).toEqual([
      'error.isVisible',
      'approve.count',
      'approve.isEnabled',
      'approve.click',
    ]);
  });
});
