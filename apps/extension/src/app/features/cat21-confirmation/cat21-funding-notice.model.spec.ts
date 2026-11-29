import type { ExpertRequiredCause, UtxoAssetDetail } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import {
  type FundingCandidate,
  type FundingCosts,
  type FundingPickerSource,
  type FundingPreviewState,
  coinListOpener,
  describeFundingNotice,
  describeFundingPicker,
  fundingPickerRuneNames,
  fundingPreviewCoin,
  isApproveBlocked,
  namedNoticeChrome,
  noticeBesideError,
  noticeRuneNames,
  truncateMiddle,
  txidOfInscriptionId,
} from './cat21-funding-notice.model';

/**
 * `describeFundingNotice` + `isApproveBlocked` are the pure decision behind the
 * funding-safety notice AND the CTA gate, the single most safety-relevant
 * branch in the manual cat flow. Deriving both from ONE model is what stops the
 * notice and the button from disagreeing. Each case is mutation-checkable here
 * without a render harness:
 *
 *   - `ready` / `not-applicable` → `none`, CTA live: a clean funding shows no
 *     notice (only the collapsed coin picker link, `describeFundingPicker`).
 *   - `loading`  → `checking`, CTA HELD. Funding safety isn't known yet, so a
 *     click must not be able to outrun the answer and spend an asset coin.
 *   - `error`    → `blocked`, CTA HELD. Fail closed on a scan/simulate failure.
 *   - `asset-notice` → NAME each asset (not count it), CTA live (the human
 *     decides on a separate-payment-address wallet).
 *   - `insufficient` / `expert-required` → `blocked`, CTA HELD.
 */

const empty: UtxoAssetDetail = {
  inscriptionIds: [],
  runeNames: [],
  catIds: [],
  cats: [],
  catSat: null,
  rareSat: null,
};

const INSCRIPTION_ID = `${'ab'.repeat(32)}i0`;

/**
 * The separator the SDK's coin card puts between the fee and the outpoint
 * (`coinCardView().metaLine`), written as an escape: the cat21 folders carry no
 * middle dot of their own (`cat21-typography.spec.ts`).
 */
const sdkCardSeparator = ` ${String.fromCharCode(0xb7)} `;

/** A preview whose picker has nothing to list: the notice tests do not read it. */
const NO_PICKER: FundingPickerSource = {
  candidates: [],
  recommended: null,
  recommendationStatus: 'insufficient',
  candidateFees: [],
  droppedSelection: null,
};
const NO_COSTS: FundingCosts = { vsize: null, feeSats: null, changeSats: null, catSats: null };
const CAT_ID = `${'cd'.repeat(32)}i0`;

function assetNotice(assets: Partial<UtxoAssetDetail>): FundingPreviewState {
  return {
    status: 'asset-notice',
    assets: { ...empty, ...assets },
    fundingUtxo: null,
    cause: null,
    picker: NO_PICKER,
    costs: NO_COSTS,
  };
}

