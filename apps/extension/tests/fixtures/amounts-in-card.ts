import type { Locator } from '@playwright/test';

/**
 * Every amount in sats, bitcoin or dollars inside `root`, with the room its card has for it: the inside of
 * the nearest part around it that has a padding on both sides.
 */
function readAmounts(root: Locator) {
  return root.evaluate(element => {
    function roomOf(text: Node) {
      for (let part = text.parentElement; part; part = part.parentElement) {
        const style = getComputedStyle(part);
        const [left, right] = [parseFloat(style.paddingLeft), parseFloat(style.paddingRight)];
        if (left > 0 && right > 0) {
          const box = part.getBoundingClientRect();
          return {
            from: box.left + parseFloat(style.borderLeftWidth) + left,
            to: box.right - parseFloat(style.borderRightWidth) - right,
          };
        }
      }
      throw new Error(`No card around ${text.textContent}`);
    }
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const amounts = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of (node.textContent ?? '').matchAll(
        /\d[\d\s]*(?:\ssats|\.\d{8}\sBTC)\b|\$[\d,.]+\d/gu
      )) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const { left, right, width } = range.getBoundingClientRect();
        // What is folded has no size.
        if (width === 0) continue;
        const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size;
        const text = match[0].replace(/\s/gu, ' ');
        amounts.push({ text, left, right, lines, windowWidth: innerWidth, ...roomOf(node) });
      }
    }
    return amounts;
  });
}

/**
 * The amounts on the screen inside `root`, and those of them that reach past their card or the
 * window, or break inside.
 */
export async function measureAmounts(root: Locator) {
  const amounts = await readAmounts(root);
  return {
    shown: amounts.map(({ text }) => text),
    tooWide: amounts.flatMap(({ text, left, right, lines, from, to, windowWidth }) =>
      left < Math.max(from, 0) - 0.5 || right > Math.min(to, windowWidth) + 0.5 || lines > 1
        ? [`"${text}" from ${left} to ${right} on ${lines} line(s), its card has ${from} to ${to}`]
        : []
    ),
  };
}
