// @vitest-environment jsdom
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConsentDialog } from '@tests/unit/cat21-consent-dialog';
import { isBefore } from '@tests/unit/document-order';
import {
  type AssetConsentItem,
  type AssetConsentRequest,
  type AssetDestination,
  type CatUtxoContent,
  type NamedAsset,
  Network,
  assetConsentRequest,
  consentGiven,
  keepNumbersOnOneLine,
  normalizeInscriptionId,
  parseCatId,
} from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  consentOutlookOf,
  currentTransferConsentKey,
  transferConsentKey,
} from '@app/pages/cat21-confirm/consent-outlook';
import type { DeclaredCat21Intent } from '@app/pages/cat21-confirm/declared-cat21-intent';

import {
  type CatUnitState,
  type ConsentOutlook,
  cantAcceptLabel,
  consentHoldsApprove,
  readCatUnit,
  readConfirmableCatUnit,
} from './cat21-cat-unit.model';
import type { FundingPreviewState } from './cat21-funding-notice.model';

// The second a button waits is of no matter here.
vi.mock(
  '@app/features/shown-fee/use-deliberate-press',
  () => import('@tests/unit/approve-without-hold')
);

/**
 * Confirming, by name, that assets leave with a transfer or an accepted bid
 * (the SDK's `AssetConsentRequest`): the manual confirm dialog shows the SDK's
 * sentence and one unticked checkbox per request, labelled with the request's
 * `statements` word for word, holds Approve until it is ticked, and passes
 * the ticked request's token on Approve. The coin is read through the SDK's
 * confirmable reads (`readConfirmableCatUnit`); the request is the SDK's own
 * (`assetConsentRequest`), so its statements and token are the real ones. The
 * dialog is composed as the confirm route composes it (`ConsentDialog`); the
 * route's wiring is pinned by the architecture spec, the service's use of the
 * confirmation by `cat21-rpc.service.spec.ts`.
 */

const TXID = 'ab'.repeat(32);
const OUTPOINT = `${TXID}:0`;
const CAT_ID = parseCatId('c1'.repeat(32));
const INSCRIPTION_ID = normalizeInscriptionId(`${'d3'.repeat(32)}i0`);
const RECIPIENT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

const cat = {
  kind: 'cat' as const,
  catId: CAT_ID,
  number: 12,
  satpoint: `${OUTPOINT}:0`,
  sat: 1_000,
};
const onlyTheCat: CatUtxoContent = {
  indexed: true,
  spent: false,
  assets: [cat],
  runeNames: [],
  runeBalances: null,
  rareSats: [],
  moreRareSats: false,
};
const inscriptionElsewhere: CatUtxoContent = {
  ...onlyTheCat,
  assets: [
    cat,
    {
      kind: 'inscription',
      inscriptionId: INSCRIPTION_ID,
      number: 7,
      satpoint: `${OUTPOINT}:330`,
      sat: 1_330,
    },
  ],
};
const withRunes: CatUtxoContent = {
  ...onlyTheCat,
  runeNames: ['UNCOMMON•GOODS'],
  runeBalances: { 'UNCOMMON•GOODS': { amount: '1', divisibility: 0, symbol: null } },
};
const noCat: CatUtxoContent = { ...onlyTheCat, assets: [] };

function portOf(content: CatUtxoContent | null) {
  return {
    inspectCatUtxo: () =>
      content ? Promise.resolve(content) : Promise.reject(new Error('ord answered HTTP 503')),
  };
}

function output(kind: 'recipient' | 'buyer', vout: number): AssetDestination {
  return { kind, vout, script: `0014${'11'.repeat(20)}`, address: RECIPIENT };
}

/** The two assets the requests name, as the SDK names an asset on a coin. */
const INSCRIPTION: NamedAsset = {
  kind: 'inscription',
  id: INSCRIPTION_ID,
  name: `Inscription ${INSCRIPTION_ID}`,
  link: { kind: 'inscription', ref: INSCRIPTION_ID },
};
const RUNE: NamedAsset = {
  kind: 'rune',
  id: 'UNCOMMON•GOODS',
  name: 'Rune UNCOMMON•GOODS 1',
  link: { kind: 'rune', ref: 'UNCOMMON•GOODS' },
};

function consentItem(asset: NamedAsset, destination: AssetDestination): AssetConsentItem {
  return { kind: asset.kind, id: asset.id, text: asset.name, link: asset.link, destination };
}

