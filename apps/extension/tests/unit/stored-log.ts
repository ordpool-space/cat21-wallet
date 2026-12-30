import type pino from 'pino';
import { vi } from 'vitest';
import { z } from 'zod';

/**
 * The logger of the wallet with the pino of the browser, which hands each line to the storage.
 * Node resolves `pino` to another build, which never does. For
 * `vi.mock('pino', async () => (await import('@tests/unit/stored-log')).pinoOfTheBrowser())`.
 */
export async function pinoOfTheBrowser() {
  const browser = await vi.importActual<{ default: typeof pino }>('pino/browser');
  return {
    default: (options: pino.LoggerOptions) =>
      browser.default({
        ...options,
        enabled: true,
        browser: { ...options.browser, write: () => undefined },
      }),
  };
}

/** The lines of the stored log without their time, the newest first. */
export function storedLines(logs: unknown) {
  return z
    .array(z.array(z.unknown()))
    .parse(logs ?? [])
    .map(line => line.slice(1));
}
