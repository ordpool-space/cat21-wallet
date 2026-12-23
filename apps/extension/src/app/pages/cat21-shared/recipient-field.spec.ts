import { describe, expect, it } from 'vitest';

import { parseRecipientField } from './recipient-field';

const required = 'Recipient address is required';

describe(parseRecipientField.name, () => {
  it.each([
    { name: 'empty', raw: '', address: '', error: required },
    { name: 'only spaces', raw: '   ', address: '', error: required },
    {
      name: 'spaces at the edges',
      raw: '  bc1qexample ',
      address: 'bc1qexample',
      error: undefined,
    },
    { name: 'an address', raw: 'bc1qexample', address: 'bc1qexample', error: undefined },
  ])('$name', ({ raw, address, error }) => {
    expect(parseRecipientField(raw)).toEqual({ address, error });
  });
});