function transferRequest(vout = 0): AssetConsentRequest {
  return assetConsentRequest({
    network: Network.Mainnet,
    action: 'transfer',
    role: 'cat-utxo',
    outpoint: OUTPOINT,
    reason: 'additional-inscriptions',
    items: [consentItem(INSCRIPTION, output('recipient', vout))],
    moreRareSats: null,
    unchecked: null,
    reinscription: null,
  });
}

const transferIntent = {
  catId: CAT_ID,
  recipient: RECIPIENT,
  feeRate: 5,
  mode: 'manual' as const,
};
const acceptNames = { catIds: [CAT_ID], inscriptionIds: [] };
const acceptIntent = {
  bidPsbt: 'aabbcc',
  expectedCatId: CAT_ID,
  expectedCatIds: [CAT_ID],
  expectedInscriptionIds: [],
  expectedPriceSats: 21_000,
  expectedSellerUtxo: { txid: TXID, vout: 0 },
  mode: 'manual' as const,
};

afterEach(cleanup);

/** No request computed for the dialog's current inputs yet. */
const UNKNOWN: ConsentOutlook = { status: 'unknown' };
/** A request computed for the current inputs; null when nothing leaves. */
function known(request: AssetConsentRequest | null): ConsentOutlook {
  return { status: 'known', request, stays: [] };
}

function approve() {
  return screen.getByTestId('cat21-confirmation-approve');
}
function box() {
  return screen.getByTestId('cat21-asset-consent-checkbox');
}
function statements() {
  return screen.getAllByTestId('cat21-asset-consent-statement').map(node => node.textContent);
}

async function renderTransfer(request: AssetConsentRequest, onApprove = vi.fn()) {
  const state = await readConfirmableCatUnit(portOf(inscriptionElsewhere), OUTPOINT, {
    transferOf: CAT_ID,
  });
  const view = render(
    <ConsentDialog
      intent={transferIntent}
      state={state}
      outlook={known(request)}
      onApprove={onApprove}
    />
  );
  return { state, view, onApprove };
}

