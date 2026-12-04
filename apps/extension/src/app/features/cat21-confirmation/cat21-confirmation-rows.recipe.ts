import { sva } from 'leather-styles/css';

/**
 * The values of the summary rows above the cost line (FORM-CONCEPT "Three
 * sizes", "Identifiers"): both at body size, so they match the ledger values
 * under the line.
 *
 * - `identifier`: a cat's inscription id or an address (what a person
 *   compares character by character), in the text colour in Leather's
 *   code face, Fira Code (`fontMap.firaCode` in `@leather.io/tokens`, loaded
 *   by `@font-face` in `public/assets/base.css`). The generic `monospace`
 *   family stays only as the fallback behind it: on its own, Chrome draws it
 *   at 13/16 of the inherited size in whatever face the system has.
 * - `amount`: a number with its unit ("50 000 sat", "5 sat/vB") or a cat
 *   number ("#42", a name, as in the title), in the body face with tabular
 *   figures, like the ledger's sat amounts.
 */
export const cat21ConfirmationRows = sva({
  slots: ['identifier', 'amount'],
  base: {
    identifier: {
      textStyle: 'body.02',
      fontFamily: "'Fira Code', monospace",
      color: 'ink.text-primary',
    },
    amount: {
      textStyle: 'body.02',
      fontVariantNumeric: 'tabular-nums',
      color: 'ink.text-primary',
    },
  },
});