describe('describeFundingNotice', () => {
  it('shows NOTHING and leaves the CTA live on a clean funding (ready)', () => {
    // Mutation: change this to anything but `none` and the safe screenshot grows
    // a scary asset box under a perfectly safe mint.
    const model = describeFundingNotice({
      status: 'ready',
      assets: null,
      fundingUtxo: null,
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    });
    expect(model).toEqual({ kind: 'none' });
    expect(isApproveBlocked(model)).toBe(false);
  });

  it('shows NOTHING and leaves the CTA live when no preview is wired (not-applicable)', () => {
    const model = describeFundingNotice({ status: 'not-applicable' });
    expect(model).toEqual({ kind: 'none' });
    expect(isApproveBlocked(model)).toBe(false);
  });

  it('HOLDS the CTA with a checking line while the preview is loading', () => {
    // The safety-critical gate: until funding safety is known, a click must not
    // proceed. Flipping this to `none` would let a click in the async window
    // spend an asset coin before the notice ever renders.
    const model = describeFundingNotice({ status: 'loading' });
    expect(model.kind).toBe('checking');
    expect(isApproveBlocked(model)).toBe(true);
  });

  it('HOLDS the CTA and fails closed when the preview errors (contents unknown)', () => {
    // A failed scan means we do not know what the coin carries, so a click could
    // spend an asset without the notice ever showing. Hold the CTA.
    const model = describeFundingNotice({ status: 'error' });
    expect(model.kind).toBe('unavailable');
    expect(isApproveBlocked(model)).toBe(true);
  });

  it('HOLDS the CTA on expert-required (a scan miss, contents unknown)', () => {
    const model = describeFundingNotice({
      status: 'expert-required',
      assets: null,
      fundingUtxo: null,
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    });
    expect(model.kind).toBe('unavailable');
    if (model.kind === 'unavailable') expect(model.reason).toMatch(/content-checked/u);
    expect(isApproveBlocked(model)).toBe(true);
  });

  // `expert-required` carries the SDK's `expertRequiredCause`, and the notice
  // reads it instead of assuming a scan miss. Per cause, the GATE (CTA held) and
  // the JUSTIFICATION (what the notice says) are separate tests: a gate-only test
  // stays green while the warning beside it disappears.
  function expertRequired(
    cause: ExpertRequiredCause | null,
    assets: UtxoAssetDetail | null = null
  ): FundingPreviewState {
    return {
      status: 'expert-required',
      assets,
      fundingUtxo: null,
      cause,
      picker: NO_PICKER,
      costs: NO_COSTS,
    };
  }

  it('expert-required, cause unknown-content: CTA HELD', () => {
    expect(isApproveBlocked(describeFundingNotice(expertRequired('unknown-content')))).toBe(true);
  });

  it('expert-required, cause unknown-content: unavailable with the scan-failed reason', () => {
    const model = describeFundingNotice(expertRequired('unknown-content'));
    expect(model.kind).toBe('unavailable');
    if (model.kind === 'unavailable') expect(model.reason).toMatch(/could not be content-checked/u);
  });

  it('expert-required, cause unnamed-assets: CTA HELD', () => {
    expect(isApproveBlocked(describeFundingNotice(expertRequired('unnamed-assets')))).toBe(true);
  });

  it('expert-required, cause unnamed-assets: unavailable with its own reason (assets found, none named)', () => {
    const model = describeFundingNotice(expertRequired('unnamed-assets'));
    expect(model.kind).toBe('unavailable');
    if (model.kind !== 'unavailable') return;
    // Not the scan-failure text: the scan worked and found assets it could not
    // identify, so "the index is unreachable" would be false.
    expect(model.reason).toMatch(/could not identify/u);
    expect(model.reason).not.toMatch(/unreachable/u);
  });

  it('expert-required, cause named-assets (one-address account): CTA HELD', () => {
    const model = describeFundingNotice(
      expertRequired('named-assets', { ...empty, inscriptionIds: [INSCRIPTION_ID] })
    );
    expect(isApproveBlocked(model)).toBe(true);
  });

  it('expert-required, cause named-assets (one-address account): a held notice that NAMES each asset with the same rows as asset-notice', () => {
    const assets: UtxoAssetDetail = {
      inscriptionIds: [INSCRIPTION_ID],
      runeNames: ['UNCOMMON•GOODS'],
      catIds: [CAT_ID],
      cats: [{ id: CAT_ID, number: null }],
      catSat: null,
      rareSat: { sat: '1', block: 5, rarity: 'epic' },
    };
    const blocked = describeFundingNotice(expertRequired('named-assets', assets));
    const notice = describeFundingNotice(assetNotice(assets));
    if (blocked.kind !== 'assets-blocked' || notice.kind !== 'assets') {
      throw new Error(`expected assets-blocked + assets, got ${blocked.kind} + ${notice.kind}`);
    }
    expect(blocked.rows).toEqual(notice.rows);
    expect(blocked.rows.map(r => r.label)).toEqual(['Inscription', 'Rune', 'Cat', 'Rare sat']);
    // It says why nothing is spent, not "continue only if you mean to".
    expect(blocked.intro).toMatch(/none is spent unless you pick one in the list below/u);
    expect(blocked.intro).not.toBe(notice.intro);
  });

  it('expert-required, cause null: CTA HELD', () => {
    expect(isApproveBlocked(describeFundingNotice(expertRequired(null)))).toBe(true);
  });

  it('expert-required, cause null: fails closed to the scan-failed reason', () => {
    const model = describeFundingNotice(expertRequired(null));
    expect(model.kind).toBe('unavailable');
    if (model.kind === 'unavailable') expect(model.reason).toMatch(/could not be content-checked/u);
  });

  it('scanning: shows the checking line and HOLDS the CTA (never an empty asset notice)', () => {
    const model = describeFundingNotice({
      status: 'scanning',
      assets: null,
      fundingUtxo: null,
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    });
    expect(model).toEqual({ kind: 'checking' });
    expect(isApproveBlocked(model)).toBe(true);
  });

  it('shows "add funds" on insufficient but LEAVES the CTA live (no coin to lose)', () => {
    // There is provably no covering coin, so a click cannot lose an asset: the
    // service blocks it, and a cap violation (checked before funding) surfaces
    // first. Disabling here would hide that more-actionable message AND break the
    // real-extension caps-manual-rejection proof, which clicks Approve on an
    // unfunded wallet. Flipping isApproveBlocked to true here is the regression.
    const model = describeFundingNotice({
      status: 'insufficient',
      assets: null,
      fundingUtxo: null,
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    });
    expect(model.kind).toBe('insufficient');
    if (model.kind === 'insufficient') expect(model.reason).toMatch(/Add funds/u);
    expect(isApproveBlocked(model)).toBe(false);
  });

  it('NAMES an inscription, links it to its tx, and leaves the CTA live', () => {
    const model = describeFundingNotice(assetNotice({ inscriptionIds: [INSCRIPTION_ID] }));
    expect(model.kind).toBe('assets');
    if (model.kind !== 'assets') return;
    expect(model.rows).toHaveLength(1);
    expect(model.rows[0]).toMatchObject({
      label: 'Inscription',
      name: truncateMiddle(INSCRIPTION_ID),
      title: INSCRIPTION_ID,
      linkTxid: txidOfInscriptionId(INSCRIPTION_ID),
    });
    expect(model.rows[0].linkTxid).toBe('ab'.repeat(32));
    // Named, not blocked: the human may proceed after seeing it.
    expect(isApproveBlocked(model)).toBe(false);
  });

  it('pins the asset-notice wording: the assets leave the coin, to the payee, the change or the miners', () => {
    // Where an asset lands depends on where it sits in the coin, which the scan
    // does not report: a mint can carry it to the recipient with the new cat.
    const model = describeFundingNotice(assetNotice({ inscriptionIds: [INSCRIPTION_ID] }));
    if (model.kind !== 'assets') throw new Error(`expected assets, got ${model.kind}`);
    expect(model.intro).toBe(
      'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.'
    );
  });

  it('NAMES a rune by its ord spelling and defers its link to async resolution', () => {
    const model = describeFundingNotice(assetNotice({ runeNames: ['UNCOMMON•GOODS'] }));
    if (model.kind !== 'assets') throw new Error('expected assets');
    expect(model.rows[0]).toMatchObject({
      label: 'Rune',
      name: 'UNCOMMON•GOODS',
      // No synchronous link: the etching tx is resolved by the component. A
      // reserved rune resolves to null there, so the row stays plain text.
      linkTxid: null,
      runeName: 'UNCOMMON•GOODS',
    });
  });

  it('NAMES a cat and links it to its tx', () => {
    const model = describeFundingNotice(assetNotice({ catIds: [CAT_ID] }));
    if (model.kind !== 'assets') throw new Error('expected assets');
    expect(model.rows[0]).toMatchObject({
      label: 'Cat',
      name: truncateMiddle(CAT_ID),
      linkTxid: 'cd'.repeat(32),
    });
  });

  it('NAMES a cat by its number when the scan looked it up, still linked to its tx', () => {
    const model = describeFundingNotice(
      assetNotice({ catIds: [CAT_ID], cats: [{ id: CAT_ID, number: 1234 }] })
    );
    if (model.kind !== 'assets') throw new Error('expected assets');
    expect(model.rows[0]).toMatchObject({
      label: 'Cat',
      name: 'Cat\u00A0#1234',
      linkTxid: 'cd'.repeat(32),
    });
  });

  it('falls back to the inscription id when the cat number lookup failed', () => {
    const model = describeFundingNotice(
      assetNotice({ catIds: [CAT_ID], cats: [{ id: CAT_ID, number: null }] })
    );
    if (model.kind !== 'assets') throw new Error('expected assets');
    expect(model.rows[0].name).toBe(truncateMiddle(CAT_ID));
  });

  it('NAMES a rare sat by rarity + block, with no tx link but its sat for the sat page', () => {
    const model = describeFundingNotice(
      assetNotice({ rareSat: { sat: '123456', block: 840000, rarity: 'uncommon' } })
    );
    if (model.kind !== 'assets') throw new Error('expected assets');
    expect(model.rows[0].label).toBe('Rare sat');
    expect(model.rows[0].name).toBe('Uncommon sat from block\u00A0840000');
    expect(model.rows[0].linkTxid).toBeNull();
    expect(model.rows[0].linkSat).toBe('123456');
  });

  it('lists every asset class present on one coin, in inscription/rune/cat/rare-sat order', () => {
    const model = describeFundingNotice({
      status: 'asset-notice',
      assets: {
        inscriptionIds: [INSCRIPTION_ID],
        runeNames: ['UNCOMMON•GOODS'],
        catIds: [CAT_ID],
        cats: [{ id: CAT_ID, number: null }],
        catSat: null,
        rareSat: { sat: '1', block: 5, rarity: 'epic' },
      },
      fundingUtxo: null,
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    });
    if (model.kind !== 'assets') throw new Error('expected assets');
    expect(model.rows.map(r => r.label)).toEqual(['Inscription', 'Rune', 'Cat', 'Rare sat']);
  });
});

