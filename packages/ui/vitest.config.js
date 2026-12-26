import path from 'path';
import { defineProject } from 'vitest/config';

import { defaultVitestUnitTestingConfig } from '@leather.io/test-config';

export default defineProject({
  ...defaultVitestUnitTestingConfig,
  test: {
    ...defaultVitestUnitTestingConfig.test,
    environment: 'happy-dom',
  },
  // HACK -- Cat21: the styled-system `pnpm build` generates, for specs that
  // render a component, resolved as tsconfig resolves it.
  resolve: {
    alias: { 'leather-styles': path.resolve(import.meta.dirname, 'leather-styles') },
  },
});
