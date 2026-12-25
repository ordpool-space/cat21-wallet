import type { InputHTMLAttributes } from 'react';

/**
 * For a field that holds a secret or payment data: it keeps what the person
 * typed. The browser does not check its spelling, and does not correct,
 * capitalize or complete it.
 */
export const asTyped = {
  autoCapitalize: 'off',
  autoComplete: 'off',
  autoCorrect: 'off',
  spellCheck: false,
} satisfies InputHTMLAttributes<HTMLInputElement>;
