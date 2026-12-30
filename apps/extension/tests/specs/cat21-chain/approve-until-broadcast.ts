import { expect } from '@playwright/test';

/**
 * How long one read or click of the confirmation dialog's Approve button may
 * take. The chain lane's trace of run 50558057355 (attempt 1, the asset
 * consent matrix row 1) records the Approve click at 63 ms and its isEnabled
 * read at 4 ms; the slowest locator action in it is a click at 345 ms. 5 s is
 * about 14 times that slowest action.
 */
export const APPROVE_ACTION_TIMEOUT_MS = 5_000;

/** The calls approveUntilBroadcast makes on a control of the confirmation dialog. */
export interface ConfirmationControl {
  waitFor(options: { state: 'visible' }): Promise<void>;
  isVisible(): Promise<boolean>;
  textContent(options: { timeout: number }): Promise<string | null>;
  count(): Promise<number>;
  isEnabled(options: { timeout: number }): Promise<boolean>;
  click(options: { timeout: number }): Promise<void>;
}

/** The page the confirmation dialog is open in. */
export interface ConfirmationPage {
  getByTestId(testId: string): ConfirmationControl;
}

/** The txids the wallet's broadcasts returned, in order. */
export interface TxidCapture {
  readonly txids: readonly string[];
}

/**
 * Click the Cat21 confirmation dialog's Approve button until the wallet
 * broadcasts (a new txid lands in `capture.txids`), then return that txid.
 *
 * The confirm route fetches the account's UTXOs asynchronously, so the
 * pipeline's funding selection can lose a race with that fetch on the first
 * click (surfacing as the transient `funding-pick-failed`). We re-click while
 * that is the only error: each render re-binds the approve handler to
 * freshly-loaded state, until broadcast. Any other error fails loudly. The
 * service guards against double-submit, so repeated clicks are safe.
 *
 * A successful broadcast closes the dialog, and the broadcast is recorded
 * before the dialog closes. So the txids are read again right before every
 * Playwright call of a poll iteration: a call never starts after the
 * broadcast is recorded. An Approve button that is gone ends the iteration.
 * The reads and the click are bounded, so a call already in flight when the
 * broadcast lands and closes the dialog fails the test with its own error
 * within its timeout instead of holding the poll.
 *
 * For broadcasting flows only (mint, transfer, accept-bid). create-ask
 * does not broadcast; its success is an orderbook-publish UI state.
 */
export async function approveUntilBroadcast(
  page: ConfirmationPage,
  capture: TxidCapture,
  { timeoutMs = 90_000 }: { timeoutMs?: number } = {}
): Promise<string> {
  const approve = page.getByTestId('cat21-confirmation-approve');
  const errorLabel = page.getByTestId('cat21-confirmation-error');
  await approve.waitFor({ state: 'visible' });
  const before = capture.txids.length;
  function broadcast() {
    return capture.txids.length > before;
  }
  await expect
    .poll(
      async () => {
        if (broadcast()) return true;
        const errorShown = await errorLabel.isVisible();
        if (broadcast()) return true;
        if (errorShown) {
          const detail =
            (await errorLabel.textContent({ timeout: APPROVE_ACTION_TIMEOUT_MS })) ?? '';
          // Transient races only: funding UTXOs / cat metadata not yet loaded
          // when the first click landed. Anything else is a real rejection.
          if (
            !/funding-pick-failed|Insufficient funds|cat-utxo-resolve-failed|cat-data-not-loaded/.test(
              detail
            )
          ) {
            throw new Error(`cat21 action rejected: ${detail}`);
          }
          if (broadcast()) return true;
        }
        if ((await approve.count()) !== 1) return false;
        if (broadcast()) return true;
        const enabled = await approve.isEnabled({ timeout: APPROVE_ACTION_TIMEOUT_MS });
        if (broadcast()) return true;
        if (enabled) await approve.click({ timeout: APPROVE_ACTION_TIMEOUT_MS });
        return false;
      },
      { timeout: timeoutMs, intervals: [1500], message: 'wallet never broadcast a tx' }
    )
    .toBe(true);
  return capture.txids[capture.txids.length - 1];
}
