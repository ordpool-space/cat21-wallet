import { describe, expect, it } from 'vitest';

import { requesterInitial } from './requester-initial';

/** The connect screen's site tile, drawn locally from the requester. */
describe('requesterInitial', () => {
  it('takes the first letter of the host name', () => {
    expect(requesterInitial('https://cat21.space')).toBe('C');
  });

  it('skips a leading www', () => {
    expect(requesterInitial('https://www.ordpool.space/inscribe')).toBe('O');
  });

  it('uses the text itself when it is no URL', () => {
    expect(requesterInitial('localhost')).toBe('L');
  });
});
