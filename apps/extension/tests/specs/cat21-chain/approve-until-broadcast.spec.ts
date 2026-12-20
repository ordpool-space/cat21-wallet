import { test } from '@playwright/test';

/**
 * approveUntilBroadcast against a fake confirmation dialog: the broadcast is
 * recorded and the dialog closes at a chosen point of a poll iteration. No
 * browser and no regtest stack: the helper's only inputs are the two
 * controls it reads and the broadcast capture.
 */
test.describe('approveUntilBroadcast', () => {
  test.fixme(
    'the dialog closes between the txid check and the Approve read: it returns the txid promptly',
    () => undefined
  );
  test.fixme(
    'the dialog closes while Approve is read: the read fails loudly within its timeout',
    () => undefined
  );
  test.fixme('an enabled Approve is clicked and the broadcast that follows is returned', () => undefined);
});
