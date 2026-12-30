import { type Locator, expect } from '@playwright/test';

interface Press {
  /** The button that approves; its first press brings a new fee. */
  button: Locator;
  /** What the screen says about the new fee. */
  changedLine: string;
  /** Scrolls to the end of what the button approves, which it waits for. */
  seeToEnd(): Promise<void>;
}

/**
 * Presses that a person means for the fee they saw, each with a new fee after
 * its first event. None of them may approve the new one.
 */
export const singlePresses = [
  {
    name: 'a double click',
    async press({ button }: Press) {
      await button.dblclick();
    },
  },
  {
    name: 'a second click 700 ms after the first',
    async press({ button, changedLine }: Press) {
      const page = button.page();
      const box = await button.boundingBox();
      if (!box) throw new Error('the button is not on the screen');
      await expect(button).toBeEnabled();
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      // The page's time stands still, so the gap is 700 ms on any machine.
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1_000)));
      await page.mouse.click(x, y);
      await expect(page.getByRole('alert')).toHaveText(changedLine);
      await page.clock.runFor(700);
      await page.mouse.click(x, y);
      await page.clock.runFor(200);
      await expect(button).toBeDisabled();
      await page.clock.resume();
    },
  },
  {
    name: 'a held Enter key',
    async press({ button, changedLine, seeToEnd }: Press) {
      const { keyboard } = button.page();
      await expect(button).toBeEnabled();
      await button.focus();
      await keyboard.down('Enter');
      await expect(button.page().getByRole('alert')).toHaveText(changedLine);
      await seeToEnd();
      await expect(button).toBeEnabled();
      await button.focus();
      // Further events of one press: the key repeats while it is down.
      for (let i = 0; i < 5; i++) await keyboard.down('Enter');
      await keyboard.up('Enter');
    },
  },
];