describe('fundingPreviewCoin', () => {
  const coin = { txid: 'a'.repeat(64), vout: 0, value: 50_000 };

  it('pins the asset-notice coin, the one the human was shown with its assets', () => {
    expect(
      fundingPreviewCoin({
        status: 'asset-notice',
        assets: null,
        fundingUtxo: coin,
        cause: null,
        picker: NO_PICKER,
        costs: NO_COSTS,
      })
    ).toBe(coin);
  });

  it('pins a ready coin, the one the preview showed; a later asset finding on it is refused, not spent', () => {
    // The pin carries what the preview saw on the coin (clean). A click-time
    // scan that finds more drops the pin as `contents-changed` and the service
    // denies before signing: cat21-rpc.service.spec.ts, "a BARE pin (outpoint
    // only) of an asset coin is refused contents-changed, never signed".
    const state: FundingPreviewState = {
      status: 'ready',
      assets: null,
      fundingUtxo: coin,
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    };
    expect(fundingPreviewCoin(state)).toBe(coin);
  });

  it('pins a ready coin the human picked, so execution spends that coin and not its own choice', () => {
    const state: FundingPreviewState = {
      status: 'ready',
      assets: null,
      fundingUtxo: coin,
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    };
    expect(fundingPreviewCoin(state)).toBe(coin);
  });

  it('returns null when the preview has no pick (blocked) or is not a preview state', () => {
    // Blocked / insufficient previews resolved no coin.
    expect(
      fundingPreviewCoin({
        status: 'expert-required',
        assets: null,
        fundingUtxo: null,
        cause: null,
        picker: NO_PICKER,
        costs: NO_COSTS,
      })
    ).toBeNull();
    // The non-MintStatus states carry no coin, so a caller pins nothing.
    expect(fundingPreviewCoin({ status: 'not-applicable' })).toBeNull();
    expect(fundingPreviewCoin({ status: 'loading' })).toBeNull();
    expect(fundingPreviewCoin({ status: 'error' })).toBeNull();
  });
});

