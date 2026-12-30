import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isWebAddress } from './is-web-address.shared';

const { canParse } = URL;

function setCanParse(value: typeof canParse | undefined) {
  Object.defineProperty(URL, 'canParse', { value, configurable: true, writable: true });
}

describe('isWebAddress', () => {
  // React Native's URL and older browsers have no URL.canParse.
  describe.each(['with URL.canParse', 'without URL.canParse'])('%s', kind => {
    beforeEach(() => {
      if (kind === 'without URL.canParse') setCanParse(undefined);
      expect(typeof URL.canParse).toBe(kind === 'with URL.canParse' ? 'function' : 'undefined');
    });

    afterEach(() => setCanParse(canParse));

    it.each(['https://app.example', 'http://localhost:3000', 'HTTPS://APP.EXAMPLE/a?b#c'])(
      'takes %s',
      address => {
        expect(isWebAddress(address)).toBe(true);
      }
    );

    it.each([
      '',
      'null',
      'app.example',
      '//app.example',
      'https://',
      'javascript:void(0)',
      'data:text/plain,a',
      'blob:https://app.example/1',
      'file:///a',
    ])('refuses %j', address => {
      expect(isWebAddress(address)).toBe(false);
    });
  });
});
