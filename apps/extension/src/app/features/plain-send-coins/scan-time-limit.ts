import { NoAnswerError } from 'ordpool-sdk/core';

/** An index that does not answer in this time has failed the look-up, so no screen waits forever. */
const lookUpTimeoutMs = 60_000;

/**
 * The look-up of what one coin carries, rejected when it has no answer in time.
 * A coin check (`classifyOutpointAt`) waits in a line and has its own limit.
 */
export function endingInTime<T>(lookUp: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new NoAnswerError('The content index did not answer in time.')),
      lookUpTimeoutMs
    );
    void lookUp.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