describe('fail closed on a status the model does not know', () => {
  it('holds the CTA with the scan-failure reason for a status a later SDK might add', () => {
    // JSON.parse yields an untyped value, so a future status reaches the model
    // the way an SDK bump would: past the types, at runtime.
    const future: FundingPreviewState = JSON.parse(
      '{"status":"some-future-status","assets":null,"fundingUtxo":null,"cause":null}'
    );
    const model = describeFundingNotice(future);
    expect(model.kind).toBe('unavailable');
    expect(isApproveBlocked(model)).toBe(true);
  });
});

describe('named-notice render decisions', () => {
  const assets: UtxoAssetDetail = { ...empty, runeNames: ['UNCOMMON•GOODS'] };

  it('the held notice carries its own testid and heading, so the CTA gate is observable', () => {
    const blocked = describeFundingNotice({
      status: 'expert-required',
      assets,
      fundingUtxo: null,
      cause: 'named-assets',
      picker: NO_PICKER,
      costs: NO_COSTS,
    });
    if (blocked.kind !== 'assets-blocked')
      throw new Error(`expected assets-blocked, got ${blocked.kind}`);
    expect(namedNoticeChrome(blocked)).toEqual({
      testId: 'cat21-funding-notice-blocked',
      heading: 'This payment uses a coin that carries assets',
      action: 'Choose a coin',
    });
    const notice = describeFundingNotice(assetNotice(assets));
    if (notice.kind !== 'assets') throw new Error(`expected assets, got ${notice.kind}`);
    expect(namedNoticeChrome(notice)).toEqual({
      testId: 'cat21-funding-notice',
      heading: 'This payment uses a coin that carries assets',
      action: 'Choose another coin',
    });
  });

  it('resolves rune etching links for the held notice as for the proceed-able one', () => {
    const blocked = describeFundingNotice({
      status: 'expert-required',
      assets,
      fundingUtxo: null,
      cause: 'named-assets',
      picker: NO_PICKER,
      costs: NO_COSTS,
    });
    expect(noticeRuneNames(blocked)).toEqual(['UNCOMMON•GOODS']);
    expect(noticeRuneNames(describeFundingNotice(assetNotice(assets)))).toEqual(['UNCOMMON•GOODS']);
    expect(noticeRuneNames({ kind: 'checking' })).toEqual([]);
  });
});

