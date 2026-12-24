import { storedRoot, unreadableRoots } from '@tests/unit/key-access-fixtures';
import { describe, expect, it } from 'vitest';

import { isRootUnreadable } from './stored-root';

describe('a stored state the service worker cannot understand', () => {
  it('is told from one without a wallet', async () => {
    for (const [name, root] of await unreadableRoots()) {
      expect(isRootUnreadable(root), name).toBe(true);
    }
    const root = await storedRoot();
    for (const known of [undefined, null, {}, root, { ...root, active: { account: null } }]) {
      expect(isRootUnreadable(known)).toBe(false);
    }
  });
});
