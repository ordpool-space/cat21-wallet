import {
  type AssetConsentRequest,
  CONSENT_STALE,
  type CatUtxoContent,
  type CatUtxoRefusal,
  type CatUtxoRefusalReason,
  CatUtxoRefusedError,
  InscribeInputError,
  NBSP,
  Network,
  OUTPOINT_SPENT_SENTENCES,
  assetConsentRequest,
  parseCatId,
} from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { answerForAgent, textForAgent } from './answer-for-agent';
import type { Cat21RpcResult } from './types';

const OUTPOINT = `${'ab'.repeat(32)}:0`;
const CAT_ID = parseCatId('c1'.repeat(32));
const OTHER_CAT_ID = parseCatId('c2'.repeat(32));

/** What an agent's text must not name: something on a screen. */
const ON_A_SCREEN = /\b(?:below|box(?:es)?|checkbox(?:es)?|tick(?:ed)?|list)\b/iu;

function requestFor(action: 'transfer' | 'mint'): AssetConsentRequest {
  return assetConsentRequest({
    network: Network.Mainnet,
    action,
    role: action === 'mint' ? 'funding' : 'cat-utxo',
    outpoint: OUTPOINT,
    reason: 'content-unknown',
    items: [],
    moreRareSats: null,
    unchecked: {
      destinations: [{ kind: 'recipient', vout: 0, script: '0014', address: null }],
      known: [],
    },
    reinscription: null,
  });
}

function refusal(over: Partial<CatUtxoRefusal>): CatUtxoRefusal {
  return {
    reason: 'content-unknown',
    content: null,
    unknownCause: null,
    catIds: [],
    inscriptionIds: [],
    unitSatpoint: null,
    ...over,
  };
}
const unread = refusal({ unknownCause: { kind: 'read-failed', detail: 'HTTP 503' } });
const spent = {
  code: 'outpoint-spent',
  userMessage: OUTPOINT_SPENT_SENTENCES.transfer,
} as const;

function aboutTheMint(code: InscribeInputError['code'], userMessage: string, asks: boolean) {
  return new InscribeInputError(
    code,
    `funding ${OUTPOINT}: the text without a window`,
    userMessage,
    asks ? { consentRequests: [requestFor('mint')] } : {}
  );
}
const CONFIRM_BELOW = 'The coin paying for this mint carries a cat. Confirm it below.';

const ASKS_THE_OWNER =
  'This needs a confirmation by the person who owns the wallet, so nothing was signed. Do not send this again on your own. What has to be confirmed: ';
const ASKS_THE_OWNER_AGAIN =
  'What was confirmed has changed since, so nothing was signed. The person who owns the wallet has to confirm again: ';