describe('truncateMiddle', () => {
  it('keeps short values whole', () => {
    expect(truncateMiddle('short')).toBe('short');
  });

  it('collapses a long id to head…tail', () => {
    expect(truncateMiddle('0123456789abcdef0123456789abcdef')).toBe('01234567…89abcdef');
  });
});

describe('txidOfInscriptionId', () => {
  it('strips the iN suffix', () => {
    expect(txidOfInscriptionId(`${'ff'.repeat(32)}i12`)).toBe('ff'.repeat(32));
  });
});

describe('describeFundingPicker', () => {
  const CLEAN = { txid: '1'.repeat(64), vout: 0, value: 40_000, bucket: 'clean' as const };
  const FAILED = { txid: '2'.repeat(64), vout: 1, value: 90_000, bucket: 'failed' as const };
  const NAMED_COIN = {
    txid: '3'.repeat(64),
    vout: 2,
    value: 70_000,
    bucket: 'assets' as const,
    assets: { ...empty, runeNames: ['UNCOMMON•GOODS'] },
  };
  const TOO_SMALL = { txid: '4'.repeat(64), vout: 0, value: 600, bucket: 'clean' as const };
  const UNNAMED: FundingCandidate = {
    txid: '6'.repeat(64),
    vout: 0,
    value: 80_000,
    bucket: 'assets',
  };
  const MAINNET = { feeRate: 5, mainnet: true, runeEtchingTxids: {} };

  function ready(picker: Partial<FundingPickerSource>): FundingPreviewState {
    return {
      status: 'ready',
      assets: null,
      fundingUtxo: CLEAN,
      cause: null,
      picker: { ...NO_PICKER, recommendationStatus: 'auto', ...picker },
      costs: NO_COSTS,
    };
  }

  function fee(coin: { txid: string; vout: number }, finalFeeSats: number | null) {
    return { txid: coin.txid, vout: coin.vout, finalFeeSats, vsize: null, absorbedSubDustSats: 0 };
  }

  it('renders each coin from the SDK card: amount, fee and outpoint, content, badge, the pick', () => {
    const model = describeFundingPicker(
      ready({
        candidates: [CLEAN, NAMED_COIN],
        recommended: CLEAN,
        candidateFees: [fee(CLEAN, 1_234), fee(NAMED_COIN, 1_300)],
      }),
      { ...MAINNET, runeEtchingTxids: { 'UNCOMMON•GOODS': '7'.repeat(64) } }
    );
    expect(model?.rows).toEqual([
      {
        card: {
          outpoint: `${CLEAN.txid}:0`,
          amountLabel: '40 000 sat',
          badge: 'Recommended',
          metaLine: `Fee 1 234 sat${sdkCardSeparator}11111111…11111111:0`,
          outpointTitle: `${CLEAN.txid}:0`,
          contentLines: [{ text: 'Plain bitcoin', title: null, href: null }],
          disabledReason: null,
          statusNotes: [],
          picked: true,
        },
        pickable: true,
        held: null,
        namedAssets: false,
      },
      {
        card: {
          outpoint: `${NAMED_COIN.txid}:2`,
          amountLabel: '70 000 sat',
          badge: null,
          metaLine: `Fee 1 300 sat${sdkCardSeparator}33333333…33333333:2`,
          outpointTitle: `${NAMED_COIN.txid}:2`,
          contentLines: [
            {
              text: 'Rune UNCOMMON•GOODS',
              title: 'Rune UNCOMMON•GOODS',
              href: `https://ordpool.space/tx/${'7'.repeat(64)}?artifact=UNCOMMON%E2%80%A2GOODS`,
            },
          ],
          disabledReason: null,
          statusNotes: [],
          picked: false,
        },
        pickable: true,
        held: null,
        namedAssets: true,
      },
    ]);
  });

  it('names the change too small to send back, from the SDK fee row', () => {
    const model = describeFundingPicker(
      ready({
        candidates: [CLEAN],
        recommended: CLEAN,
        candidateFees: [{ ...fee(CLEAN, 1_454), absorbedSubDustSats: 210 }],
      }),
      MAINNET
    );
    expect(model?.rows[0].card.metaLine).toBe(
      `Fee 1 454 sat, including 210 sat of change too small to send back${sdkCardSeparator}11111111…11111111:0`
    );
  });

  it('a coin that cannot pay is held with the SDK reason, naming the rate or the builder reason', () => {
    const model = describeFundingPicker(
      ready({
        candidates: [CLEAN, TOO_SMALL],
        recommended: CLEAN,
        candidateFees: [fee(CLEAN, 1_000), { ...fee(TOO_SMALL, null), absorbedSubDustSats: null }],
      }),
      MAINNET
    );
    expect(model?.rows[1]).toMatchObject({
      card: {
        metaLine: '44444444…44444444:0',
        disabledReason: 'Can’t be picked: too small at 5 sat/vB.',
      },
      pickable: false,
      held: 'cannot-fund',
    });
    const refused = describeFundingPicker(
      ready({
        candidates: [TOO_SMALL],
        candidateFees: [
          {
            ...fee(TOO_SMALL, null),
            absorbedSubDustSats: null,
            unavailableReason: 'output below the dust floor',
          },
        ],
      }),
      MAINNET
    );
    expect(refused?.rows[0].card.disabledReason).toBe(
      'Can’t be picked: output below the dust floor'
    );
  });

  it('holds a coin whose scan failed or named nothing, with the SDK content line as the reason', () => {
    const model = describeFundingPicker(
      ready({
        candidates: [CLEAN, FAILED, UNNAMED],
        recommended: CLEAN,
        candidateFees: [fee(CLEAN, 1_000), fee(FAILED, 1_000), fee(UNNAMED, 1_000)],
      }),
      MAINNET
    );
    expect(
      model?.rows.map(r => [r.card.contentLines.map(l => l.text), r.pickable, r.held])
    ).toEqual([
      [['Plain bitcoin'], true, null],
      [['What it carries could not be checked.'], false, 'unknown-content'],
      [['It carries assets that could not be named.'], false, 'unknown-content'],
    ]);
    // The SDK card itself offers both; the hold is the wallet's, not a reason line.
    expect(model?.rows[1].card.disabledReason).toBeNull();
  });

  it('marks the blocked best fit as a hint, and opens on its own only when Approve waits for a pick', () => {
    const source = { candidates: [NAMED_COIN], recommended: NAMED_COIN };
    const blocked: FundingPreviewState = {
      status: 'expert-required',
      assets: NAMED_COIN.assets,
      fundingUtxo: null,
      cause: 'named-assets',
      picker: { ...NO_PICKER, ...source, recommendationStatus: 'expert-required' },
      costs: NO_COSTS,
    };
    const model = describeFundingPicker(blocked, MAINNET);
    expect(model?.mustChoose).toBe(true);
    expect(model?.rows[0].card).toMatchObject({ badge: 'Best fit, not picked', picked: false });
    expect(
      describeFundingPicker({ ...blocked, cause: 'unknown-content' }, MAINNET)?.mustChoose
    ).toBe(false);
    expect(describeFundingPicker(ready(source), MAINNET)?.mustChoose).toBe(false);
  });

  it('links nothing off mainnet: the SDK links point at the mainnet explorers', () => {
    const model = describeFundingPicker(
      ready({ candidates: [NAMED_COIN], recommended: NAMED_COIN }),
      { feeRate: 5, mainnet: false, runeEtchingTxids: { 'UNCOMMON•GOODS': '7'.repeat(64) } }
    );
    expect(model?.rows[0].card.contentLines).toEqual([
      { text: 'Rune UNCOMMON•GOODS', title: 'Rune UNCOMMON•GOODS', href: null },
    ]);
  });

  it.each([
    ['gone', 'The coin you picked is no longer in the wallet, so it was replaced.'],
    [
      'below-requirement',
      'The coin you picked no longer covers this action at this fee rate, so it was replaced.',
    ],
    [
      'contents-changed',
      'The coin you picked now carries something it did not when you picked it, so it was replaced.',
    ],
  ] as const)('says why a pick was replaced (%s)', (reason, text) => {
    const model = describeFundingPicker(
      ready({
        candidates: [CLEAN],
        recommended: CLEAN,
        droppedSelection: { txid: FAILED.txid, vout: 1, reason },
      }),
      MAINNET
    );
    expect(model?.dropped).toBe(text);
  });

  it('has nothing to show before the preview settles, or with no covering coin', () => {
    expect(describeFundingPicker({ status: 'loading' }, MAINNET)).toBeNull();
    expect(describeFundingPicker({ status: 'not-applicable' }, MAINNET)).toBeNull();
    expect(describeFundingPicker({ status: 'error' }, MAINNET)).toBeNull();
    expect(describeFundingPicker(ready({ candidates: [] }), MAINNET)).toBeNull();
  });

  it('resolves rune links for the runes on every listed coin', () => {
    expect(fundingPickerRuneNames(ready({ candidates: [CLEAN, NAMED_COIN, FAILED] }))).toEqual([
      'UNCOMMON•GOODS',
    ]);
    expect(fundingPickerRuneNames({ status: 'loading' })).toEqual([]);
  });
});

