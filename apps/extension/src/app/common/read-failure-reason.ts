/* HACK -- Cat21: a failed read's error message, fit to show a user. */

// Where a URL starts, in any letter case.
const urlStart = /https?:\/\//giu;

// Punctuation that ends a sentence or a clause after a URL, not part of it.
const trailingPunctuation = '.,:;!?';

/**
 * Where the URL starting at `start` ends: at whitespace, or at a closing
 * parenthesis that closes text around the URL. Parentheses inside it (a
 * descriptor such as `sh(wpkh(xpub...))`) belong to it, also unclosed ones.
 * Punctuation after it is left to the text.
 */
function urlEnd(text: string, start: number): number {
  let depth = 0;
  let end = start;
  while (end < text.length && !/\s/u.test(text[end])) {
    if (text[end] === '(') depth += 1;
    if (text[end] === ')') {
      if (depth === 0) break;
      depth -= 1;
    }
    end += 1;
  }
  while (end > start && trailingPunctuation.includes(text[end - 1])) end -= 1;
  return end;
}

// Scheme, then credentials (`user:pw@`, dropped), then host and port, up to
// the path, query or fragment.
const schemeAndHost = /^(https?):\/\/(?:[^@/?#]*@)?([^/?#]*)/iu;

/** The URL's scheme and host in lower case, as a browser shows its origin. */
function originOf(url: string): string {
  const parts = schemeAndHost.exec(url);
  if (!parts) return 'an address';
  return `${parts[1]}://${parts[2]}`.toLowerCase();
}

/**
 * The read's error message with every URL shown as its origin only: path,
 * query, fragment and credentials can name the account (its descriptor with
 * the xpub, or an address).
 */
export function readFailureReason(errorMessage: string): string {
  let shown = '';
  let from = 0;
  for (const match of errorMessage.matchAll(urlStart)) {
    if (match.index < from) continue;
    const end = urlEnd(errorMessage, match.index);
    shown += errorMessage.slice(from, match.index) + originOf(errorMessage.slice(match.index, end));
    from = end;
  }
  return shown + errorMessage.slice(from);
}
