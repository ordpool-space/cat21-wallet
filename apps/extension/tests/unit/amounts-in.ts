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
