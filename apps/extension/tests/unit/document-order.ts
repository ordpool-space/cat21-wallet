/**
 * Whether `warning` comes before `cta` in the document and does not contain it:
 * the order a person reads a warning in before the button it is about.
 * `DOCUMENT_POSITION_FOLLOWING` alone is also set when the button sits inside
 * the warning, so containment is ruled out.
 */
export function isBefore(warning: Node, cta: Node): boolean {
  const position = warning.compareDocumentPosition(cta);
  return (
    (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
    (position & Node.DOCUMENT_POSITION_CONTAINED_BY) === 0
  );
}
