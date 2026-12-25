/**
 * A field for a secret or for payment data keeps what the person typed: nothing
 * checks its spelling, corrects, capitalizes or completes it.
 *
 *   as-typed.ts
 *   export const asTyped: Pick<
 *     HTMLAttributes<HTMLElement> & InputHTMLAttributes<HTMLInputElement>,
 *     'autoCapitalize' | 'autoComplete' | 'autoCorrect' | 'spellCheck'
 *   >
 */
import { describe, it } from 'vitest';

describe('keeps what is typed', () => {
  it.todo('the field that sets the password, hidden and shown');
  it.todo('the field that asks for the password');
  it.todo('a word of the Secret Key, hidden and shown');
  it.todo('the recipient, the amount and the memo of a send');
  it.todo('the text field and the text area of a cat form');
});
