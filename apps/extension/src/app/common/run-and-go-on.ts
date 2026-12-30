import { logger } from '@shared/logger';

/**
 * Runs a step that comes after a wallet was stored or removed. Its failure changes nothing
 * about that, so it is logged, and what comes after it still runs. The step begins at once.
 */
export async function runAndGoOn(name: string, step: () => unknown) {
  try {
    await step();
  } catch (error) {
    // Not the text of the error: it can name what it failed on.
    logger.error('A step after the change of the wallet failed', {
      step: name,
      error: error instanceof Error ? error.name : typeof error,
    });
  }
}