describe('noticeBesideError', () => {
  const insufficient = describeFundingNotice({
    status: 'insufficient',
    assets: null,
    fundingUtxo: null,
    cause: null,
    picker: NO_PICKER,
    costs: NO_COSTS,
  });
  const assets = describeFundingNotice(assetNotice({ inscriptionIds: [INSCRIPTION_ID] }));

  it('shows every notice while no click has failed', () => {
    expect(noticeBesideError(insufficient, false)).toBe(insufficient);
    expect(noticeBesideError(assets, false)).toBe(assets);
  });

  it('drops the "can\'t fund" notice beside a click\'s error', () => {
    expect(insufficient.kind).toBe('insufficient');
    expect(noticeBesideError(insufficient, true)).toEqual({ kind: 'none' });
  });

  it('keeps every notice that says why Approve is held, or what a click spends', () => {
    const unavailable = describeFundingNotice({ status: 'error' });
    const checking = describeFundingNotice({ status: 'loading' });
    const blocked = describeFundingNotice({
      status: 'expert-required',
      assets: { ...empty, inscriptionIds: [INSCRIPTION_ID] },
      fundingUtxo: null,
      cause: 'named-assets',
      picker: NO_PICKER,
      costs: NO_COSTS,
    });
    expect([unavailable.kind, checking.kind, blocked.kind, assets.kind]).toEqual([
      'unavailable',
      'checking',
      'assets-blocked',
      'assets',
    ]);
    for (const model of [unavailable, checking, blocked, assets]) {
      expect(noticeBesideError(model, true)).toBe(model);
    }
  });
});