describe('textForAgent', () => {
  const cat = {
    kind: 'cat',
    catId: CAT_ID,
    number: 49,
    satpoint: `${OUTPOINT}:0`,
    sat: 5_000,
  } as const;
  const otherCat = {
    ...cat,
    catId: OTHER_CAT_ID,
    number: 50,
    satpoint: `${OUTPOINT}:300`,
    sat: 5_300,
  } as const;
  function coin(over: Partial<CatUtxoContent> = {}): CatUtxoContent {
    return {
      indexed: true,
      spent: false,
      valueSats: 546,
      assets: [cat, otherCat],
      runeNames: [],
      runeBalances: null,
      rareSats: [],
      moreRareSats: false,
      ...over,
    };
  }

  it.each<[string, CatUtxoRefusedError | InscribeInputError, 'asks' | 'changed' | 'userMessage']>([
    [
      'a cat’s coin that a confirmation moves',
      new CatUtxoRefusedError(OUTPOINT, unread, requestFor('transfer')),
      'asks',
    ],
    [
      'a cat’s coin with a confirmation of something else',
      new CatUtxoRefusedError(OUTPOINT, unread, requestFor('transfer'), CONSENT_STALE),
      'changed',
    ],
    [
      'a cat’s coin that no confirmation moves',
      new CatUtxoRefusedError(OUTPOINT, refusal({ reason: 'not-on-input', catIds: [CAT_ID] })),
      'userMessage',
    ],
    [
      'a cat’s coin that is spent',
      new CatUtxoRefusedError(OUTPOINT, refusal({ reason: 'spent' }), null, spent),
      'userMessage',
    ],
    [
      'a cat’s coin with other assets and a confirmation of something else',
      new CatUtxoRefusedError(
        OUTPOINT,
        refusal({ reason: 'runes', content: coin({ runeNames: ['UNCOMMON•GOODS'] }) }),
        requestFor('transfer'),
        CONSENT_STALE
      ),
      'changed',
    ],
    [
      'a cat’s coin that could not be read and is spent',
      new CatUtxoRefusedError(OUTPOINT, unread, null, spent),
      'userMessage',
    ],
    [
      'a paying coin where the cat goes',
      aboutTheMint('funding-sat-unconfirmed', CONFIRM_BELOW, true),
      'asks',
    ],
    [
      'a paying coin that carries something elsewhere',
      aboutTheMint('funding-assets-leave', CONFIRM_BELOW, true),
      'asks',
    ],
    [
      'a paying coin with a confirmation of something else',
      aboutTheMint(CONSENT_STALE.code, CONSENT_STALE.userMessage, true),
      'changed',
    ],
    [
      'a paying coin that is spent',
      aboutTheMint('outpoint-spent', OUTPOINT_SPENT_SENTENCES.funding, false),
      'userMessage',
    ],
  ])('%s', (_name, err, kind) => {
    const action = err instanceof CatUtxoRefusedError ? 'transfer' : 'mint';
    const statements = requestFor(action).statements.join(' ').replaceAll(NBSP, ' ');
    const texts = {
      asks: `${ASKS_THE_OWNER}${statements}`,
      changed: `${ASKS_THE_OWNER_AGAIN}${statements}`,
      userMessage: err.userMessage,
    };
    expect(textForAgent(err)).toBe(texts[kind]);
    expect(textForAgent(err)).not.toMatch(ON_A_SCREEN);
  });

  const reasons: Record<CatUtxoRefusalReason, [CatUtxoRefusal, string]> = {
    'content-unknown': [
      refusal({
        reason: 'content-unknown',
        unknownCause: { kind: 'read-failed', detail: 'HTTP 503' },
      }),
      'This coin could not be read, so it cannot be moved safely. Try again.',
    ],
    'no-cat': [refusal({ reason: 'no-cat' }), 'This coin carries no cat.'],
    'multiple-cats': [
      refusal({ reason: 'multiple-cats', content: coin(), unitSatpoint: cat.satpoint }),
      'This coin carries Cat #49 and, on another sat, Cat #50. Moving it would move all of them.',
    ],
    'additional-inscriptions': [
      refusal({ reason: 'additional-inscriptions', content: coin(), unitSatpoint: cat.satpoint }),
      'This coin carries Cat #49 and, on another sat, Cat #50. Moving it would move all of them.',
    ],
    runes: [
      refusal({ reason: 'runes', content: coin({ runeNames: ['UNCOMMON•GOODS'] }) }),
      'This coin also carries Rune UNCOMMON•GOODS (amount unknown). Moving it would move the rune too.',
    ],
    'rare-sats': [
      refusal({
        reason: 'rare-sats',
        content: coin({
          assets: [cat],
          rareSats: [{ sat: '45000000000', block: 9, kind: 'uncommon', offset: 300 }],
        }),
      }),
      'This coin also carries the uncommon sat from block 9. Moving it would move it too.',
    ],
    'duplicate-name': [
      refusal({ reason: 'duplicate-name', content: coin(), catIds: [CAT_ID] }),
      'Cat #49 is named twice. Name each cat and inscription once.',
    ],
    'nothing-on-input': [
      refusal({ reason: 'nothing-on-input' }),
      'This coin carries no cat and no inscription.',
    ],
    'not-named': [
      refusal({ reason: 'not-named', content: coin(), catIds: [OTHER_CAT_ID] }),
      'This coin also carries Cat #50, which is not named. Moving it would move it too.',
    ],
    'not-on-input': [
      refusal({ reason: 'not-on-input', content: coin(), catIds: [CAT_ID] }),
      'This coin does not carry Cat #49.',
    ],
    'offset-not-zero': [
      refusal({ reason: 'offset-not-zero', content: coin(), catIds: [OTHER_CAT_ID] }),
      'Cat #50 does not sit on the first sat of this coin. A coin like this cannot be traded for now.',
    ],
    spent: [refusal({ reason: 'spent' }), OUTPOINT_SPENT_SENTENCES.transfer],
  };

  it.each(Object.entries(reasons))(
    '%s: one sentence, and what the owner confirms',
    (_name, row) => {
      const [facts, sentence] = row;
      const code = facts.reason === 'spent' ? spent : null;
      expect(textForAgent(new CatUtxoRefusedError(OUTPOINT, facts, null, code))).toBe(sentence);
      if (code) return;
      const request = requestFor('transfer');
      expect(textForAgent(new CatUtxoRefusedError(OUTPOINT, facts, request))).toBe(
        `${ASKS_THE_OWNER}${request.statements.join(' ').replaceAll(NBSP, ' ')}`
      );
    }
  );

  it('keeps no number and word together: that is for the window', () => {
    const err = aboutTheMint('outpoint-spent', `The coin of 546${NBSP}sats is spent.`, false);
    expect(textForAgent(err)).toBe('The coin of 546 sats is spent.');
  });
});

