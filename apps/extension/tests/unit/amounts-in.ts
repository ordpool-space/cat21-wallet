/** What can stand between two groups of three digits, also as the HTML writes it. */
const separator = "(?:[ ,.'\\u00a0\\u202f]|&nbsp;|&#160;|&#xa0;)?";

/** Finds `amount`, such as "50000" or "0.0005", in every way of writing it. */
function writingsOf(amount: string) {
  const [whole = '', decimals = ''] = amount.split('.');
  const groups = whole.replace(/\B(?=(?:\d{3})+$)/gu, separator);
  const rest = decimals === '' ? '(?:\\.0+)?' : `\\.${decimals}0*`;
  return new RegExp(`(?<![\\d.])${groups}${rest}(?!\\.?\\d)`, 'u');
}

/**
 * Which of `amounts`, such as "50000" or "0.0005", are in one of `texts`. A rounded or a short
 * writing of an amount, such as "1.23M", is not found by the amount itself: name it as well.
 */
export function amountsIn(texts: string[], amounts: string[]) {
  return amounts.filter(amount => texts.some(text => writingsOf(amount).test(text)));
}

/**
 * Every amount `text` names, as the search takes it: a number in dollars, in BTC or in sats, a
 * short one such as "1.23M", and any with decimals. Zero and a percentage are none.
 */
export function amountsNamedIn(text: string) {
  const numbers = text.matchAll(
    /(?<![\w.])(\$?)((?:\d{1,3}(?:[ ,\u00a0\u202f]\d{3})+|\d+)(?:\.\d+)?)([KMB]?)(?!%|\.?\d)(\s*(?:BTC|sats)\b)?/gu
  );
  const amounts = Array.from(numbers, ([, dollar, number = '', short = '', unit]) => {
    const digits = number.replace(/[ ,\u00a0\u202f]/gu, '');
    const isAmount = Boolean(dollar || short || unit) || digits.includes('.');
    if (!isAmount || Number(digits) === 0) return '';
    if (short || !digits.includes('.')) return digits + short;
    return digits.replace(/\.?0+$/u, '');
  });
  return [...new Set(amounts)].filter(amount => amount !== '');
}
