import {
  type ExpertRequiredCause,
  type LandingRefusal,
  type UtxoAssetDetail,
  defaultCoinLink,
  parseCatId,
} from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { errorBesideNotice, refusalCode } from './cat21-error-copy';
import {
  type FundingCandidate,
  type FundingCosts,
  type FundingPickerSource,
  type FundingPreviewState,
  type FundingViewContext,
  type MintLanding,
  assetNoticeChrome,
  coinListOpener,
  describeFundingNotice,
  describeFundingPicker,
  fundingNoticeText,
  fundingPickerRuneNames,
  fundingPreviewCoin,
  fundingPreviewFee,
  isApproveBlocked,
  isPreviewOpen,
  truncateMiddle,
  txidOfInscriptionId,
  waitsForFunds,
  walletCoinLink,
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
 *   - `insufficient` → "add funds", CTA HELD.
 *   - `expert-required` → `blocked`, CTA HELD.
 */

const empty: UtxoAssetDetail = {
  inscriptionIds: [],
  runeNames: [],
  catIds: [],
  cats: [],
  catSat: null,
  rareSat: null,
  runeBalances: null,
  rareSats: [],
  incomplete: false,
  moreRareSats: false,
};

/**
 * The mainnet view context, as the route passes it: the SDK's family links,
 * no rune etching resolved yet, a wallet with a separate payment address.
 */
const MAINNET: FundingViewContext = {
  feeRate: 5,
  linkFor: (kind, ref) => defaultCoinLink(kind, ref),
  topology: 'separate-payment-address',
  fiat: null,
};

/** The mainnet context once a rune's etching txid has resolved, as the route's `linkFor` does. */
function withRuneEtching(runeName: string, etchingTxid: string): FundingViewContext {
  return {
    ...MAINNET,
    linkFor: (kind, ref) =>
      defaultCoinLink(kind, ref, name => (name === runeName ? etchingTxid : null)),
  };
}

const INSCRIPTION_ID = `${'ab'.repeat(32)}i0`;

/** The SDK's sentence for a preview that could not be prepared (`preview-failed`). */
const PREVIEW_FAILED =
  'This could not be prepared right now, so nothing is spent. Try again in a moment.';

/** A preview whose picker has nothing to list: the notice tests do not read it. */
const NO_PICKER: FundingPickerSource = {
  candidates: [],
  recommended: null,
  recommendationStatus: 'insufficient',
  candidateFees: [],
  droppedSelection: null,
  recommendedUsable: true,
};
const NO_COSTS: FundingCosts = {
  vsize: null,
  feeSats: null,
  changeSats: null,
  absorbedSubDustSats: null,
  catSats: null,
};
const CAT_ID = parseCatId('cd'.repeat(32));

/** The preview of a coin carrying `assets` that the action will spend (asset-notice). */
function assetNotice(assets: Partial<UtxoAssetDetail>): FundingPreviewState {
  const detail = { ...empty, ...assets };
  return {
    status: 'asset-notice',
    assets: detail,
    fundingUtxo: {
      txid: 'ef'.repeat(32),
      vout: 0,
      value: 20_000,
      bucket: 'assets',
      assets: detail,
    },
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

  it('HOLDS the CTA on expert-required with no cause and no coin: the SDK’s preview-failed sentence', () => {
    const model = describeFundingNotice({
      status: 'expert-required',
      assets: null,
      fundingUtxo: null,
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    });
    expect(model).toEqual({ kind: 'unavailable', reason: PREVIEW_FAILED });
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

  /** A blocked preview whose covering coin is listed, as the simulate reports it. */
  function blockedWithCoin(
    cause: 'unknown-content' | 'unnamed-assets',
    coin: FundingCandidate
  ): FundingPreviewState {
    return {
      status: 'expert-required',
      assets: null,
      fundingUtxo: null,
      cause,
      costs: NO_COSTS,
      picker: {
        ...NO_PICKER,
        candidates: [coin],
        recommended: coin,
        recommendationStatus: 'expert-required',
      },
    };
  }
  const FAILED_COIN: FundingCandidate = {
    txid: '2'.repeat(64),
    vout: 0,
    value: 90_000,
    bucket: 'failed',
  };
  const UNNAMED_COIN: FundingCandidate = {
    txid: '6'.repeat(64),
    vout: 0,
    value: 80_000,
    bucket: 'assets',
  };

  it('expert-required, cause unknown-content: no box, CTA HELD until a deliberate pick', () => {
    const model = describeFundingNotice(blockedWithCoin('unknown-content', FAILED_COIN));
    expect(model).toEqual({ kind: 'pick-required' });
    expect(isApproveBlocked(model)).toBe(true);
  });

  it('expert-required, cause unknown-content: the opened list says how to go on, in the SDK words', () => {
    const picker = describeFundingPicker(blockedWithCoin('unknown-content', FAILED_COIN), MAINNET);
    expect(picker?.mustChoose).toBe(true);
    expect(picker?.listLine).toBe(
      'What these coins carry could not be checked. Check again, or pick one below to pay with it anyway.'
    );
  });

  it('expert-required, cause unnamed-assets: no box, CTA HELD until a deliberate pick', () => {
    const model = describeFundingNotice(blockedWithCoin('unnamed-assets', UNNAMED_COIN));
    expect(model).toEqual({ kind: 'pick-required' });
    expect(isApproveBlocked(model)).toBe(true);
  });

  it('expert-required, cause unnamed-assets: the opened list says how to go on, in the SDK words', () => {
    const picker = describeFundingPicker(blockedWithCoin('unnamed-assets', UNNAMED_COIN), MAINNET);
    expect(picker?.listLine).toBe(
      'Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.'
    );
  });

  it.each(['unknown-content', 'unnamed-assets'] as const)(
    'out of the SDK’s contract: expert-required, %s, with no coin: the SDK’s preview-failed sentence, CTA HELD',
    cause => {
      const model = describeFundingNotice(expertRequired(cause));
      expect(model).toEqual({ kind: 'unavailable', reason: PREVIEW_FAILED });
      expect(isApproveBlocked(model)).toBe(true);
    }
  );

  it('whenever pick-required holds Approve, the opened list carries the line that says why', () => {
    for (const state of [
      blockedWithCoin('unknown-content', FAILED_COIN),
      blockedWithCoin('unnamed-assets', UNNAMED_COIN),
    ]) {
      expect(describeFundingNotice(state)).toEqual({ kind: 'pick-required' });
      const picker = describeFundingPicker(state, MAINNET);
      expect(picker?.mustChoose).toBe(true);
      expect(picker?.listLine).toEqual(expect.any(String));
    }
  });

  it('the list line goes once a coin is picked: "pick one below" no longer applies', () => {
    const picked: FundingPreviewState = {
      status: 'asset-notice',
      assets: null,
      fundingUtxo: UNNAMED_COIN,
      cause: null,
      costs: NO_COSTS,
      picker: {
        ...NO_PICKER,
        candidates: [UNNAMED_COIN],
        recommended: UNNAMED_COIN,
        recommendationStatus: 'expert-required',
      },
    };
    expect(describeFundingPicker(picked, MAINNET)?.listLine).toBeNull();
  });

  it('expert-required, cause named-assets (one-address account): CTA HELD', () => {
    const model = describeFundingNotice(
      expertRequired('named-assets', { ...empty, inscriptionIds: [INSCRIPTION_ID] })
    );
    expect(isApproveBlocked(model)).toBe(true);
  });

  it('expert-required, cause named-assets (one-address account): a held notice that NAMES each asset with the same lines as asset-notice', () => {
    const assets: UtxoAssetDetail = {
      inscriptionIds: [INSCRIPTION_ID],
      runeNames: ['UNCOMMON•GOODS'],
      catIds: [CAT_ID],
      cats: [{ catId: CAT_ID, number: null, sat: null }],
      catSat: null,
      rareSat: { sat: '1', block: 5, rarity: 'epic' },
      runeBalances: null,
      // The scan lists every rare sat, the rarest (`rareSat`) among them.
      rareSats: [{ sat: '1', offset: 0, block: 5, kind: 'epic' }],
      incomplete: false,
      moreRareSats: false,
    };
    const blocked = describeFundingNotice(expertRequired('named-assets', assets));
    const notice = describeFundingNotice(assetNotice(assets));
    if (blocked.kind !== 'assets-blocked' || notice.kind !== 'assets') {
      throw new Error(`expected assets-blocked + assets, got ${blocked.kind} + ${notice.kind}`);
    }
    const oneAddress = { ...MAINNET, topology: 'one-address-for-everything' as const };
    const blockedText = fundingNoticeText(blocked, oneAddress);
    expect(blockedText?.assetLines).toEqual(fundingNoticeText(notice, MAINNET)?.assetLines);
    expect(blockedText?.heading).toBe('Choose a coin for this payment');
    // The layout line says why nothing is spent on its own.
    expect(blockedText?.layoutLine).toBe('Your wallet keeps bitcoin and assets at one address.');
  });

  it('expert-required, cause many-assets: held on either kind of account, each kind as one count with every asset behind it', () => {
    const inscriptionIds = Array.from(
      { length: 300 },
      (_, position) => `${(position + 1).toString(16).padStart(64, '0')}i0`
    );
    const blocked = describeFundingNotice(
      expertRequired('many-assets', { ...empty, inscriptionIds })
    );
    if (blocked.kind !== 'assets-blocked')
      throw new Error(`expected a notice, got ${blocked.kind}`);
    expect(isApproveBlocked(blocked)).toBe(true);
    for (const topology of ['separate-payment-address', 'one-address-for-everything'] as const) {
      const text = fundingNoticeText(blocked, { ...MAINNET, topology });
      expect(text?.assetLines.map(line => line.text)).toEqual(['300\u00A0inscriptions']);
      expect(text?.assetLines[0].items?.map(line => line.parts?.id)).toEqual(inscriptionIds);
    }
  });

  it('expert-required, cause null: CTA HELD', () => {
    expect(isApproveBlocked(describeFundingNotice(expertRequired(null)))).toBe(true);
  });

  it('expert-required, cause null: the SDK’s preview-failed sentence', () => {
    const model = describeFundingNotice(expertRequired(null));
    expect(model).toEqual({ kind: 'unavailable', reason: PREVIEW_FAILED });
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

  it('shows "add funds" on insufficient and HOLDS the CTA', () => {
    // Nothing covers the action: the button is off and the notice says why. A
    // limit that would refuse the action too is said beside it by the route.
    const model = describeFundingNotice({
      status: 'insufficient',
      assets: null,
      fundingUtxo: null,
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    });
    expect(model.kind).toBe('insufficient');
    if (model.kind === 'insufficient')
      expect(model.reason).toBe(
        'Not enough spendable Bitcoin to cover this action’s postage and network fee. Add funds to the payment address. This window finds them by itself, so you can leave it open.'
      );
    expect(isApproveBlocked(model)).toBe(true);
  });

  it('NAMES an inscription, links it to its tx, and leaves the CTA live', () => {
    const model = describeFundingNotice(assetNotice({ inscriptionIds: [INSCRIPTION_ID] }));
    if (model.kind !== 'assets') throw new Error(`expected assets, got ${model.kind}`);
    expect(fundingNoticeText(model, MAINNET)?.assetLines).toEqual([
      {
        text: 'Inscription abababab…abababi0',
        title: INSCRIPTION_ID,
        href: `https://ordpool.space/tx/${'ab'.repeat(32)}?artifact=${INSCRIPTION_ID}`,
        parts: {
          kind: 'inscription',
          label: 'Inscription',
          id: INSCRIPTION_ID,
          short: 'abababab…abababi0',
        },
      },
    ]);
    // Named, not blocked: the human may proceed after seeing it.
    expect(isApproveBlocked(model)).toBe(false);
  });

  it('gives the inscription line in parts, the shortened id apart from its label', () => {
    // The box sets the id in the identifier face; the parts spell the line.
    const model = describeFundingNotice(
      assetNotice({ inscriptionIds: [INSCRIPTION_ID], runeNames: ['UNCOMMON•GOODS'] })
    );
    if (model.kind !== 'assets') throw new Error(`expected assets, got ${model.kind}`);
    const lines = fundingNoticeText(model, MAINNET)?.assetLines ?? [];
    expect(lines.map(line => line.parts)).toEqual([
      { kind: 'inscription', label: 'Inscription', id: INSCRIPTION_ID, short: 'abababab…abababi0' },
      { kind: 'rune', label: 'Rune UNCOMMON•GOODS (amount unknown)', id: null, short: null },
    ]);
  });

  it('has no parts for a coin whose assets are not named', () => {
    // An asset coin the scan could not name has no asset line, so nothing to
    // set apart and no part guessed.
    const model = describeFundingNotice(assetNotice({}));
    expect(model.kind).toBe('assets');
    if (model.kind !== 'assets') throw new Error(`expected assets, got ${model.kind}`);
    expect(fundingNoticeText(model, MAINNET)?.assetLines).toEqual([]);
  });

  it('pins the asset-notice wording: the assets leave the coin, to the payee, the change or the miners', () => {
    // Where an asset lands depends on where it sits in the coin, which the scan
    // does not report: a mint can carry it to the recipient with the new cat.
    const model = describeFundingNotice(assetNotice({ inscriptionIds: [INSCRIPTION_ID] }));
    if (model.kind !== 'assets') throw new Error(`expected assets, got ${model.kind}`);
    const text = fundingNoticeText(model, MAINNET);
    expect(text?.heading).toBe('This payment uses a coin that carries assets');
    expect(text?.sentence).toBe(
      'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.'
    );
    expect(text?.layoutLine).toBe('Your wallet pays from a separate payment address.');
  });

  it('NAMES a rune with its amount, from the balance the scan read', () => {
    const model = describeFundingNotice(
      assetNotice({
        runeNames: ['UNCOMMON•GOODS'],
        runeBalances: { 'UNCOMMON•GOODS': { amount: '100050', divisibility: 2, symbol: '⧉' } },
      })
    );
    if (model.kind !== 'assets') throw new Error('expected assets');
    const context = withRuneEtching('UNCOMMON•GOODS', 'ee'.repeat(32));
    expect(fundingNoticeText(model, context)?.assetLines).toEqual([
      {
        text: 'Rune UNCOMMON•GOODS 1000.5\u00A0⧉',
        title: 'Rune UNCOMMON•GOODS 1000.5\u00A0⧉',
        href: `https://ordpool.space/tx/${'ee'.repeat(32)}?artifact=UNCOMMON%E2%80%A2GOODS`,
        parts: { kind: 'rune', label: 'Rune UNCOMMON•GOODS 1000.5\u00A0⧉', id: null, short: null },
      },
    ]);
  });

  it('NAMES a rune without a readable balance as amount unknown, unlinked until its etching resolves', () => {
    const model = describeFundingNotice(assetNotice({ runeNames: ['UNCOMMON•GOODS'] }));
    if (model.kind !== 'assets') throw new Error('expected assets');
    expect(fundingNoticeText(model, MAINNET)?.assetLines).toEqual([
      {
        text: 'Rune UNCOMMON•GOODS (amount unknown)',
        title: 'Rune UNCOMMON•GOODS (amount unknown)',
        href: null,
        parts: {
          kind: 'rune',
          label: 'Rune UNCOMMON•GOODS (amount unknown)',
          id: null,
          short: null,
        },
      },
    ]);
  });

  it('NAMES a cat by its number when the scan looked it up, linked to its cat page', () => {
    const model = describeFundingNotice(
      assetNotice({ catIds: [CAT_ID], cats: [{ catId: CAT_ID, number: 1234, sat: null }] })
    );
    if (model.kind !== 'assets') throw new Error('expected assets');
    expect(fundingNoticeText(model, MAINNET)?.assetLines).toEqual([
      {
        text: 'Cat\u00A0#1234',
        title: null,
        href: 'https://cat21.space/cat/1234',
        parts: { kind: 'cat', label: 'Cat\u00A0#1234', id: null, short: null },
      },
    ]);
  });

  it('names a cat whose number the lookup did not give without any id, plain text when its sat is unknown', () => {
    const model = describeFundingNotice(
      assetNotice({ catIds: [CAT_ID], cats: [{ catId: CAT_ID, number: null, sat: null }] })
    );
    if (model.kind !== 'assets') throw new Error('expected assets');
    // No number and no sat to point at: the line names no id and links nowhere.
    expect(fundingNoticeText(model, MAINNET)?.assetLines[0]).toEqual({
      text: 'A cat, number unknown',
      title: null,
      href: null,
      parts: { kind: 'cat', label: 'A cat, number unknown', id: null, short: null },
    });
  });

  it('links a cat whose number the lookup did not give to the sat it sits on', () => {
    const model = describeFundingNotice(
      assetNotice({
        catIds: [CAT_ID],
        cats: [{ catId: CAT_ID, number: null, sat: 1234 }],
        catSat: 1234,
      })
    );
    if (model.kind !== 'assets') throw new Error('expected assets');
    expect(fundingNoticeText(model, MAINNET)?.assetLines[0]).toEqual({
      text: 'A cat, number unknown',
      title: 'A cat, number unknown, on sat\u00A01234',
      href: 'https://cat21.space/sat/1234',
      parts: { kind: 'cat', label: 'A cat, number unknown', id: null, short: null },
    });
  });

  it('NAMES a rare sat in the family wording, linked to its sat page', () => {
    const model = describeFundingNotice(
      assetNotice({ rareSat: { sat: '123456', block: 840000, rarity: 'uncommon' } })
    );
    if (model.kind !== 'assets') throw new Error('expected assets');
    const line = fundingNoticeText(model, MAINNET)?.assetLines[0];
    expect(line?.text).toBe('Uncommon sat from block\u00A0840000');
    expect(line?.href).toBe('https://cat21.space/sat/123456');
  });

  it('lists every asset class present on one coin, in inscription/rune/cat/rare-sat order', () => {
    const model = describeFundingNotice(
      assetNotice({
        inscriptionIds: [INSCRIPTION_ID],
        runeNames: ['UNCOMMON•GOODS'],
        catIds: [CAT_ID],
        cats: [{ catId: CAT_ID, number: null, sat: null }],
        rareSat: { sat: '1', block: 5, rarity: 'epic' },
      })
    );
    if (model.kind !== 'assets') throw new Error('expected assets');
    expect(fundingNoticeText(model, MAINNET)?.assetLines.map(line => line.text)).toEqual([
      'Inscription abababab…abababi0',
      'Rune UNCOMMON•GOODS (amount unknown)',
      'A cat, number unknown',
      'Epic sat from block\u00A05',
    ]);
  });

  it('a deliberately picked coin whose scan failed: the box says its contents are unknown, CTA live', () => {
    const state: FundingPreviewState = {
      status: 'asset-notice',
      assets: null,
      fundingUtxo: { txid: 'ef'.repeat(32), vout: 0, value: 20_000, bucket: 'failed' },
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    };
    const model = describeFundingNotice(state);
    if (model.kind !== 'assets') throw new Error(`expected assets, got ${model.kind}`);
    const text = fundingNoticeText(model, MAINNET);
    expect(text?.heading).toBe('This payment uses a coin whose contents could not be checked');
    expect(text?.assetLines).toEqual([]);
    expect(text?.sentence).toBe(
      'Whatever it carries leaves the coin and goes to whoever this transaction pays, back to you as change, or to the miners.'
    );
    expect(isApproveBlocked(model)).toBe(false);
  });

  it('a deliberately picked coin whose assets were not named: the box says so', () => {
    const state: FundingPreviewState = {
      status: 'asset-notice',
      assets: empty,
      fundingUtxo: {
        txid: 'ef'.repeat(32),
        vout: 0,
        value: 20_000,
        bucket: 'assets',
        assets: empty,
      },
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    };
    const model = describeFundingNotice(state);
    if (model.kind !== 'assets') throw new Error(`expected assets, got ${model.kind}`);
    expect(fundingNoticeText(model, MAINNET)?.heading).toBe(
      'This payment uses a coin with assets that could not be named'
    );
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

describe('fundingPreviewFee', () => {
  const costs = { ...NO_COSTS, feeSats: 306 };
  const preview = { assets: null, fundingUtxo: null, cause: null, picker: NO_PICKER, costs };

  it.each(['ready', 'asset-notice'] as const)('is the fee shown with a coin (%s)', status => {
    expect(fundingPreviewFee({ ...preview, status })).toBe(306);
  });

  it('is null where the window shows no cost', () => {
    expect(fundingPreviewFee({ ...preview, status: 'expert-required' })).toBeNull();
    expect(fundingPreviewFee({ status: 'not-applicable' })).toBeNull();
    expect(fundingPreviewFee({ status: 'error' })).toBeNull();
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

describe('asset-notice render decisions', () => {
  const assets: UtxoAssetDetail = { ...empty, runeNames: ['UNCOMMON•GOODS'] };

  it('the held notice carries its own testid and action, so the CTA gate is observable', () => {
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
    expect(assetNoticeChrome(blocked)).toEqual({
      testId: 'cat21-funding-notice-blocked',
      action: 'Choose a coin',
    });
    const notice = describeFundingNotice(assetNotice(assets));
    if (notice.kind !== 'assets') throw new Error(`expected assets, got ${notice.kind}`);
    expect(assetNoticeChrome(notice)).toEqual({
      testId: 'cat21-funding-notice',
      action: 'Choose another coin',
    });
  });
});

describe('isPreviewOpen', () => {
  const covering: FundingPreviewState = {
    status: 'ready',
    assets: null,
    fundingUtxo: null,
    cause: null,
    picker: NO_PICKER,
    costs: NO_COSTS,
  };
  const landing: MintLanding = { info: [], requests: [], message: null, refusal: 'Refused.' };
  const failedCoin: FundingCandidate = {
    txid: 'ef'.repeat(32),
    vout: 0,
    value: 20_000,
    bucket: 'failed',
  };

  it.each<[string, FundingPreviewState, boolean]>([
    ['the funds are missing', { ...covering, status: 'insufficient' }, true],
    ['a read failed', { status: 'error' }, true],
    ['scans run', { ...covering, status: 'scanning' }, true],
    [
      'no coin could be checked',
      { ...covering, status: 'expert-required', cause: 'unknown-content' },
      true,
    ],
    [
      'the coins are not named',
      { ...covering, status: 'expert-required', cause: 'unnamed-assets' },
      true,
    ],
    [
      'the coins are named, one could not be checked',
      {
        ...covering,
        status: 'expert-required',
        cause: 'named-assets',
        picker: { ...NO_PICKER, candidates: [failedCoin] },
      },
      true,
    ],
    [
      'the landing could not be read',
      { ...covering, mintLanding: { ...landing, isRefusalOpen: true } },
      true,
    ],
    ['the landing is refused', { ...covering, mintLanding: landing }, false],
    ['the coin is refused for what is on it', { status: 'error', certain: true }, false],
    [
      'every coin is named',
      { ...covering, status: 'expert-required', cause: 'named-assets' },
      false,
    ],
    ['the funds are clean', covering, false],
    ['assets are named beside a live button', { ...covering, status: 'asset-notice' }, false],
    ['the first run is on its way', { status: 'loading' }, false],
    ['there is no preview', { status: 'not-applicable' }, false],
  ])('%s', (_, state, isOpen) => {
    expect(isPreviewOpen(state)).toBe(isOpen);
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
  const CLEAN: FundingCandidate = { txid: '1'.repeat(64), vout: 0, value: 40_000, bucket: 'clean' };
  const FAILED: FundingCandidate = {
    txid: '2'.repeat(64),
    vout: 1,
    value: 90_000,
    bucket: 'failed',
  };
  const NAMED_COIN: FundingCandidate = {
    txid: '3'.repeat(64),
    vout: 2,
    value: 70_000,
    bucket: 'assets',
    assets: {
      ...empty,
      runeNames: ['UNCOMMON•GOODS'],
      runeBalances: { 'UNCOMMON•GOODS': { amount: '100050', divisibility: 2, symbol: '⧉' } },
    },
  };
  const TOO_SMALL: FundingCandidate = {
    txid: '4'.repeat(64),
    vout: 0,
    value: 600,
    bucket: 'clean',
  };
  const UNNAMED: FundingCandidate = {
    txid: '6'.repeat(64),
    vout: 0,
    value: 80_000,
    bucket: 'assets',
  };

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

  it('renders each coin from the SDK card: amount, fee, outpoint, content with rune amount, badge, the pick', () => {
    const model = describeFundingPicker(
      ready({
        candidates: [CLEAN, NAMED_COIN],
        recommended: CLEAN,
        candidateFees: [fee(CLEAN, 1_234), fee(NAMED_COIN, 1_300)],
      }),
      withRuneEtching('UNCOMMON•GOODS', '7'.repeat(64))
    );
    expect(model?.rows).toEqual([
      {
        card: {
          outpoint: `${CLEAN.txid}:0`,
          amountLabel: '40\u00A0000\u00A0sats',
          badge: 'Recommended',
          feeLine: 'Fee\u00A01\u00A0234\u00A0sats',
          outpointLine: '11111111…11111111:0',
          outpointTitle: `${CLEAN.txid}:0`,
          contentLines: [{ text: 'Plain bitcoin', title: null, href: null }],
          disabledReason: null,
          statusNotes: [],
          picked: true,
          scanAction: null,
        },
        pickable: true,
        namedAssets: false,
        landingRefusal: null,
      },
      {
        card: {
          outpoint: `${NAMED_COIN.txid}:2`,
          amountLabel: '70\u00A0000\u00A0sats',
          badge: null,
          feeLine: 'Fee\u00A01\u00A0300\u00A0sats',
          outpointLine: '33333333…33333333:2',
          outpointTitle: `${NAMED_COIN.txid}:2`,
          contentLines: [
            {
              text: 'Rune UNCOMMON•GOODS 1000.5\u00A0⧉',
              title: 'Rune UNCOMMON•GOODS 1000.5\u00A0⧉',
              href: `https://ordpool.space/tx/${'7'.repeat(64)}?artifact=UNCOMMON%E2%80%A2GOODS`,
              // The rune line has no identifier: label only, no id.
              parts: {
                kind: 'rune',
                label: 'Rune UNCOMMON•GOODS 1000.5\u00A0⧉',
                id: null,
                short: null,
              },
            },
          ],
          disabledReason: null,
          statusNotes: [],
          picked: false,
          scanAction: null,
        },
        pickable: true,
        namedAssets: true,
        landingRefusal: null,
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
    expect(model?.rows[0].card.feeLine).toBe(
      'Fee\u00A01\u00A0454\u00A0sats, including\u00A0210\u00A0sats of change too small to send back'
    );
  });

  it('a coin that cannot pay is not pickable, with the SDK’s sentence, never the text of an error', () => {
    const model = describeFundingPicker(
      ready({
        candidates: [CLEAN, TOO_SMALL],
        recommended: CLEAN,
        candidateFees: [fee(CLEAN, 1_000), { ...fee(TOO_SMALL, null), absorbedSubDustSats: null }],
      }),
      MAINNET
    );
    expect(model?.rows[1]).toMatchObject({
      card: { feeLine: null, disabledReason: 'Can’t be picked: too small at\u00A05\u00A0sat/vB.' },
      pickable: false,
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
      'Can’t be picked: the transaction cannot be built with this coin.'
    );
  });

  it('a coin whose scan failed or named nothing is pickable deliberately, and its card says what is unknown', () => {
    const model = describeFundingPicker(
      ready({
        candidates: [CLEAN, FAILED, UNNAMED],
        recommended: CLEAN,
        candidateFees: [fee(CLEAN, 1_000), fee(FAILED, 1_000), fee(UNNAMED, 1_000)],
      }),
      MAINNET
    );
    expect(model?.rows.map(r => [r.card.contentLines.map(l => l.text), r.pickable])).toEqual([
      [['Plain bitcoin'], true],
      [['What it carries could not be checked.'], true],
      [['It carries assets that could not be named.'], true],
    ]);
    // A failed scan offers a fresh one.
    expect(model?.rows[1].card.scanAction).toEqual({ label: 'Check again' });
  });

  it('opens on its own whenever the SDK stops, and the best-fit hint goes once a coin is picked', () => {
    const source = { candidates: [NAMED_COIN], recommended: NAMED_COIN };
    const blocked: FundingPreviewState = {
      status: 'expert-required',
      assets: NAMED_COIN.assets ?? null,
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
    ).toBe(true);
    expect(describeFundingPicker(ready(source), MAINNET)?.mustChoose).toBe(false);
    // Picked on a one-address wallet: the recommendation still says expert-required.
    const picked = describeFundingPicker(
      { ...blocked, status: 'asset-notice', cause: null, fundingUtxo: NAMED_COIN },
      MAINNET
    );
    expect(picked?.rows[0].card).toMatchObject({ badge: null, picked: true });
  });

  it('links an asset line through the context linkFor, so testnet and signet get their own links', () => {
    const model = describeFundingPicker(
      ready({ candidates: [NAMED_COIN], recommended: NAMED_COIN }),
      {
        ...MAINNET,
        linkFor: (kind, ref) => (kind === 'rune' ? `https://explorer.test/rune/${ref}` : null),
      }
    );
    expect(model?.rows[0].card.contentLines[0].href).toBe(
      'https://explorer.test/rune/UNCOMMON•GOODS'
    );
  });

  it.each([
    ['gone', 'The coin you picked is no longer in the wallet, so it was replaced.'],
    [
      'below-requirement',
      'The coin you picked no longer covers this action at this fee rate, so it was replaced.',
    ],
    [
      'contents-changed',
      'What the coin you picked carries has changed since you picked it, so your pick was set aside. Pick it again to pay with it as it is now.',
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

  it('resolves rune etching links for the held notice as for the proceed-able one', () => {
    // The notice's coin is always a listed candidate: the blocked state names the
    // recommended coin, an asset-notice the picked one. So its runes are resolved too.
    const held: FundingPreviewState = {
      status: 'expert-required',
      assets: NAMED_COIN.assets ?? null,
      fundingUtxo: null,
      cause: 'named-assets',
      picker: {
        ...NO_PICKER,
        candidates: [NAMED_COIN],
        recommended: NAMED_COIN,
        recommendationStatus: 'expert-required',
      },
      costs: NO_COSTS,
    };
    expect(fundingPickerRuneNames(held)).toEqual(['UNCOMMON•GOODS']);
    expect(
      fundingPickerRuneNames({
        ...held,
        status: 'asset-notice',
        cause: null,
        fundingUtxo: NAMED_COIN,
      })
    ).toEqual(['UNCOMMON•GOODS']);
  });
});

describe('walletCoinLink', () => {
  const ETCHING = 'ee'.repeat(32);
  function txLink(txid: string) {
    return `https://explorer.test/tx/${txid}`;
  }
  function runeEtchingTxid(name: string) {
    return name === 'UNCOMMON•GOODS' ? ETCHING : null;
  }

  it('on mainnet links to the family pages, a rune through its resolved etching', () => {
    const link = walletCoinLink({ mainnet: true, runeEtchingTxid, txLink });
    expect(link('cat', '1234')).toBe('https://cat21.space/cat/1234');
    expect(link('sat', '99')).toBe('https://cat21.space/sat/99');
    expect(link('inscription', INSCRIPTION_ID)).toBe(
      `https://ordpool.space/tx/${'ab'.repeat(32)}?artifact=${INSCRIPTION_ID}`
    );
    expect(link('rune', 'UNCOMMON•GOODS')).toBe(
      `https://ordpool.space/tx/${ETCHING}?artifact=UNCOMMON%E2%80%A2GOODS`
    );
  });

  it('off mainnet never links to the mainnet family pages: the explorer for a tx, nothing else', () => {
    const link = walletCoinLink({ mainnet: false, runeEtchingTxid, txLink });
    expect(link('inscription', INSCRIPTION_ID)).toBe(`https://explorer.test/tx/${'ab'.repeat(32)}`);
    expect(link('rune', 'UNCOMMON•GOODS')).toBe(`https://explorer.test/tx/${ETCHING}`);
    expect(link('rune', 'OTHER•RUNE')).toBeNull();
    expect(link('cat', '1234')).toBeNull();
    expect(link('sat', '99')).toBeNull();
  });
});

describe('errorBesideNotice', () => {
  const insufficient = describeFundingNotice({
    status: 'insufficient',
    assets: null,
    fundingUtxo: null,
    cause: null,
    picker: NO_PICKER,
    costs: NO_COSTS,
  });
  const assets = describeFundingNotice(assetNotice({ inscriptionIds: [INSCRIPTION_ID] }));

  const fundsMissing = {
    message: 'Add funds to your wallet, then try again.',
    code: refusalCode({
      reason: 'intent-invariant-violated',
      detail: 'funding-pick-failed: Insufficient funds for mint at the current fee rate',
    }),
  };
  const overLimit = {
    message: 'over the limit',
    code: refusalCode({
      reason: 'policy-denied',
      detail: 'spend-above-daily-cap: 900 + 546 > 1000',
    }),
  };
  const notSent = {
    message: 'not sent',
    code: refusalCode({ reason: 'broadcast-failed', detail: 'insufficient fee' }),
  };

  it('shows nothing while no click has failed', () => {
    expect(errorBesideNotice(null, null, insufficient, null)).toBeNull();
    expect(errorBesideNotice(null, null, assets, null)).toBeNull();
  });

  it('drops the error that says funds are missing beside the "can\'t fund" notice', () => {
    expect(insufficient.kind).toBe('insufficient');
    expect(
      errorBesideNotice(fundsMissing.message, fundsMissing.code, insufficient, null)
    ).toBeNull();
  });

  it('drops the error for a coin that has gone beside the "can\'t fund" notice, and keeps it once a coin pays', () => {
    const coinChanged = {
      message: 'The funding coin changed since you reviewed it.',
      code: refusalCode({
        reason: 'funding-selection-changed',
        detail: 'The selected funding UTXO aaaa…aaaa:0 is no longer available.',
      }),
    };
    expect(errorBesideNotice(coinChanged.message, coinChanged.code, insufficient, null)).toBeNull();
    expect(errorBesideNotice(coinChanged.message, coinChanged.code, assets, null)).toBe(
      coinChanged.message
    );
  });

  it('drops an error in the very words of the box, and keeps any other', () => {
    const reason = 'This coin could not be read, so it cannot be moved safely. Try again.';
    const refused = { kind: 'unavailable', reason } as const;
    const code = refusalCode({ reason: 'intent-invariant-violated', detail: 'any text' });
    expect(errorBesideNotice(reason, code, refused, null)).toBeNull();
    expect(errorBesideNotice(notSent.message, notSent.code, refused, null)).toBe(notSent.message);
  });

  it('drops the error for the limit the box names, whatever the amounts in it', () => {
    const boxLimit = refusalCode({
      reason: 'policy-denied',
      detail: 'spend-above-daily-cap: 0 + 1200 > 1000',
    });
    expect(errorBesideNotice(overLimit.message, overLimit.code, insufficient, boxLimit)).toBeNull();
    expect(errorBesideNotice(overLimit.message, overLimit.code, insufficient, null)).toBe(
      overLimit.message
    );
    const otherLimit = refusalCode({
      reason: 'policy-denied',
      detail: 'spend-above-action-cap: 1200 > 1000',
    });
    expect(errorBesideNotice(overLimit.message, overLimit.code, insufficient, otherLimit)).toBe(
      overLimit.message
    );
  });

  it('keeps an error that says something else beside the "can\'t fund" notice', () => {
    expect(errorBesideNotice(notSent.message, notSent.code, insufficient, null)).toBe(
      notSent.message
    );
    const blockedPick = {
      message: 'carries assets',
      code: refusalCode({
        reason: 'intent-invariant-violated',
        detail: 'funding-pick-failed: Select a funding UTXO',
        funding: { cause: 'named-assets' },
      }),
    };
    expect(errorBesideNotice(blockedPick.message, blockedPick.code, insufficient, null)).toBe(
      blockedPick.message
    );
  });

  it('keeps every error beside a notice that says something else', () => {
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
      expect(errorBesideNotice(fundsMissing.message, fundsMissing.code, model, null)).toBe(
        fundsMissing.message
      );
    }
  });
});

describe('waitsForFunds', () => {
  const missing = { kind: 'insufficient', reason: 'no funds' } as const;
  const checking = { kind: 'checking' } as const;
  const failed = { kind: 'unavailable', reason: 'failed' } as const;

  it('waits from the first notice that nothing pays until coins are found', () => {
    expect(waitsForFunds(false, missing)).toBe(true);
    expect(waitsForFunds(true, missing)).toBe(true);
    expect(waitsForFunds(true, checking)).toBe(true);
    expect(waitsForFunds(true, failed)).toBe(true);
    expect(waitsForFunds(true, { kind: 'none' })).toBe(false);
    expect(waitsForFunds(true, { kind: 'pick-required' })).toBe(false);
  });

  it('does not wait where funds were never missing', () => {
    expect(waitsForFunds(false, checking)).toBe(false);
    expect(waitsForFunds(false, failed)).toBe(false);
    expect(waitsForFunds(false, { kind: 'none' })).toBe(false);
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
    MAINNET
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

describe('the failed-preview sentence', () => {
  function scanFailureReason(): string {
    const model = describeFundingNotice({ status: 'error' });
    if (model.kind !== 'unavailable') throw new Error(`expected unavailable, got ${model.kind}`);
    return model.reason;
  }

  it('reads exactly the SDK’s preview-failed sentence', () => {
    expect(scanFailureReason()).toBe(PREVIEW_FAILED);
  });

  // A failed preview has more than one cause, so the sentence names none.
  it('names no cause: no parenthesis, no index, nothing unreachable, no "because"', () => {
    const reason = scanFailureReason();
    expect(reason).not.toContain('(the ord index is unreachable)');
    expect(reason).not.toMatch(/[()]|\bindex\b|unreachable|because|\bord\b/iu);
  });
});

describe('the landing check in the coin list and the notice', () => {
  /** Refusals as the SDK's landing check annotates a coin it read (`landingRefusal`). */
  const CONFIRM: LandingRefusal = {
    code: 'funding-sat-unconfirmed',
    userMessage:
      'The coin paying for this mint carries Inscription abababab…abababi0 on the sat the new cat goes onto. Confirm it below to use this coin.',
    userMessageCounts: [],
    kind: 'confirm',
  };
  const HARD: LandingRefusal = {
    code: 'funding-sat-unconfirmed',
    userMessage:
      'The coin paying for this mint carries Cat #9 on the sat the new cat goes onto, so it is not used.',
    userMessageCounts: [],
    kind: 'hard',
  };
  function coin(n: number, extra: Partial<FundingCandidate> = {}): FundingCandidate {
    return {
      txid: String(n).repeat(64),
      vout: 0,
      value: 50_000,
      bucket: 'assets',
      assets: { ...empty, inscriptionIds: [INSCRIPTION_ID] },
      ...extra,
    };
  }
  const CONFIRM_COIN = coin(1, { landingRefusal: CONFIRM });
  const HARD_COIN = coin(2, { landingRefusal: HARD });
  const READ_NOTHING = coin(3, { landingRefusal: null });
  const NOT_READ = coin(4);

  function listed(picker: Partial<FundingPickerSource>): FundingPreviewState {
    return {
      status: 'asset-notice',
      assets: null,
      fundingUtxo: null,
      cause: null,
      picker: { ...NO_PICKER, recommendationStatus: 'asset-notice', ...picker },
      costs: NO_COSTS,
    };
  }

  function rowOf(state: FundingPreviewState, candidate: FundingCandidate) {
    const row = describeFundingPicker(state, MAINNET)?.rows.find(
      r => r.card.outpoint === `${candidate.txid}:${candidate.vout}`
    );
    if (!row) throw new Error(`no row for ${candidate.txid}`);
    return row;
  }

  it('a coin the landing check refused carries the SDK’s sentence in its row (confirm and hard)', () => {
    const state = listed({ candidates: [CONFIRM_COIN, HARD_COIN], recommended: CONFIRM_COIN });
    expect(rowOf(state, CONFIRM_COIN).landingRefusal).toEqual(CONFIRM);
    expect(rowOf(state, HARD_COIN).landingRefusal).toEqual(HARD);
  });

  it('with more rare sats than the scan lists, a coin refused outright keeps the sentence', () => {
    const assets = { ...empty, moreRareSats: true };
    const hard = coin(5, { landingRefusal: HARD, assets });
    const confirm = coin(6, { landingRefusal: CONFIRM, assets });
    const state = listed({ candidates: [hard, confirm], recommended: hard });
    expect(rowOf(state, hard).landingRefusal).toEqual(HARD);
    expect(rowOf(state, confirm).landingRefusal).toBeNull();
  });

  it('a coin the landing check read and found nothing on, or did not read, has no mark', () => {
    const state = listed({ candidates: [READ_NOTHING, NOT_READ], recommended: READ_NOTHING });
    expect(rowOf(state, READ_NOTHING).landingRefusal).toBeNull();
    expect(rowOf(state, NOT_READ).landingRefusal).toBeNull();
  });

  it('a recommended coin the landing check refuses outright shows no badge, usable or not', () => {
    for (const recommendedUsable of [true, false]) {
      const state = listed({
        candidates: [HARD_COIN],
        recommended: HARD_COIN,
        recommendedUsable,
      });
      expect(rowOf(state, HARD_COIN).card.badge).toBeNull();
    }
  });

  it('recommendedUsable false: the recommended coin shows no badge', () => {
    const usable = listed({ candidates: [CONFIRM_COIN], recommended: CONFIRM_COIN });
    expect(rowOf(usable, CONFIRM_COIN).card.badge).toBe('Best fit');
    const refused = listed({
      candidates: [CONFIRM_COIN],
      recommended: CONFIRM_COIN,
      recommendedUsable: false,
    });
    expect(rowOf(refused, CONFIRM_COIN).card.badge).toBeNull();
  });

  const OTHER_INSCRIPTION = `${'ef'.repeat(32)}i0`;
  /** The coin the mint spends, its landing sat keeping `covered` as information. */
  function spending(inscriptionIds: string[], covered: string[]): FundingPreviewState {
    const assets = { ...empty, inscriptionIds };
    return {
      status: 'asset-notice',
      assets,
      fundingUtxo: {
        txid: '5'.repeat(64),
        vout: 0,
        value: 50_000,
        bucket: 'assets',
        assets,
        landingCovered: { inscriptionIds: covered, catIds: [], rareSats: [], runeNames: [] },
      },
      cause: null,
      picker: NO_PICKER,
      costs: NO_COSTS,
    };
  }

  it('the asset notice leaves out what the landing info covers (fundingNoticeView on the resolved coin)', () => {
    const model = describeFundingNotice(
      spending([INSCRIPTION_ID, OTHER_INSCRIPTION], [INSCRIPTION_ID])
    );
    if (model.kind !== 'assets') throw new Error(`expected an asset notice, got ${model.kind}`);
    const lines = fundingNoticeText(model, MAINNET)?.assetLines.map(line => line.text) ?? [];
    expect(lines).toEqual([`Inscription ${truncateMiddle(OTHER_INSCRIPTION)}`]);
  });

  it('a coin whose every named asset the landing info covers shows no notice, and the coin list stays reachable', () => {
    const state = spending([INSCRIPTION_ID], [INSCRIPTION_ID]);
    if (!('picker' in state)) throw new Error('expected a finished preview');
    const withCoins: FundingPreviewState = {
      ...state,
      picker: { ...NO_PICKER, candidates: [coin(6)], recommended: coin(6) },
    };
    const model = describeFundingNotice(withCoins);
    expect(model).toEqual({ kind: 'none' });
    expect(isApproveBlocked(model)).toBe(false);
    expect(coinListOpener(describeFundingPicker(withCoins, MAINNET), false, model)).toBe('own');
  });
});

describe('a preview the SDK words', () => {
  it('a failed preview shows the SDK’s preview-failed sentence, Approve held', () => {
    const model = describeFundingNotice({ status: 'error' });
    expect(model).toEqual({ kind: 'unavailable', reason: PREVIEW_FAILED });
    expect(isApproveBlocked(model)).toBe(true);
  });

  // Out of the SDK's contract: it answers these causes with a recommendation
  // status of expert-required and a list line. A listed coin with no line for
  // it holds Approve with the SDK's preview-failed sentence.
  it.each([
    ['unknown-content', { txid: '7'.repeat(64), vout: 0, value: 30_000, bucket: 'failed' }],
    ['unnamed-assets', { txid: '8'.repeat(64), vout: 0, value: 30_000, bucket: 'assets' }],
  ] satisfies [ExpertRequiredCause, FundingCandidate][])(
    'out of the SDK’s contract: expert-required, %s, a coin listed with no line for it: the SDK’s preview-failed sentence, Approve held',
    (cause, coin) => {
      const model = describeFundingNotice({
        status: 'expert-required',
        assets: null,
        fundingUtxo: null,
        cause,
        picker: {
          ...NO_PICKER,
          candidates: [coin],
          recommended: coin,
          recommendationStatus: 'asset-notice',
        },
        costs: NO_COSTS,
      });
      expect(model).toEqual({ kind: 'unavailable', reason: PREVIEW_FAILED });
      expect(isApproveBlocked(model)).toBe(true);
    }
  );

  // SDK gap: the SDK has no sentence for a payment address that cannot cover
  // the action, so the insufficient notice keeps the wallet's own.
  it.todo('the insufficient-funds sentence is the SDK’s');
});
