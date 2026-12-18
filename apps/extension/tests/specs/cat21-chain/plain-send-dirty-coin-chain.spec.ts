import { test } from '../../fixtures/fixtures';

// Spec stubs: a plain BTC send through the wallet's own send form on regtest.

test.describe('A plain BTC send keeps asset coins out (regtest)', () => {
  test.fixme(
    'an inscription coin that is the smallest covering coin on the payment address is not an input, and the form names it'
  );
  test.fixme('send max leaves the inscription coin out');
  test.fixme('a clean coin on the taproot address is never an input');
});