describe('the asset consent checkbox (transfer confirm and accept bid)', () => {
  it('shows the SDK warning and one unticked box labelled with the statements, before a held CTA', async () => {
    const request = transferRequest();
    const { state } = await renderTransfer(request);
    expect(state).toMatchObject({ status: 'needs-consent', rule: 'transfer' });
    const notice = screen.getByTestId('cat21-cat-unit-confirm');
    expect(notice.textContent).toContain(INSCRIPTION_ID);
    expect(screen.getAllByTestId('cat21-asset-consent-checkbox')).toHaveLength(1);
    expect(box()).toHaveProperty('checked', false);
    expect(statements()).toEqual(request.statements);
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(isBefore(notice, approve())).toBe(true);
    expect(isBefore(box(), approve())).toBe(true);
  });

  it('enables the CTA once ticked, passes the token on Approve, and holds it again when unticked', async () => {
    const request = transferRequest();
    const { onApprove } = await renderTransfer(request);
    fireEvent.click(box());
    expect(box()).toHaveProperty('checked', true);
    expect(approve().hasAttribute('disabled')).toBe(false);
    fireEvent.click(approve());
    expect(onApprove).toHaveBeenCalledWith([{ token: request.token }]);
    fireEvent.click(box());
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('unticks when the request token changes (another fee or coin), and holds the CTA', async () => {
    const { state, view } = await renderTransfer(transferRequest(0));
    fireEvent.click(box());
    expect(approve().hasAttribute('disabled')).toBe(false);
    const changed = transferRequest(1);
    view.rerender(
      <ConsentDialog
        intent={transferIntent}
        state={state}
        outlook={known(changed)}
        onApprove={vi.fn()}
      />
    );
    expect(box()).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('never starts ticked: a dialog opened again shows the box unticked', async () => {
    const request = transferRequest();
    const first = await renderTransfer(request);
    fireEvent.click(box());
    first.view.unmount();
    await renderTransfer(request);
    expect(box()).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('holds the CTA while the request is not known yet, with no box', async () => {
    const state = await readConfirmableCatUnit(portOf(inscriptionElsewhere), OUTPOINT, {
      transferOf: CAT_ID,
    });
    render(
      <ConsentDialog intent={transferIntent} state={state} outlook={UNKNOWN} onApprove={vi.fn()} />
    );
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    expect(approve().hasAttribute('disabled')).toBe(true);
  });
});

describe('a request that counts', () => {
  const HUNDREDS = 300;

  function inscription(position: number): NamedAsset {
    const id = `${position.toString(16).padStart(64, '0')}i0`;
    return { kind: 'inscription', id, name: `Inscription ${id}`, link: null };
  }
  const input = {
    network: Network.Mainnet,
    action: 'transfer' as const,
    role: 'cat-utxo' as const,
    outpoint: OUTPOINT,
    reason: 'additional-inscriptions',
    items: Array.from({ length: HUNDREDS }, (_, position) =>
      consentItem(inscription(position + 1), output('recipient', 0))
    ),
    moreRareSats: null,
    unchecked: null,
    reinscription: null,
  };

  it('stands under the list of everything it counts, in the order an agent gets it', async () => {
    const request = assetConsentRequest(input);
    await renderTransfer(request);
    const [{ counts }] = request.statementDetails;
    const [label] = screen.getAllByTestId('cat21-asset-consent-count-label');
    expect(label.textContent).toBe(counts[0].label);
    expect(statements()).toEqual(request.statements);
    expect(request.statements[0]).toContain(counts[0].label);
    expect(
      screen.getAllByTestId('cat21-asset-consent-count-row').map(row => row.textContent)
    ).toEqual(input.items.map(({ text }) => text));
    expect(isBefore(label, box())).toBe(true);
    expect(box()).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
    fireEvent.click(box());
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  const RARE_SAT: NamedAsset = {
    kind: 'rare-sat',
    id: '5000000000',
    name: 'Rare sat 5000000000',
    link: null,
  };
  const moreThanListed = { items: [RARE_SAT], destinations: [output('recipient', 0)] };

  it('more rare sats than are listed: the listed ones stand above the box, which says "more than"', async () => {
    const request = assetConsentRequest({ ...input, items: [], moreRareSats: moreThanListed });
    expect(request.statementDetails[0].counts[0].complete).toBe(false);
    await renderTransfer(request);
    expect(screen.queryByTestId('cat21-asset-consent-unread')).toBeNull();
    expect(statements()).toEqual([
      keepNumbersOnOneLine(
        `I know that this coin carries more than 1 rare sat, and whatever of them leaves goes to the recipient (${RECIPIENT}).`
      ),
    ]);
    const [label] = screen.getAllByTestId('cat21-asset-consent-count-label');
    expect(isBefore(label, box())).toBe(true);
    expect(box()).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
    fireEvent.click(box());
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  /** What was read on a coin whose rest could not be: the listed rare sats are not all of them. */
  const readInPart: NonNullable<AssetConsentRequest['unchecked']> = {
    destinations: [output('recipient', 0)],
    known: [RARE_SAT],
    moved: [],
    moreRareSats: true,
  };
  function partRequest(unchecked: Partial<typeof readInPart>, over: Partial<typeof input> = {}) {
    return assetConsentRequest({
      ...input,
      items: [],
      ...over,
      unchecked: { ...readInPart, ...unchecked },
    });
  }

  it('a coin read in part with more rare sats than are listed can be confirmed', async () => {
    const request = partRequest({});
    expect(request.statementDetails[0].counts.map(({ complete }) => complete)).toEqual([false]);
    await renderTransfer(request);
    expect(screen.queryByTestId('cat21-asset-consent-unread')).toBeNull();
    expect(statements()).toEqual([
      keepNumbersOnOneLine(
        `I know that this coin carries more than 1 rare sat, that the rest of its contents could not be checked, so the cat may not be on it, and that all of it goes to the recipient (${RECIPIENT}).`
      ),
    ]);
    const [label] = screen.getAllByTestId('cat21-asset-consent-count-label');
    expect(isBefore(label, box())).toBe(true);
    expect(box()).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
    fireEvent.click(box());
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  const open: [string, AssetConsentRequest][] = [
    [
      'a coin nobody could read that counts more than it lists',
      assetConsentRequest({
        ...input,
        items: [],
        moreRareSats: moreThanListed,
        unchecked: { destinations: [output('recipient', 0)], known: [] },
      }),
    ],
    [
      'more rare sats of which none is listed',
      assetConsentRequest({
        ...input,
        items: [],
        moreRareSats: { ...moreThanListed, items: [] },
      }),
    ],
    ['an open count of anything but rare sats', withAnOpenCount('inscription')],
    [
      'more rare sats the request itself does not speak of',
      {
        ...assetConsentRequest({ ...input, items: [], moreRareSats: moreThanListed }),
        moreRareSats: null,
      },
    ],
    [
      'a coin read in part that does not say that there are more rare sats',
      { ...partRequest({}), unchecked: { ...readInPart, moreRareSats: undefined } },
    ],
    ['a coin read in part with more rare sats, none listed', partRequest({ known: [] })],
    [
      'a coin read in part with an open count of anything but rare sats',
      withOpen(
        'inscription',
        partRequest({
          known: [
            ...Array.from({ length: HUNDREDS }, (_, position) => inscription(position + 1)),
            RARE_SAT,
          ],
        })
      ),
    ],
    [
      'a coin read in part whose request speaks of more rare sats twice',
      { ...partRequest({}), moreRareSats: moreThanListed },
    ],
  ];
  /** The request for more rare sats than are listed, with a second count that is open too. */
  function withAnOpenCount(kind: NamedAsset['kind']): AssetConsentRequest {
    return withOpen(kind, assetConsentRequest({ ...input, moreRareSats: moreThanListed }));
  }
  function withOpen(kind: NamedAsset['kind'], request: AssetConsentRequest): AssetConsentRequest {
    return {
      ...request,
      statementDetails: request.statementDetails.map(statement => ({
        ...statement,
        counts: statement.counts.map(count =>
          count.kind === kind ? { ...count, complete: false } : count
        ),
      })),
    };
  }
  it.each(open)(
    '%s: no box, the coin reads as one that was not read, and stays',
    async (_name, request) => {
      await renderTransfer(request);
      expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
      expect(screen.getByTestId('cat21-asset-consent-unread').textContent).toBe(
        'This coin could not be read, so it cannot be moved safely. Try again.'
      );
      expect(approve().hasAttribute('disabled')).toBe(true);
    }
  );

  it('is confirmed only by its own token: the one of the first form of tokens gives nothing', () => {
    const request = transferRequest();
    // The same request, bound the way tokens of version 1 bound it.
    const [item] = request.items;
    const { kind, vout, script } = item.destination;
    const earlier = bytesToHex(
      sha256(
        utf8ToBytes(
          JSON.stringify([
            'ordpool-sdk/asset-consent/1',
            request.network,
            request.action,
            request.role,
            request.outpoint,
            request.reason,
            [[item.text, [kind, vout, script]]],
            null,
            null,
          ])
        )
      )
    );
    expect(consentGiven(request, [{ token: request.token }])).toBe(true);
    expect(consentGiven(request, [{ token: earlier }])).toBe(false);
    expect(
      consentHoldsApprove({ status: 'not-applicable' }, known(request), [{ token: earlier }])
    ).toBe(true);
  });
});

describe('either source of a request holds the CTA', () => {
  it('the coin’s read needs a confirmation and no request is known: CTA held, no box', async () => {
    const state = await readConfirmableCatUnit(portOf(inscriptionElsewhere), OUTPOINT, {
      transferOf: CAT_ID,
    });
    render(
      <ConsentDialog intent={transferIntent} state={state} outlook={UNKNOWN} onApprove={vi.fn()} />
    );
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('the coin’s read says it moves, yet the preview has a request: box shown, CTA held until ticked', async () => {
    // The two reads can differ (another answer between them); the request
    // still has to be confirmed before anything is signed.
    const state = await readConfirmableCatUnit(portOf(onlyTheCat), OUTPOINT, {
      transferOf: CAT_ID,
    });
    expect(state).toMatchObject({ status: 'movable' });
    const request = transferRequest();
    render(
      <ConsentDialog
        intent={transferIntent}
        state={state}
        outlook={known(request)}
        onApprove={vi.fn()}
      />
    );
    expect(statements()).toEqual(request.statements);
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(isBefore(box(), approve())).toBe(true);
    fireEvent.click(box());
    expect(approve().hasAttribute('disabled')).toBe(false);
  });
});

describe('transfer confirm', () => {
  it('a cat coin with nothing beyond the cat’s sat needs no confirmation', async () => {
    const state = await readConfirmableCatUnit(portOf(onlyTheCat), OUTPOINT, {
      transferOf: CAT_ID,
    });
    render(
      <ConsentDialog intent={transferIntent} state={state} outlook={UNKNOWN} onApprove={vi.fn()} />
    );
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it('a coin with no cat stays refused: no box, CTA held', async () => {
    const state = await readConfirmableCatUnit(portOf(noCat), OUTPOINT, { transferOf: CAT_ID });
    expect(state).toMatchObject({ status: 'refused', rule: 'transfer' });
    render(
      <ConsentDialog intent={transferIntent} state={state} outlook={UNKNOWN} onApprove={vi.fn()} />
    );
    expect(screen.getByTestId('cat21-cat-unit-refused')).toBeTruthy();
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    expect(approve().hasAttribute('disabled')).toBe(true);
  });
});

describe('accept bid confirm (the seller)', () => {
  function acceptRequest(reason: string, unchecked: boolean): AssetConsentRequest {
    return assetConsentRequest({
      network: Network.Mainnet,
      action: 'accept-bid',
      role: 'seller-utxo',
      outpoint: OUTPOINT,
      reason,
      items: unchecked ? [] : [consentItem(RUNE, output('buyer', 0))],
      moreRareSats: null,
      unchecked: unchecked ? { destinations: [output('buyer', 0)], known: [] } : null,
      reinscription: null,
    });
  }

  it.each([
    ['runes', withRunes, acceptRequest('runes', false)],
    ['content that could not be checked', null, acceptRequest('content-unknown', true)],
  ])(
    'a coin with %s shows the request; the accept label stays, enabled once ticked',
    async (_label, content, request) => {
      const state = await readConfirmableCatUnit(portOf(content), OUTPOINT, { names: acceptNames });
      expect(state).toMatchObject({ status: 'needs-consent', rule: 'bid' });
      render(
        <ConsentDialog
          intent={acceptIntent}
          state={state}
          outlook={known(request)}
          onApprove={vi.fn()}
        />
      );
      expect(statements()).toEqual(request.statements);
      expect(approve().hasAttribute('disabled')).toBe(true);
      expect(approve().textContent).not.toBe(cantAcceptLabel);
      expect(isBefore(box(), approve())).toBe(true);
      fireEvent.click(box());
      expect(approve().hasAttribute('disabled')).toBe(false);
      expect(approve().textContent).toBe('Accept bid');
    }
  );

  it.each([
    [
      'an item away from the coin’s first sat',
      inscriptionElsewhere,
      { ...acceptNames, inscriptionIds: [INSCRIPTION_ID] },
    ],
    ['a named item missing', onlyTheCat, { ...acceptNames, inscriptionIds: [INSCRIPTION_ID] }],
    ['nothing on the coin', noCat, acceptNames],
  ])('%s stays “Can’t accept this coin”, with no box', async (_label, content, names) => {
    const state = await readConfirmableCatUnit(portOf(content), OUTPOINT, { names });
    expect(state).toMatchObject({ status: 'refused', rule: 'bid' });
    render(
      <ConsentDialog intent={acceptIntent} state={state} outlook={UNKNOWN} onApprove={vi.fn()} />
    );
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    expect(approve().textContent).toBe(cantAcceptLabel);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });
});

describe('the transfer preview releases Approve only for the dialog’s current inputs', () => {
  const OWN_ORDINALS = 'bc1putuzj9lyfcm8fef9jpy85nmh33cxuq9u6wyuk536t9kemdk37yjqmkc0pg';

  /** A finished transfer preview, computed for `recipient` on the coin at OUTPOINT. */
  function finishedPreview(
    request: AssetConsentRequest | null,
    recipient: string
  ): FundingPreviewState {
    return {
      status: 'ready',
      assets: null,
      fundingUtxo: null,
      cause: null,
      picker: {
        candidates: [],
        recommended: null,
        recommendationStatus: 'auto',
        candidateFees: [],
        droppedSelection: null,
        recommendedUsable: true,
      },
      costs: {
        vsize: null,
        feeSats: null,
        changeSats: null,
        absorbedSubDustSats: null,
        catSats: null,
      },
      assetConsentRequest: request,
      consentKey: transferConsentKey(recipient, OUTPOINT, transferIntent.feeRate),
    };
  }

  /** The route's outlook for a transfer to `recipient` with the preview `preview`. */
  async function outlookFor(recipient: string, preview: FundingPreviewState) {
    const state = await readConfirmableCatUnit(portOf(inscriptionElsewhere), OUTPOINT, {
      transferOf: CAT_ID,
    });
    const declared = {
      kind: 'transfer',
      intent: { ...transferIntent, recipient },
    } satisfies DeclaredCat21Intent;
    const outlook = consentOutlookOf(
      'transfer',
      preview,
      null,
      currentTransferConsentKey(declared, state)
    );
    return { state, outlook, intent: declared.intent };
  }

  it('a finished preview that found nothing leaving releases Approve: no box, the notice still names both', async () => {
    const { state, outlook, intent } = await outlookFor(
      OWN_ORDINALS,
      finishedPreview(null, OWN_ORDINALS)
    );
    expect(state).toMatchObject({ status: 'needs-consent' });
    expect(outlook).toEqual(known(null));
    render(<ConsentDialog intent={intent} state={state} outlook={outlook} onApprove={vi.fn()} />);
    const notice = screen.getByTestId('cat21-cat-unit-confirm');
    expect(notice.textContent).toContain('Cat #12');
    expect(notice.textContent).toContain(INSCRIPTION_ID);
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it.each([
    ['still loading', { status: 'loading' } satisfies FundingPreviewState],
    ['failed', { status: 'error' } satisfies FundingPreviewState],
  ])('a preview %s holds Approve, with no box', async (_label, preview) => {
    const { state, outlook, intent } = await outlookFor(OWN_ORDINALS, preview);
    expect(outlook).toEqual(UNKNOWN);
    render(<ConsentDialog intent={intent} state={state} outlook={outlook} onApprove={vi.fn()} />);
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('a preview for the recipient before a change counts no more: held until the new one finishes', async () => {
    // Finished for the own address; the recipient is now a foreign one.
    const stale = await outlookFor(RECIPIENT, finishedPreview(null, OWN_ORDINALS));
    expect(stale.outlook).toEqual(UNKNOWN);
    const view = render(
      <ConsentDialog
        intent={stale.intent}
        state={stale.state}
        outlook={stale.outlook}
        onApprove={vi.fn()}
      />
    );
    expect(approve().hasAttribute('disabled')).toBe(true);
    // The preview for the foreign recipient finishes with a request.
    const request = transferRequest();
    const fresh = await outlookFor(RECIPIENT, finishedPreview(request, RECIPIENT));
    expect(fresh.outlook).toEqual(known(request));
    view.rerender(
      <ConsentDialog
        intent={fresh.intent}
        state={fresh.state}
        outlook={fresh.outlook}
        onApprove={vi.fn()}
      />
    );
    expect(box()).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('the own-address result arriving late, after a switch to a foreign address, releases nothing; the foreign result shows the box', async () => {
    const late = await outlookFor(RECIPIENT, finishedPreview(null, OWN_ORDINALS));
    expect(late.outlook).toEqual(UNKNOWN);
    expect(consentHoldsApprove(late.state, late.outlook, [])).toBe(true);
    const request = transferRequest();
    const foreign = await outlookFor(RECIPIENT, finishedPreview(request, RECIPIENT));
    render(
      <ConsentDialog
        intent={foreign.intent}
        state={foreign.state}
        outlook={foreign.outlook}
        onApprove={vi.fn()}
      />
    );
    expect(statements()).toEqual(request.statements);
    expect(box()).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('a preview for another cat coin or another fee rate counts no more', async () => {
    const state = await readConfirmableCatUnit(portOf(inscriptionElsewhere), OUTPOINT, {
      transferOf: CAT_ID,
    });
    const declared = { kind: 'transfer', intent: transferIntent } satisfies DeclaredCat21Intent;
    const current = currentTransferConsentKey(declared, state);
    for (const key of [
      transferConsentKey(RECIPIENT, `${TXID}:1`, transferIntent.feeRate),
      transferConsentKey(RECIPIENT, OUTPOINT, transferIntent.feeRate + 1),
    ]) {
      const preview = { ...finishedPreview(null, RECIPIENT), consentKey: key };
      expect(consentOutlookOf('transfer', preview, null, current)).toEqual(UNKNOWN);
    }
  });
});

describe('agents and the buyer', () => {
  it('the strict read (an agent’s request, a placed bid) refuses runes with no request', async () => {
    const state: CatUnitState = await readCatUnit(portOf(withRunes), OUTPOINT, 'accept', {
      source: 'request',
      names: acceptNames,
    });
    expect(state).toMatchObject({ status: 'refused', reason: 'runes' });
    render(
      <ConsentDialog intent={acceptIntent} state={state} outlook={UNKNOWN} onApprove={vi.fn()} />
    );
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    expect(approve().textContent).toBe(cantAcceptLabel);
  });
});
