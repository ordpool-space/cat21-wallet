/** The person closed the request while it was checked: nothing is signed, and nobody waits for a word. */
export class RequestClosedError extends Error {
  override name = 'RequestClosedError';

  constructor() {
    super('The request was closed, so nothing was signed.');
  }
}
