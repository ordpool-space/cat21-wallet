/** A Secret Key no wallet uses: its entropy is the start of the SHA-256 of a short text. */
export const plainWords =
  'borrow blind congress shock clean glove clog present worth flat credit final';
/** As a text copied out of a PDF can hold them: U+FB02 for "fl" and U+FB01 for "fi". */
export const withLigatures = plainWords.replace('flat', '\ufb02at').replace('final', '\ufb01nal');
/** With the full-width "w", U+FF57. */
export const withFullWidth = plainWords.replace('worth', '\uff57orth');
