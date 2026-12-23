import { configure } from '@testing-library/react';

/**
 * For a spec that renders the whole page and derives real keys in every test,
 * which takes longer than the default limits allow for. Each wait is for
 * something to appear and ends right then. The limits hold for the file that
 * calls this.
 */
export function givePagesTime() {
  configure({ asyncUtilTimeout: 20_000 });
  vi.setConfig({ testTimeout: 40_000, hookTimeout: 20_000 });
}
