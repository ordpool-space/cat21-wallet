import { describe, expect, it } from 'vitest';

import { getAvatarUrl, getSip10AvatarImage } from './avatar.shared';

/**
 * An avatar never names a remote image: the wallet loads no picture from a
 * third party (no request to avatar.vercel.sh), and the Avatar shows its
 * fallback or icon.
 */
describe('getAvatarUrl', () => {
  it('names no image for an account avatar', () => {
    expect(
      getAvatarUrl('0347b913aed4ee088b6fea3e9537836a1c8f1b72111cf010af5589d93f3a433f02-0')
    ).toBe('');
  });

  it('names no image for a token without its own image', () => {
    expect(getSip10AvatarImage({ imageCanonicalUri: '', contractId: 'SP1.token', name: 'T' })).toBe(
      ''
    );
  });
});
