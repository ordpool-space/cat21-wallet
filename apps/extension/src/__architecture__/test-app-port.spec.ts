import { describe, expect, it } from 'vitest';

import { readTestAppPort } from '../../tests/test-app-port';

describe('the port of the test app', () => {
  it.each([undefined, ''])('is the one in its address when none is named (%j)', value => {
    expect(readTestAppPort(value)).toBe(3000);
  });

  it('is the one that is named', () => {
    expect(readTestAppPort('3107')).toBe(3107);
  });

  it.each(['abc', '0', '65536', '30.5', '-1'])('%s is refused', value => {
    expect(() => readTestAppPort(value)).toThrow(`TEST_APP_PORT is not a port: ${value}`);
  });
});