describe('coinListOpener: the coin list stays reachable', () => {
  const row = describeFundingPicker(
    {
      status: 'ready',
      assets: null,
      fundingUtxo: { txid: 'aa'.repeat(32), vout: 0, value: 50_000 },
      cause: null,
      picker: {
        ...NO_PICKER,
        recommendationStatus: 'auto',
        candidates: [{ txid: 'aa'.repeat(32), vout: 0, value: 50_000, bucket: 'clean' }],
      },
      costs: NO_COSTS,
    },
    { feeRate: 5, mainnet: true, runeEtchingTxids: {} }
  );
  const none = describeFundingNotice({ status: 'not-applicable' });
  const assets = describeFundingNotice(assetNotice({ inscriptionIds: [INSCRIPTION_ID] }));

  it('opens from the cost line, else the asset notice, else its own control', () => {
    expect(row?.rows.length).toBe(1);
    expect(coinListOpener(row, true, none)).toBe('cost-line');
    expect(coinListOpener(row, false, assets)).toBe('notice');
    // No cost line and no asset notice: the dialog's own "Choose a coin".
    expect(coinListOpener(row, false, none)).toBe('own');
    const unavailable = describeFundingNotice({ status: 'error' });
    expect(coinListOpener(row, false, unavailable)).toBe('own');
  });

  it('is open on its own while Approve waits for a pick, and absent without coins', () => {
    if (row == null) throw new Error('expected a picker');
    expect(coinListOpener({ ...row, mustChoose: true }, false, none)).toBe('open');
    expect(coinListOpener(null, true, none)).toBe('none');
    expect(coinListOpener({ ...row, rows: [] }, true, none)).toBe('none');
  });
});