describe('answerForAgent', () => {
  const request = requestFor('mint');
  const count = {
    kind: 'inscription' as const,
    label: '12\u00A0inscriptions',
    items: [],
    complete: true,
  };
  function answer(textForTheAgent: string): Cat21RpcResult {
    return {
      ok: false,
      value: {
        reason: 'intent-invariant-violated',
        detail: 'funding-sat-unconfirmed: It carries 12\u00A0inscriptions.',
        detailCounts: [count],
        consentFacts: {
          code: 'funding-sat-unconfirmed',
          userMessage: 'It carries 12\u00A0inscriptions.',
          userMessageCounts: [count],
          requests: [request],
          landingInfo: [],
          landingInfoDetails: [],
        },
        textForAgent: textForTheAgent,
      },
    };
  }

  it('keeps the lists behind the counts with the same text', () => {
    const told = answerForAgent(answer('It carries 12 inscriptions.'));
    expect(told).toMatchObject({
      value: {
        detail: 'funding-sat-unconfirmed: It carries 12 inscriptions.',
        detailCounts: [count],
        consentFacts: { userMessageCounts: [count], requests: [request] },
      },
    });
    expect(JSON.stringify(told)).not.toContain('textForAgent');
  });

  it('gives another text without counts, and always the requests', () => {
    expect(answerForAgent(answer('funding: carries assets, unconfirmed'))).toEqual({
      ok: false,
      value: {
        reason: 'intent-invariant-violated',
        detail: 'funding-sat-unconfirmed: funding: carries assets, unconfirmed',
        consentFacts: {
          code: 'funding-sat-unconfirmed',
          userMessage: 'funding: carries assets, unconfirmed',
          userMessageCounts: [],
          requests: [request],
          landingInfo: [],
          landingInfoDetails: [],
        },
      },
    });
  });

  it('leaves every other answer as it is', () => {
    const other: Cat21RpcResult = {
      ok: false,
      value: { reason: 'policy-denied', detail: 'fee-rate-above-ceiling' },
    };
    expect(answerForAgent(other)).toBe(other);
  });
});
