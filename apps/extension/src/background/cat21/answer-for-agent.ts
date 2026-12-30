// HACK -- Cat21: the text an agent reads for a refusal, which names nothing on a screen.
import { type CatUtxoRefusedError, type InscribeInputError, NBSP } from 'ordpool-sdk/core';

import type { Cat21RpcResult } from './types';

/**
 * The SDK's text of a refusal for an agent (`agentMessage`), which names nothing on a
 * screen. The no-break spaces are for the lines of the window, so an agent reads plain ones.
 */
export function textForAgent(err: CatUtxoRefusedError | InscribeInputError): string {
  return err.agentMessage.replaceAll(NBSP, ' ');
}

/** Whether two texts say the same; the window's keeps a number on one line with its word. */
function isSameText(one: string, other: string): boolean {
  return one.replaceAll(NBSP, ' ') === other.replaceAll(NBSP, ' ');
}

/** The result of a call as its agent reads it: every way to an agent goes through here. */
export function answerForAgent(result: Cat21RpcResult): Cat21RpcResult {
  if (result.ok) return result;
  const { textForAgent: text, detailCounts, ...denial } = result.value;
  if (text === undefined) return result;
  const { catUtxoRefused, consentFacts, anotherCoinNeeded } = denial;
  // The counts belong to the window's sentence. What another text counts stands in the
  // requests, with the kind, the id and the link of every asset.
  const hasCounts = isSameText(
    text,
    catUtxoRefused?.message ?? consentFacts?.userMessage ?? denial.detail ?? ''
  );
  return {
    ok: false,
    value: {
      ...denial,
      detail: catUtxoRefused || !consentFacts ? text : `${consentFacts.code}: ${text}`,
      ...(hasCounts && detailCounts ? { detailCounts } : {}),
      ...(catUtxoRefused ? { catUtxoRefused: { ...catUtxoRefused, message: text } } : {}),
      ...(anotherCoinNeeded
        ? {
            anotherCoinNeeded: {
              ...anotherCoinNeeded,
              message: anotherCoinNeeded.message.replaceAll(NBSP, ' '),
            },
          }
        : {}),
      ...(consentFacts
        ? {
            consentFacts: {
              ...consentFacts,
              userMessage: text,
              userMessageCounts: hasCounts ? consentFacts.userMessageCounts : [],
            },
          }
        : {}),
    },
  };
}
