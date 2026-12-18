// @vitest-environment jsdom
import { describe, it } from 'vitest';

/**
 * What a mint's new cat lands on, in the manual confirm dialog (the SDK's
 * `simulateMint`: `landingInfo`, `assetConsentRequests`, and the
 * `funding-sat-unconfirmed` refusal), each with a mutant that must turn it red.
 */
describe('the mint’s landing in the confirm dialog', () => {
  it.todo('a landingInfo line shows as information before the CTA, with no box and Approve live');
  it.todo(
    'each consent request shows one unticked box labelled with its statements, before a held CTA'
  );
  it.todo('Approve waits until every box is ticked; unticking one holds it again');
  it.todo('a request with a new token shows its box unticked again');
  it.todo('funding-sat-unconfirmed shows the SDK’s sentence and the box');
  it.todo('a hard case shows the SDK’s sentence, no box, and holds Approve');
});
