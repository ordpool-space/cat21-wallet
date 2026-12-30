// @vitest-environment jsdom
import { type ReactNode, useMemo } from 'react';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { renderFundingDialog } from '@tests/unit/cat21-funding-dialog';
import { isBefore } from '@tests/unit/document-order';
import {
  mainnetIndexes,
  ordOutputFetch,
  regtestPalindromesOnIndexes,
} from '@tests/unit/ord-output-fetch';
import {
  CAT21_POSTAGE_SATS,
  type CoreFundingUtxo,
  LEDGER_LABELS,
  type UtxoClassification,
  defaultCoinLink,
  feeSatsAtRate,
  formatSatAmount,
  getDummyKeypair,
  inspectCatUtxoViaOrd,
  keepNumbersOnOneLine,
  normalizeInscriptionId,
  parseCatId,
} from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireServerFor } from '@leather.io/models';

import { readAgainInterval } from '@app/common/hooks/use-read-again-while-held';
import { useSignalWhileShown } from '@app/common/hooks/use-signal-while-shown';
import {
  costLedger,
  describeCostLine,
} from '@app/features/cat21-confirmation/cat21-cost-line.model';
import {
  type FundingViewContext,
  describeFundingNotice,
  describeFundingPicker,
  fundingNoticeText,
  fundingPreviewCoin,
  fundingPreviewFee,
  isApproveBlocked,
  outpointOf,
} from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import {
  mintLandingHoldsApprove,
  mintLandingOf,
} from '@app/features/cat21-confirmation/cat21-mint-landing';
import { classifyOutpointAt } from '@app/features/plain-send-coins/classify-coin';
import { createCoinCheckLine } from '@app/features/plain-send-coins/coin-check-line';
import {
  ordAnswers,
  palindromeSat,
} from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import type { Cat21AccountContext, Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';
import type {
  Cat21AcceptBidIntent,
  Cat21CreateAskIntent,
  Cat21Intent,
  Cat21MintIntent,
  Cat21PlaceBidIntent,
  Cat21TransferIntent,
} from '@background/cat21/types';

import { fundingSetKey } from './funding-set-key';
import {
  fundingPreviewApplies,
  simulateFundingPreview,
  wouldPayWith,
} from './simulate-funding-preview';
import { useCat21FundingPreview } from './use-cat21-funding-preview';
import { useHeldForShortfall } from './use-held-for-shortfall';

// The second a button waits is of no matter here.
vi.mock(
  '@app/features/shown-fee/use-deliberate-press',
  () => import('@tests/unit/approve-without-hold')
);

/**
 * The manual pre-approve funding preview (mint, transfer, buy): the pure
 * `simulateFundingPreview` decision and the `useCat21FundingPreview` hook that
 * runs it, both driven through the REAL SDK `simulate*` with stubbed ports (the
 * SUT's IO boundary).
 *
 * The pure cases pin that each action runs ITS OWN simulate with ITS OWN
 * coverage target: a transfer or buy that fell through to the mint simulate
 * would preview the wrong coverage and name the wrong coin, and the confirm
 * route would pin it. The hook cases pin what React adds: the query must not
 * run while the funding UTXOs or the cat are still loading, because the query
 * key ignores that data, so an early run caches a wrong answer (`insufficient`
 * from an empty set, `error` from a cat not yet loaded) for the
 * dialog's life.
 *
 * Addresses are real mainnet shapes in the wallet's separate-address layout: a
 * native-segwit payment address and a taproot ordinals address, where the cat
 * lives.
 */

const openInNewTab = vi.hoisted(() => vi.fn());
vi.mock('@app/common/utils/open-in-new-tab', () => ({ openInNewTab }));

const { dummyPublicKey } = getDummyKeypair(btc.NETWORK);
const accountKey = hex.decode('030000000000000000000000000000000000000000000000000000000000000003');

function addressOf(payment: { address?: string }): string {
  if (!payment.address) throw new Error('btc-signer returned no address');
  return payment.address;
}

const PAYMENT_ADDR = addressOf(btc.p2wpkh(accountKey, btc.NETWORK));
const p2trOrdinals = btc.p2tr(dummyPublicKey.slice(1), undefined, btc.NETWORK);
const ORDINALS_ADDR = addressOf(p2trOrdinals);
const OTHER_ADDR = addressOf(btc.p2wpkh(dummyPublicKey, btc.NETWORK));
const CAT_ID = parseCatId('01'.repeat(32));
const INSCRIPTION_ID = `${'ab'.repeat(32)}i0`;

/** A coin carrying a NAMED inscription, in the production port's object form. */
const NAMED = {
  verdict: 'has-assets',
  assets: {
    inscriptionIds: [INSCRIPTION_ID],
    runeNames: [],
    catIds: [],
    cats: [],
    catSat: null,
    rareSat: null,
    runeBalances: null,
    rareSats: [],
    incomplete: false,
    moreRareSats: false,
  },
} satisfies UtxoClassification;

function ctx(): Cat21AccountContext {
  return {
    paymentAddress: PAYMENT_ADDR,
    paymentPublicKey: hex.encode(accountKey),
    ordinalsAddress: ORDINALS_ADDR,
    ordinalsPublicKey: hex.encode(dummyPublicKey),
    network: 'mainnet',
  };
}

/** The cat at the account's ordinals address (546 sats, fixed at mint). */
const CAT_UTXO = {
  txid: 'fe'.repeat(32),
  vout: 0,
  value: 546,
  scriptPubKey: p2trOrdinals.script,
};

/** A funding coin; `id` must be a hex digit (it is repeated into the txid). */
function coin(id: string, value: number): CoreFundingUtxo {
  return { txid: id.repeat(64).slice(0, 64), vout: 0, value };
}

/**
 * The preview reads only the account context, the funding UTXOs, the scan and
 * the cat resolver. Every signing / broadcast dep is a bare spy the preview
 * must never reach (it simulates, it does not sign).
 */
function previewDeps(
  coins: CoreFundingUtxo[],
  classify: (outpoint: string) => Promise<UtxoClassification> = () => Promise.resolve('clean'),
  resolveCatUtxo: Cat21RpcDeps['resolveCatUtxo'] = () => CAT_UTXO,
  account: Cat21AccountContext = ctx()
) {
  return {
    getAccountContext: () => account,
    agentMode: { enabled: false },
    evaluateAgentPolicy: () => ({ allowed: true as const }),
    // A snapshot at call time, like a real UTXO read: coins added after a query
    // ran are not visible to that query.
    spendableUtxos: () => Promise.resolve([...coins]),
    classifyOutpoint: classify,
    // The cat UTXO carries only its cat, on the cat's sat: the preview's
    // simulate reads it like the execute does. Any other coin (a funding coin
    // a mint lands on) carries nothing the index places.
    catUtxoContent: {
      inspectCatUtxo: (outpoint: string) =>
        Promise.resolve({
          indexed: true,
          spent: false,
          assets: outpoint.startsWith(`${CAT_UTXO.txid}:`)
            ? [
                {
                  kind: 'cat' as const,
                  catId: CAT_ID,
                  number: 7,
                  satpoint: `${outpoint}:0`,
                  sat: null,
                },
              ]
            : [],
          runeNames: [],
          runeBalances: null,
          rareSats: [],
          moreRareSats: false,
        }),
    },
    resolveCatUtxo: vi.fn(resolveCatUtxo),
    signWithConfirmation: vi.fn(),
    confirmAskPublication: vi.fn(),
    validateBidPsbt: vi.fn(),
    signSilently: vi.fn(),
    signBidInputs: vi.fn(),
    broadcast: vi.fn(),
    postBid: vi.fn(),
    keptBid: () => null,
    publishAsk: vi.fn(),
  } satisfies Cat21RpcDeps;
}

const MINT: Cat21MintIntent = { recipient: OTHER_ADDR, feeRate: 5 };
/** The view context the route passes for these intents on mainnet, before any rune link resolves. */
const PICKER_CONTEXT: FundingViewContext = {
  feeRate: 5,
  linkFor: (kind, ref) => defaultCoinLink(kind, ref),
  topology: 'separate-payment-address',
  fiat: null,
};
const TRANSFER: Cat21TransferIntent = { catId: CAT_ID, recipient: OTHER_ADDR, feeRate: 5 };
const BUY: Cat21PlaceBidIntent = {
  catId: CAT_ID,
  expectedCatIds: [CAT_ID],
  expectedInscriptionIds: [],
  catNumber: 42,
  bidSats: 21_000,
  sellerPaymentAddress: OTHER_ADDR,
  feeRate: 5,
};

/**
 * The hook previews through the real SDK simulation in an effect, so a wait
 * for its answer waits for that work. Under the full suite on a busy host it
 * takes longer than `waitFor`'s default 1 000 ms. One wait fits vitest's
 * default 5 000 ms `testTimeout`; a case with two waits declares
 * `TWO_SIMULATIONS_MS`, so a wait that runs out fails with its assertion
 * rather than the test's timeout.
 */
const UNTIL_SIMULATED = { timeout: 4_000 };
const TWO_SIMULATIONS_MS = 2 * UNTIL_SIMULATED.timeout + 1_000;

describe('fundingPreviewApplies', () => {
  it('applies to manual mint, transfer and buy', () => {
    expect(fundingPreviewApplies(MINT)).toBe(true);
    expect(fundingPreviewApplies(TRANSFER)).toBe(true);
    expect(fundingPreviewApplies(BUY)).toBe(true);
    expect(fundingPreviewApplies({ ...BUY, mode: 'manual' })).toBe(true);
  });

  it('does not apply to autonomous intents, asks, accepts, or no intent', () => {
    expect(fundingPreviewApplies({ ...TRANSFER, mode: 'autonomous' })).toBe(false);
    expect(fundingPreviewApplies({ ...BUY, mode: 'autonomous' })).toBe(false);
    const ask: Cat21CreateAskIntent = {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      priceSats: 10_000,
      paymentAddress: PAYMENT_ADDR,
    };
    expect(fundingPreviewApplies(ask)).toBe(false);
    const accept: Cat21AcceptBidIntent = {
      bidPsbt: 'cHNidP8=',
      expectedCatId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      expectedPriceSats: 10_000,
      expectedSellerUtxo: { txid: CAT_UTXO.txid, vout: 0 },
    };
    expect(fundingPreviewApplies(accept)).toBe(false);
    expect(fundingPreviewApplies(undefined)).toBe(false);
  });
});

describe('simulateFundingPreview', () => {
  it('transfer: a named-asset-only fee coin previews asset-notice, names the asset, returns the coin to pin', async () => {
    const asset = coin('d', 100_000);
    const d = previewDeps([asset], () => Promise.resolve(NAMED));
    const state = await simulateFundingPreview(TRANSFER, d, null);
    expect(state).toMatchObject({ status: 'asset-notice', fundingUtxo: { txid: asset.txid } });
    if (!('assets' in state)) throw new Error('expected a resolved preview');
    expect(state.assets?.inscriptionIds).toEqual([INSCRIPTION_ID]);
    // It resolved THIS cat (the transfer's own input 0), not a mint's nothing.
    expect(d.resolveCatUtxo).toHaveBeenCalledWith(CAT_ID);
  });

  it('SEAM: the coin the route pins carries what the notice showed (bucket + named assets), for mint, transfer and buy', async () => {
    // The SDK honours a pin only while the coin carries nothing beyond the
    // bucket and assets it was pinned with; a bare outpoint of an asset coin is
    // refused `contents-changed`. So the preview must hand the ANNOTATED coin
    // through `fundingPreviewCoin` to the route. If the annotation were lost
    // (e.g. the preview copied only txid/vout/value), every manual
    // notice-and-proceed would fail closed while each unit stayed green.
    for (const intent of [MINT, TRANSFER, BUY]) {
      const asset = coin('d', 100_000);
      const state = await simulateFundingPreview(
        intent,
        previewDeps([asset], () => Promise.resolve(NAMED)),
        null
      );
      expect(fundingPreviewCoin(state)).toMatchObject({
        txid: asset.txid,
        bucket: 'assets',
        assets: { inscriptionIds: [INSCRIPTION_ID] },
      });
    }
  });

  it('transfer and buy: an unresolvable cat holds Approve, since there is no fee to show', async () => {
    // A transfer or buy that fell through to the mint simulate would preview
    // `ready` here instead.
    for (const intent of [TRANSFER, BUY]) {
      const d = previewDeps([coin('c', 100_000)], undefined, () => {
        throw new Error('cat-data-not-loaded');
      });
      const state = await simulateFundingPreview(intent, d, null);
      expect(state).toEqual({ status: 'error' });
      expect(isApproveBlocked(describeFundingNotice(state))).toBe(true);
      expect(d.resolveCatUtxo).toHaveBeenCalledWith(CAT_ID);
    }
  });

  it.each([
    ['a mint', MINT, { ...ctx(), paymentPublicKey: '' }],
    ['a transfer', TRANSFER, { ...ctx(), ordinalsAddress: '' }],
    ['a bid', BUY, { ...ctx(), ordinalsAddress: '' }],
  ])('%s of an account that lacks its key or address holds Approve too', async (_, intent, own) => {
    const deps = previewDeps([coin('c', 100_000)], undefined, undefined, own);
    const state = await simulateFundingPreview(intent, deps, null);
    expect(state).toEqual({ status: 'error' });
    expect(isApproveBlocked(describeFundingNotice(state))).toBe(true);
  });

  it('a cat UTXO with an inscription on another sat: a transfer previews with the request to confirm, a buy previews error', async () => {
    const fee = coin('9', 50_000);
    for (const intent of [TRANSFER, BUY]) {
      const d = {
        ...previewDeps([fee]),
        // An ord inscription on another sat of the cat's coin.
        catUtxoContent: {
          inspectCatUtxo: (outpoint: string) =>
            Promise.resolve({
              indexed: true,
              spent: false,
              assets: [
                {
                  kind: 'cat' as const,
                  catId: CAT_ID,
                  number: 7,
                  satpoint: `${outpoint}:0`,
                  sat: null,
                },
                {
                  kind: 'inscription' as const,
                  inscriptionId: normalizeInscriptionId(`${'d3'.repeat(32)}i0`),
                  number: 9,
                  satpoint: `${outpoint}:200`,
                  sat: null,
                },
              ],
              runeNames: [],
              runeBalances: null,
              rareSats: [],
              moreRareSats: false,
            }),
        },
      };
      const state = await simulateFundingPreview(intent, d, null);
      if (intent === BUY) {
        // The buyer's bid stays strict: no confirmation lifts it, and no later read.
        expect(state).toEqual({ status: 'error', certain: true });
        continue;
      }
      // The transfer is priced under the SDK's request, which names the
      // inscription and where it goes; Approve waits for the person's tick.
      expect(state).toMatchObject({
        status: 'ready',
        assetConsentRequest: {
          action: 'transfer',
          role: 'cat-utxo',
          statements: [
            keepNumbersOnOneLine(
              `I know that Inscription d3d3d3d3…d3d3d3i0 goes to the recipient (${TRANSFER.recipient}).`
            ),
          ],
          statementDetails: [{ counts: [{ items: [{ id: `${'d3'.repeat(32)}i0` }] }] }],
        },
      });
    }
  });

  it('buy: covers price + cat + fee, so a coin that funds a mint but not the bid previews insufficient', async () => {
    // 10_000 sats covers a mint (546 + fee) but not a 21_000 bid + 546 cat + fee.
    // A buy that fell through to the mint simulate would preview `ready` here.
    const small = coin('5', 10_000);
    const state = await simulateFundingPreview(BUY, previewDeps([small]), null);
    expect(state.status).toBe('insufficient');
    const mintState = await simulateFundingPreview(MINT, previewDeps([small]), null);
    expect(mintState).toMatchObject({ status: 'ready', fundingUtxo: { txid: small.txid } });
  });

  it("buy: an agent's names that are not cat or inscription ids do not stop the preview; the gate answers them at Approve", async () => {
    // Path 3, manual: the agent's request is shown before the gate has run.
    const small = coin('5', 10_000);
    const state = await simulateFundingPreview(
      {
        ...BUY,
        expectedCatIds: ['not-a-cat-id', CAT_ID, CAT_ID],
        expectedInscriptionIds: ['not-an-inscription-id', CAT_ID],
      },
      previewDeps([small]),
      null
    );
    expect(state.status).toBe('insufficient');
  });

  it('buy: a named-asset-only buyer coin previews asset-notice from the BUYER coin, returned to pin', async () => {
    const asset = coin('d', 100_000);
    const d = previewDeps([asset], () => Promise.resolve(NAMED));
    const state = await simulateFundingPreview(BUY, d, null);
    expect(state).toMatchObject({ status: 'asset-notice', fundingUtxo: { txid: asset.txid } });
    if (!('assets' in state)) throw new Error('expected a resolved preview');
    expect(state.assets?.inscriptionIds).toEqual([INSCRIPTION_ID]);
    expect(d.resolveCatUtxo).toHaveBeenCalledWith(CAT_ID);
  });

  it('mint: a clean coin previews ready and returns it to pin, with no cat lookup', async () => {
    const clean = coin('c', 100_000);
    const d = previewDeps([clean]);
    const state = await simulateFundingPreview(MINT, d, null);
    expect(state).toMatchObject({
      status: 'ready',
      assets: null,
      fundingUtxo: { txid: clean.txid },
    });
    expect(d.resolveCatUtxo).toHaveBeenCalledTimes(0);
  });

  it('ONE-ADDRESS wallet: an asset-only coin previews expert-required with no coin to pin, for transfer and buy', async () => {
    // payment === ordinals: the HQ table's DISABLED row. The CTA is held
    // (`isApproveBlocked` on expert-required) and nothing is pinned, so the
    // service runs under the `'refuse'` policy too.
    const oneAddress: Cat21AccountContext = {
      ...ctx(),
      ordinalsAddress: PAYMENT_ADDR,
      ordinalsPublicKey: hex.encode(accountKey),
    };
    const oneAddressCat = { ...CAT_UTXO, scriptPubKey: btc.p2wpkh(accountKey, btc.NETWORK).script };
    for (const intent of [TRANSFER, BUY]) {
      const d = previewDeps(
        [coin('d', 100_000)],
        () => Promise.resolve(NAMED),
        () => oneAddressCat,
        oneAddress
      );
      const state = await simulateFundingPreview(intent, d, null);
      expect(state).toMatchObject({ status: 'expert-required', fundingUtxo: null });
    }
  });

  it('ONE-ADDRESS wallet: the blocked preview carries the cause and NAMES the recommended coin’s assets', async () => {
    // The justification half of the block above: the notice can only name the
    // assets if the preview hands them over with the SDK's cause.
    const oneAddress: Cat21AccountContext = {
      ...ctx(),
      ordinalsAddress: PAYMENT_ADDR,
      ordinalsPublicKey: hex.encode(accountKey),
    };
    const oneAddressCat = { ...CAT_UTXO, scriptPubKey: btc.p2wpkh(accountKey, btc.NETWORK).script };
    for (const intent of [MINT, TRANSFER, BUY]) {
      const d = previewDeps(
        [coin('d', 100_000)],
        () => Promise.resolve(NAMED),
        () => oneAddressCat,
        oneAddress
      );
      const state = await simulateFundingPreview(intent, d, null);
      expect(state).toMatchObject({ status: 'expert-required', cause: 'named-assets' });
      if (!('assets' in state)) throw new Error('expected a resolved preview');
      expect(state.assets?.inscriptionIds).toEqual([INSCRIPTION_ID]);
    }
  });

  it('a covering coin whose assets the scan did not name previews expert-required with cause unnamed-assets', async () => {
    const d = previewDeps([coin('d', 100_000)], () => Promise.resolve('has-assets'));
    const state = await simulateFundingPreview(TRANSFER, d, null);
    expect(state).toMatchObject({
      status: 'expert-required',
      cause: 'unnamed-assets',
      assets: null,
    });
  });

  it('PICKER: lists every candidate with the fee it would pay and marks the recommended coin', async () => {
    // SEAM: the SDK's simulate feeds the wallet's picker, which renders the SDK's
    // coin card. Every card string below is the SDK's, so the assertion pins that
    // the wallet hands the card the right fee row, recommendation and pick.
    // The SDK recommends the smallest covering clean coin (ord's best fit).
    const small = coin('a', 30_000);
    const large = coin('b', 100_000);
    const state = await simulateFundingPreview(MINT, previewDeps([large, small]), null);
    const picker = describeFundingPicker(state, PICKER_CONTEXT);
    if (!picker || !('picker' in state)) throw new Error('expected a picker');
    const fees = state.picker.candidateFees;
    function feeOf(c: CoreFundingUtxo) {
      const sats = fees.find(f => f.txid === c.txid)?.finalFeeSats;
      if (sats == null) throw new Error('expected the SDK to price every covering coin');
      return formatSatAmount(sats);
    }
    const cards = Object.fromEntries(picker.rows.map(r => [r.card.outpoint, r]));
    expect(cards[outpointOf(small)]).toEqual({
      card: {
        outpoint: outpointOf(small),
        amountLabel: '30\u00A0000\u00A0sats',
        badge: 'Recommended',
        feeLine: `Fee\u00A0${feeOf(small)}`,
        outpointLine: 'aaaaaaaa…aaaaaaaa:0',
        outpointTitle: outpointOf(small),
        contentLines: [{ text: 'Plain bitcoin', title: null, href: null }],
        disabledReason: null,
        statusNotes: [],
        picked: true,
        scanAction: null,
      },
      pickable: true,
      namedAssets: false,
      landingRefusal: null,
    });
    expect(cards[outpointOf(large)]).toMatchObject({
      card: {
        amountLabel: '100\u00A0000\u00A0sats',
        badge: null,
        feeLine: `Fee\u00A0${feeOf(large)}`,
        outpointLine: 'bbbbbbbb…bbbbbbbb:0',
        picked: false,
      },
      pickable: true,
    });
    expect(picker.mustChoose).toBe(false);
    expect(picker.dropped).toBeNull();
  });

  it('PICKER: a picked clean coin that is not the recommended one is the coin the route pins', async () => {
    const small = coin('a', 30_000);
    const large = coin('b', 100_000);
    const first = await simulateFundingPreview(MINT, previewDeps([large, small]), null);
    if (!('picker' in first)) throw new Error('expected a resolved preview');
    const picked = first.picker.candidates.find(c => c.txid === large.txid);
    if (!picked) throw new Error('expected the large coin among the candidates');
    const state = await simulateFundingPreview(MINT, previewDeps([large, small]), picked);
    expect(state).toMatchObject({ status: 'ready', fundingUtxo: { txid: large.txid } });
    expect(fundingPreviewCoin(state)).toMatchObject({ txid: large.txid, bucket: 'clean' });
    const picker = describeFundingPicker(state, PICKER_CONTEXT);
    expect(picker?.rows.find(r => r.card.picked)?.card.outpoint).toBe(outpointOf(large));
    // Without a pick the SDK's own choice is the coin shown, and it is pinned too.
    expect(fundingPreviewCoin(first)).toMatchObject({ txid: small.txid, bucket: 'clean' });
  });

  it('PICKER, ONE-ADDRESS wallet: blocked until a named-asset coin is picked, then a notice names it and Approve is live', async () => {
    const oneAddress: Cat21AccountContext = {
      ...ctx(),
      ordinalsAddress: PAYMENT_ADDR,
      ordinalsPublicKey: hex.encode(accountKey),
    };
    const asset = coin('d', 100_000);
    function deps() {
      return previewDeps(
        [asset],
        () => Promise.resolve(NAMED),
        () => CAT_UTXO,
        oneAddress
      );
    }
    const blocked = await simulateFundingPreview(MINT, deps(), null);
    expect(blocked).toMatchObject({ status: 'expert-required', cause: 'named-assets' });
    const blockedPicker = describeFundingPicker(blocked, PICKER_CONTEXT);
    expect(blockedPicker?.mustChoose).toBe(true);
    expect(isApproveBlocked(describeFundingNotice(blocked))).toBe(true);
    // The picker names the coin's assets on its card, and the blocked best fit
    // is a hint, not a pick.
    expect(blockedPicker?.rows[0].card.contentLines.map(l => l.text)).toEqual([
      'Inscription abababab…abababi0',
    ]);
    expect(blockedPicker?.rows[0].card.badge).toBe('Best fit, not picked');
    expect(blockedPicker?.rows[0].pickable).toBe(true);

    if (!('picker' in blocked)) throw new Error('expected a resolved preview');
    const state = await simulateFundingPreview(MINT, deps(), blocked.picker.candidates[0]);
    expect(state).toMatchObject({ status: 'asset-notice', fundingUtxo: { txid: asset.txid } });
    const notice = describeFundingNotice(state);
    expect(notice.kind).toBe('assets');
    expect(isApproveBlocked(notice)).toBe(false);
    expect(fundingPreviewCoin(state)).toMatchObject({
      txid: asset.txid,
      bucket: 'assets',
      assets: { inscriptionIds: [INSCRIPTION_ID] },
    });
  });

  it('PICKER: a picked coin that left the wallet is replaced, and the picker says so', async () => {
    const small = coin('a', 30_000);
    const large = coin('b', 100_000);
    const first = await simulateFundingPreview(MINT, previewDeps([large, small]), null);
    if (!('picker' in first)) throw new Error('expected a resolved preview');
    const picked = first.picker.candidates.find(c => c.txid === large.txid);
    if (!picked) throw new Error('expected the large coin among the candidates');
    // The large coin is spent elsewhere before the preview re-runs.
    const state = await simulateFundingPreview(MINT, previewDeps([small]), picked);
    expect(state).toMatchObject({ status: 'ready', fundingUtxo: { txid: small.txid } });
    expect(describeFundingPicker(state, PICKER_CONTEXT)?.dropped).toBe(
      'The coin you picked is no longer in the wallet, so it was replaced.'
    );
  });

  it('PICKER: a coin whose assets the scan could not name is pickable, and once picked the notice says so', async () => {
    // SEAM: the real simulate honours a deliberate pick of an unnamed coin
    // (asset-notice), and the box the wallet renders for it is the SDK's
    // "could not be named" one, never "carries assets" over an empty list.
    const unnamed = coin('e', 100_000);
    function deps() {
      return previewDeps([unnamed], () => Promise.resolve('has-assets'));
    }
    const blocked = await simulateFundingPreview(MINT, deps(), null);
    expect(blocked).toMatchObject({ status: 'expert-required', cause: 'unnamed-assets' });
    const picker = describeFundingPicker(blocked, PICKER_CONTEXT);
    const row = picker?.rows.find(r => r.card.outpoint === outpointOf(unnamed));
    expect(row?.card.contentLines).toEqual([
      { text: 'It carries assets that could not be named.', title: null, href: null },
    ]);
    expect(row?.pickable).toBe(true);
    // The SDK stopped, so the list opens on its own and says how to go on; no
    // box, Approve held until the pick.
    expect(picker?.mustChoose).toBe(true);
    expect(picker?.listLine).toMatch(/^Pick one of the coins below to pay with it, or send/u);
    const held = describeFundingNotice(blocked);
    expect(held).toEqual({ kind: 'pick-required' });
    expect(isApproveBlocked(held)).toBe(true);

    if (!('picker' in blocked)) throw new Error('expected a resolved preview');
    const picked = await simulateFundingPreview(MINT, deps(), blocked.picker.candidates[0]);
    expect(picked).toMatchObject({ status: 'asset-notice', fundingUtxo: { txid: unnamed.txid } });
    const notice = describeFundingNotice(picked);
    if (notice.kind !== 'assets') throw new Error(`expected assets, got ${notice.kind}`);
    expect(fundingNoticeText(notice, PICKER_CONTEXT)?.heading).toBe(
      'This payment uses a coin with assets that could not be named'
    );
    expect(isApproveBlocked(notice)).toBe(false);
  });

  it.each([
    ['mint', MINT],
    ['transfer', TRANSFER],
  ])('%s: a coin that came free again pays only when no other coin does', async (_kind, intent) => {
    const freed = { ...coin('b', 50_000), isFreedAgain: true };
    const other = coin('c', 90_000);
    const both = await simulateFundingPreview(intent, previewDeps([freed, other]), null);
    expect(fundingPreviewCoin(both)).toMatchObject({ txid: other.txid });
    const tooSmall = coin('c', 600);
    const needed = await simulateFundingPreview(intent, previewDeps([freed, tooSmall]), null);
    expect(fundingPreviewCoin(needed)).toMatchObject({ txid: freed.txid });
    const picked = await simulateFundingPreview(intent, previewDeps([freed, other]), freed);
    expect(fundingPreviewCoin(picked)).toMatchObject({ txid: freed.txid });
  });

  it('a coin that came free again pays before a coin whose assets the person has to accept', async () => {
    const freed = { ...coin('b', 50_000), isFreedAgain: true };
    const carrying = coin('c', 90_000);
    function deps(coins: CoreFundingUtxo[]) {
      return previewDeps(coins, outpoint =>
        Promise.resolve(outpoint === outpointOf(carrying) ? NAMED : 'clean')
      );
    }
    const alone = await simulateFundingPreview(MINT, deps([carrying]), null);
    expect(alone.status).toBe('asset-notice');
    const both = await simulateFundingPreview(MINT, deps([freed, carrying]), null);
    expect(both.status).toBe('ready');
    expect(fundingPreviewCoin(both)).toMatchObject({ txid: freed.txid });
  });

  it('autonomous transfer is not-applicable even when called directly', async () => {
    const state = await simulateFundingPreview(
      { ...TRANSFER, mode: 'autonomous' },
      previewDeps([coin('c', 100_000)]),
      null
    );
    expect(state).toEqual({ status: 'not-applicable' });
  });
});

function wrapper(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe('coins in use are why an action falls short', () => {
  const small = coin('c', 600);

  function heldFor(intent: Cat21Intent, inUse: CoreFundingUtxo[]) {
    const deps = previewDeps([small]);
    const spent = { held: 'sent' as const, heldCoins: inUse, setKey: fundingSetKey([small]) };
    const { result } = renderHook(
      () => {
        const preview = useCat21FundingPreview(
          intent,
          deps,
          false,
          false,
          null,
          spent.setKey,
          false
        );
        return useHeldForShortfall(intent, deps, spent, preview);
      },
      { wrapper: wrapper() }
    );
    return { result, deps };
  }

  it.each([
    ['mint', MINT],
    ['transfer', TRANSFER],
    ['buy', BUY],
  ])('when they would pay for it: %s', async (_label, intent) => {
    const { result, deps } = heldFor(intent, [coin('e', 100_000)]);
    await waitFor(() => expect(result.current).toBe('sent'), UNTIL_SIMULATED);
    for (const signs of [deps.signSilently, deps.signWithConfirmation, deps.signBidInputs]) {
      expect(signs).not.toHaveBeenCalled();
    }
  });

  it('not when it would lack bitcoin with them too, nor while nothing is missing', async () => {
    const few = [coin('e', 700)];
    expect(await wouldPayWith(few, BUY, previewDeps([small]))).toBe(false);
    expect(await wouldPayWith([coin('e', 100_000)], BUY, previewDeps([small]))).toBe(true);
    const enough = previewDeps([coin('f', 100_000)]);
    expect((await simulateFundingPreview(BUY, enough, null)).status).toBe('ready');
    const { result } = heldFor(BUY, few);
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 300)));
    expect(result.current).toBeNull();
  });

  it('not when the new cat could not land on one of them', async () => {
    const inUse = coin('e', 100_000);
    function depsWhere(satpoint: string | null) {
      return {
        ...previewDeps([small], outpoint =>
          Promise.resolve(outpoint === outpointOf(inUse) ? NAMED : 'clean')
        ),
        catUtxoContent: {
          inspectCatUtxo: () =>
            Promise.resolve({
              spent: false,
              indexed: true,
              assets: [
                {
                  kind: 'inscription' as const,
                  inscriptionId: normalizeInscriptionId(INSCRIPTION_ID),
                  number: 9,
                  satpoint,
                  sat: null,
                  ...(satpoint === null ? { notFound: true as const } : {}),
                },
              ],
              runeNames: [],
              runeBalances: null,
              rareSats: [],
              moreRareSats: false,
            }),
        },
      };
    }
    expect(await wouldPayWith([inUse], MINT, depsWhere(null))).toBe(false);
    const placed = `${outpointOf(inUse)}:50000`;
    expect(await wouldPayWith([inUse], MINT, depsWhere(placed))).toBe(true);
  });
});

describe('describeCostLine over the real SDK simulation', () => {
  // What leaves the paying coin (its value less the change) must equal the
  // parts the line names, for every action; the SDK numbers decide.
  it.each([
    ['mint', MINT, [LEDGER_LABELS.newAsset('cat'), LEDGER_LABELS.networkFee]],
    ['transfer', TRANSFER, [LEDGER_LABELS.networkFee]],
    [
      'mint with a tip',
      { ...MINT, tip: { address: OTHER_ADDR, value: 1_000 } },
      [LEDGER_LABELS.newAsset('cat'), LEDGER_LABELS.tipTo(OTHER_ADDR), LEDGER_LABELS.networkFee],
    ],
    [
      'place_bid',
      BUY,
      [LEDGER_LABELS.price, LEDGER_LABELS.newAsset('cat'), LEDGER_LABELS.networkFee],
    ],
  ] as const)('%s: the parts add up to what leaves the coin', async (_name, intent, labels) => {
    const state = await simulateFundingPreview(intent, previewDeps([coin('c', 100_000)]), null);
    if (state.status !== 'ready') throw new Error(`expected ready, got ${state.status}`);
    const line = describeCostLine(intent, state);
    if (line == null) throw new Error('expected a cost line');
    expect(line.parts.map(part => part.label)).toEqual(labels);
    expect(line.youPaySats).toBe(100_000 - (state.costs.changeSats ?? 0));
    expect(line.parts.reduce((total, part) => total + part.sats, 0)).toBe(line.youPaySats);
    expect(line.vsize).toBe(state.costs.vsize);
    expect(line.parts.find(part => part.label === LEDGER_LABELS.networkFee)?.sats).toBe(
      state.costs.feeSats
    );
  });

  it('a mint pays the new cat its 546 sats, a buy pays the seller the cat UTXO value', async () => {
    const coins = [coin('c', 100_000)];
    const mint = await simulateFundingPreview(MINT, previewDeps(coins), null);
    const buy = await simulateFundingPreview(BUY, previewDeps(coins), null);
    expect(describeCostLine(MINT, mint)?.parts[0]?.sats).toBe(546);
    expect(
      describeCostLine(BUY, buy)
        ?.parts.slice(0, 2)
        .map(part => part.sats)
    ).toEqual([BUY.bidSats, CAT_UTXO.value]);
  });
});

describe('the leftover to the miners over the real SDK simulation', () => {
  // Seam test: the leftover amount is the SDK simulation's
  // `absorbedSubDustSats` for the coin it spends, carried through the
  // wallet's preview into the cost line. A library suite cannot see that
  // wiring, so it is pinned here, for each action that funds a coin.
  it.each([
    ['mint', MINT],
    ['transfer', TRANSFER],
    ['place_bid', BUY],
  ] as const)(
    '%s: a roomy coin pays the rate, the preview carries a leftover of 0',
    async (_name, intent) => {
      const state = await simulateFundingPreview(intent, previewDeps([coin('c', 100_000)]), null);
      if (state.status !== 'ready') throw new Error(`expected ready, got ${state.status}`);
      expect(state.costs.absorbedSubDustSats).toBe(0);
      expect(describeCostLine(intent, state)?.leftoverSats).toBe(0);
    }
  );

  it.each([
    ['mint', MINT],
    ['transfer', TRANSFER],
    ['place_bid', BUY],
  ] as const)(
    '%s: a coin one sat short of what a roomy coin spends carries the leftover over the rate',
    async (_name, intent) => {
      const roomy = await simulateFundingPreview(intent, previewDeps([coin('c', 100_000)]), null);
      if (roomy.status !== 'ready') throw new Error(`expected ready, got ${roomy.status}`);
      const roomyLine = describeCostLine(intent, roomy);
      if (roomyLine == null) throw new Error('expected a cost line');
      // What the roomy coin spends (its value less the change), less one sat:
      // no change output fits, so the fee takes the remainder.
      const tight = coin('f', roomyLine.youPaySats - 1);
      const state = await simulateFundingPreview(intent, previewDeps([tight]), null);
      if (state.status !== 'ready') throw new Error(`expected ready, got ${state.status}`);
      const { feeSats, vsize } = state.costs;
      if (feeSats == null || vsize == null) throw new Error('expected a simulated transaction');
      const overRate = feeSats - feeSatsAtRate(vsize, intent.feeRate);
      expect(overRate).toBeGreaterThan(0);
      expect(state.costs.absorbedSubDustSats).toBe(overRate);
      expect(describeCostLine(intent, state)?.leftoverSats).toBe(overRate);
    }
  );

  it('a coin one sat above the fee a roomy coin pays has no change output and names the leftover', async () => {
    const roomy = await simulateFundingPreview(MINT, previewDeps([coin('c', 100_000)]), null);
    if (roomy.status !== 'ready' || roomy.costs.feeSats == null) throw new Error('expected ready');
    // The cat, the fee the roomy coin pays and one sat: too little for a
    // change output at any dust floor, so the remainder goes to the miners.
    const tight = coin('d', CAT21_POSTAGE_SATS + roomy.costs.feeSats + 1);
    const state = await simulateFundingPreview(MINT, previewDeps([tight]), null);
    if (state.status !== 'ready') throw new Error(`expected ready, got ${state.status}`);
    const absorbed = state.costs.absorbedSubDustSats;
    if (absorbed == null) throw new Error('expected the SDK to report the leftover');
    expect(absorbed).toBeGreaterThan(0);
    const line = describeCostLine(MINT, state);
    if (line == null) throw new Error('expected a cost line');
    expect(line.changeSats).toBe(0);
    expect(line.leftoverSats).toBe(absorbed);
    expect(costLedger(line, () => null).rows.map(r => [r.label, r.sat])).toEqual([
      [LEDGER_LABELS.newAsset('cat'), formatSatAmount(CAT21_POSTAGE_SATS)],
      [LEDGER_LABELS.networkFee, formatSatAmount(state.costs.feeSats ?? 0)],
      [LEDGER_LABELS.leftoverToMiners, formatSatAmount(absorbed)],
    ]);
  });

  it('a coin below the fee a change output needs pays no change and names what goes over the rate', async () => {
    const roomy = await simulateFundingPreview(MINT, previewDeps([coin('c', 100_000)]), null);
    if (roomy.status !== 'ready' || roomy.costs.feeSats == null) throw new Error('expected ready');
    // One sat short of the cat plus the roomy coin's fee: no change output
    // fits, so the whole remainder is the fee, above the rate for the size
    // actually built.
    const short = coin('e', CAT21_POSTAGE_SATS + roomy.costs.feeSats - 1);
    const state = await simulateFundingPreview(MINT, previewDeps([short]), null);
    if (state.status !== 'ready') throw new Error(`expected ready, got ${state.status}`);
    const { feeSats, vsize } = state.costs;
    if (feeSats == null || vsize == null) throw new Error('expected a simulated transaction');
    const overRate = feeSats - feeSatsAtRate(vsize, MINT.feeRate);
    expect(overRate).toBeGreaterThan(0);
    const line = describeCostLine(MINT, state);
    if (line == null) throw new Error('expected a cost line');
    expect(line.changeSats).toBe(0);
    expect(line.leftoverSats).toBe(overRate);
    expect(costLedger(line, () => null).rows.at(-1)).toMatchObject({
      label: LEDGER_LABELS.leftoverToMiners,
      sat: formatSatAmount(overRate),
    });
  });
});

/** Everything a preview is for. */
interface PreviewInputs {
  cat: ReturnType<Cat21RpcDeps['resolveCatUtxo']>;
  picked: Parameters<typeof useCat21FundingPreview>[4];
  intent: Cat21TransferIntent;
  account: Cat21AccountContext;
  setKey: string;
}

describe('useCat21FundingPreview', () => {
  it('holds a transfer preview at loading while the cat loads, then previews it once the cat lands', async () => {
    let catLoaded = false;
    const deps = previewDeps([coin('c', 100_000)], undefined, () => {
      if (!catLoaded) throw new Error('cat-data-not-loaded');
      return CAT_UTXO;
    });
    const reads = vi.spyOn(deps, 'spendableUtxos');
    const { result, rerender } = renderHook(
      ({ catLoading }) =>
        useCat21FundingPreview(TRANSFER, deps, false, catLoading, null, '', false),
      { wrapper: wrapper(), initialProps: { catLoading: true } }
    );
    expect(result.current).toEqual({ status: 'loading' });

    catLoaded = true;
    rerender({ catLoading: false });
    await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a transfer', TRANSFER],
    ['a bid', BUY],
  ])(
    '%s whose cat is readable later is previewed again, and only then Approve is on',
    async (_name, intent) => {
      let catReadable = false;
      const deps = previewDeps([coin('c', 100_000)], undefined, () => {
        if (!catReadable) throw new Error('cat-data-not-loaded');
        return CAT_UTXO;
      });
      const { result, rerender } = renderHook(
        () => useCat21FundingPreview(intent, deps, false, false, null, '', false),
        { wrapper: wrapper() }
      );
      await waitFor(() => expect(result.current).toEqual({ status: 'error' }), UNTIL_SIMULATED);
      expect(isApproveBlocked(describeFundingNotice(result.current))).toBe(true);

      catReadable = true;
      rerender();
      await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
      expect(fundingPreviewFee(result.current)).toBeGreaterThan(0);
      expect(isApproveBlocked(describeFundingNotice(result.current))).toBe(false);
    },
    TWO_SIMULATIONS_MS
  );

  it.each<[string, (now: PreviewInputs) => void]>([
    ['the cat on another coin', now => (now.cat = { ...CAT_UTXO, txid: 'fd'.repeat(32) })],
    ['another picked coin', now => (now.picked = { ...coin('d', 90_000), bucket: 'clean' })],
    ['another fee rate', now => (now.intent = { ...TRANSFER, feeRate: 6 })],
    ['another account', now => (now.account = { ...ctx(), paymentAddress: OTHER_ADDR })],
    ['another network', now => (now.account = { ...ctx(), network: 'testnet' })],
    ['another coin set', now => (now.setKey = 'other')],
  ])('shows no fee of the preview before: %s', async (_, change) => {
    const now: PreviewInputs = {
      cat: CAT_UTXO,
      picked: null,
      intent: TRANSFER,
      account: ctx(),
      setKey: 'set',
    };
    const deps = {
      ...previewDeps([coin('c', 100_000), coin('d', 90_000)], undefined, () => now.cat),
      getAccountContext: () => now.account,
    };
    const { result, rerender } = renderHook(
      () => useCat21FundingPreview(now.intent, deps, false, false, now.picked, now.setKey, false),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
    change(now);
    rerender();
    expect(result.current).toEqual({ status: 'loading' });
    expect(isApproveBlocked(describeFundingNotice(result.current))).toBe(true);
  });

  it(
    'keeps the answer of the second preview when the one before it answers late',
    async () => {
      let cat = CAT_UTXO;
      const first = Promise.withResolvers<'clean'>();
      const checks: string[] = [];
      const deps = previewDeps(
        [coin('c', 100_000)],
        outpoint => (checks.push(outpoint) === 1 ? first.promise : Promise.resolve('clean')),
        () => cat
      );
      const { result, rerender } = renderHook(
        () => useCat21FundingPreview(BUY, deps, false, false, null, '', false),
        { wrapper: wrapper() }
      );
      await waitFor(() => expect(checks).toHaveLength(1), UNTIL_SIMULATED);
      cat = { ...CAT_UTXO, vout: 1, value: 3_000 };
      rerender();
      await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
      expect(result.current).toMatchObject({ costs: { catSats: 3_000 } });

      first.resolve('clean');
      await act(() => new Promise<void>(resolve => setTimeout(resolve, 200)));
      expect(result.current).toMatchObject({ status: 'ready', costs: { catSats: 3_000 } });
    },
    TWO_SIMULATIONS_MS
  );

  it('holds a mint preview at loading while the funding UTXOs load, then previews the funded wallet', async () => {
    // While the UTXO query loads, the spendable set reads empty. The stub reads
    // this array at call time, so pushing the coin is the query landing; a
    // preview that ran before it would have cached `insufficient`.
    const coins: CoreFundingUtxo[] = [];
    const deps = previewDeps(coins);
    const { result, rerender } = renderHook(
      ({ fundingLoading }) =>
        useCat21FundingPreview(MINT, deps, fundingLoading, false, null, '', false),
      { wrapper: wrapper(), initialProps: { fundingLoading: true } }
    );
    expect(result.current).toEqual({ status: 'loading' });

    coins.push(coin('c', 100_000));
    rerender({ fundingLoading: false });
    await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
  });

  it.each(['before the new one checks', 'while the closed one still runs'])(
    'a dialog closed during its coin checks and opened again checks afresh: %s',
    async reopened => {
      const client = new QueryClient();
      const answer = Promise.withResolvers<'clean'>();
      const line = createCoinCheckLine({ atOnce: 5, checkMs: 60_000, lastTryMs: 10_000 });
      const signals: AbortSignal[] = [];
      const seen: string[] = [];
      function openDialog() {
        return renderHook(
          () => {
            // The dialog's own signal stands in for a scan without one, as in `useCat21RpcDeps`.
            const signalNow = useSignalWhileShown('account');
            const deps = useMemo(
              () => ({
                ...previewDeps([coin('c', 100_000)]),
                classifyOutpoint: (outpoint: string, signal = signalNow()) => {
                  signals.push(signal);
                  return line.checkInTurn(outpoint, () => answer.promise, signal);
                },
              }),
              [signalNow]
            );
            const state = useCat21FundingPreview(MINT, deps, false, false, null, 'set', false);
            seen.push(state.status);
            return state;
          },
          {
            wrapper: ({ children }: { children: ReactNode }) => (
              <QueryClientProvider client={client}>{children}</QueryClientProvider>
            ),
          }
        );
      }
      const closed = openDialog();
      await waitFor(() => expect(signals).toHaveLength(1), UNTIL_SIMULATED);
      closed.unmount();
      expect(signals[0].aborted).toBe(true);
      if (reopened === 'before the new one checks') {
        await waitFor(() => expect(client.isFetching()).toBe(0), UNTIL_SIMULATED);
      }

      const { result } = openDialog();
      await waitFor(() => expect(signals).toHaveLength(2), UNTIL_SIMULATED);
      answer.resolve('clean');
      await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
      expect([...new Set(seen)]).toEqual(['loading', 'ready']);
    },
    TWO_SIMULATIONS_MS
  );

  it('is not-applicable for an autonomous transfer (no dialog, no simulate)', () => {
    const deps = previewDeps([coin('c', 100_000)]);
    const { result } = renderHook(
      () =>
        useCat21FundingPreview(
          { ...TRANSFER, mode: 'autonomous' },
          deps,
          false,
          false,
          null,
          '',
          false
        ),
      { wrapper: wrapper() }
    );
    expect(result.current).toEqual({ status: 'not-applicable' });
  });

  it(
    're-runs the preview when the coin set changes',
    async () => {
      // An empty set previews `insufficient`; once the set carries a coin (a
      // new key), the preview runs again and is ready.
      const coins: CoreFundingUtxo[] = [];
      const deps = previewDeps(coins);
      const { result, rerender } = renderHook(
        ({ setKey }) => useCat21FundingPreview(MINT, deps, false, false, null, setKey, false),
        { wrapper: wrapper(), initialProps: { setKey: fundingSetKey(coins) } }
      );
      await waitFor(() => expect(result.current.status).toBe('insufficient'), UNTIL_SIMULATED);

      coins.push(coin('c', 100_000));
      rerender({ setKey: fundingSetKey(coins) });
      await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
    },
    TWO_SIMULATIONS_MS
  );

  it.each([
    ['mint', MINT],
    ['transfer', TRANSFER],
    ['buy', BUY],
  ])(
    '%s: without the funds asks again by itself, and is ready once a coin is there',
    async (_, intent) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      try {
        const coins: CoreFundingUtxo[] = [];
        const deps = previewDeps(coins);
        const reads = vi.spyOn(deps, 'spendableUtxos');
        const { result } = renderHook(
          () => useCat21FundingPreview(intent, deps, false, false, null, '', false),
          { wrapper: wrapper() }
        );
        /** Lets the simulation run, which only the faked interval would start again. */
        async function until(status: string) {
          const end = Date.now() + UNTIL_SIMULATED.timeout;
          while (result.current.status !== status && Date.now() < end)
            await act(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
          expect(result.current.status).toBe(status);
        }
        await until('insufficient');

        coins.push(coin('c', 100_000));
        act(() => void vi.advanceTimersByTime(readAgainInterval));
        await until('ready');

        // Funded: no further read of the coins.
        const readsWhenFunded = reads.mock.calls.length;
        act(() => void vi.advanceTimersByTime(3 * readAgainInterval));
        expect(reads).toHaveBeenCalledTimes(readsWhenFunded);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  describe('an open answer', () => {
    /** Renders the hook with the repeats in hand and the simulation in real time. */
    function openPreview(intent: Cat21MintIntent | Cat21PlaceBidIntent, deps: Cat21RpcDeps) {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      onTestFinished(() => void vi.useRealTimers());
      const seen: string[] = [];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { result } = renderHook(
        () => {
          const state = useCat21FundingPreview(intent, deps, false, false, null, '', false);
          if (seen.at(-1) !== state.status) seen.push(state.status);
          return state;
        },
        { wrapper: wrapper(client) }
      );
      return {
        result,
        seen,
        /** What the dialog's "Check again" does. */
        checkAgain: () => act(() => client.resetQueries({ queryKey: ['cat21-funding-preview'] })),
        repeat: () => act(() => void vi.advanceTimersByTime(readAgainInterval)),
        async until(status: string) {
          const end = Date.now() + UNTIL_SIMULATED.timeout;
          while (result.current.status !== status && Date.now() < end)
            await act(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
          expect(result.current.status).toBe(status);
        },
        /** Like `until`, for the refusal of the paying coin to go. */
        async untilNotRefused() {
          const end = Date.now() + UNTIL_SIMULATED.timeout;
          while (mintLandingOf(result.current)?.refusal !== null && Date.now() < end)
            await act(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
          expect(mintLandingOf(result.current)?.refusal).toBeNull();
        },
        settle: () => act(() => new Promise<void>(resolve => setTimeout(resolve, 300))),
      };
    }

    it('a coin the index does not know yet is scanned again, and no other coin', async () => {
      const fresh = coin('c', 100_000);
      const named = coin('d', 90_000);
      let isIndexed = false;
      const scans: string[] = [];
      const deps = previewDeps([fresh, named], outpoint => {
        scans.push(outpoint);
        if (outpoint === outpointOf(named)) return Promise.resolve(NAMED);
        return isIndexed ? Promise.resolve('clean') : Promise.reject(new Error('HTTP 404'));
      });
      const { until, repeat, settle } = openPreview(MINT, {
        ...deps,
        getAccountContext: () => ({ ...ctx(), ordinalsAddress: PAYMENT_ADDR }),
      });
      await until('expert-required');
      repeat();
      await settle();
      expect(scans.filter(scan => scan === outpointOf(fresh))).toHaveLength(2);
      isIndexed = true;
      repeat();
      await until('ready');
      expect(scans.filter(scan => scan === outpointOf(named))).toHaveLength(1);

      const scansWhenReady = scans.length;
      repeat();
      await settle();
      expect(scans).toHaveLength(scansWhenReady);
    });

    it('a coin whose scan answered without names is scanned again', async () => {
      const unnamed = coin('c', 100_000);
      let answer: UtxoClassification = 'has-assets';
      const classify = vi.fn(() => Promise.resolve(answer));
      const { until, repeat, settle } = openPreview(MINT, previewDeps([unnamed], classify));
      await until('expert-required');
      repeat();
      await settle();
      expect(classify).toHaveBeenCalledTimes(2);
      answer = 'clean';
      repeat();
      await until('ready');
      expect(classify).toHaveBeenCalledTimes(3);
    });

    it(
      'an inscription the index cannot find is looked up again, and its answer ends the repeats',
      async () => {
        const carrying = coin('c', 100_000);
        let isFound = false;
        const inspectCatUtxo = vi.fn(() =>
          Promise.resolve({
            indexed: true,
            spent: false,
            assets: [
              {
                kind: 'inscription' as const,
                inscriptionId: normalizeInscriptionId(INSCRIPTION_ID),
                number: 9,
                satpoint: isFound ? `${outpointOf(carrying)}:50000` : null,
                sat: null,
                ...(isFound ? {} : { notFound: true as const }),
              },
            ],
            runeNames: [],
            runeBalances: null,
            rareSats: [],
            moreRareSats: false,
          })
        );
        const { until, untilNotRefused, repeat, settle, result } = openPreview(MINT, {
          ...previewDeps([carrying], () => Promise.resolve(NAMED)),
          catUtxoContent: { inspectCatUtxo },
        });
        await until('asset-notice');
        expect(mintLandingOf(result.current)?.refusal).toContain('cannot find it right now');

        isFound = true;
        repeat();
        await untilNotRefused();

        const looksWhenFound = inspectCatUtxo.mock.calls.length;
        repeat();
        await settle();
        expect(inspectCatUtxo).toHaveBeenCalledTimes(looksWhenFound);
        expect(mintLandingOf(result.current)?.refusal).toBeNull();
      },
      TWO_SIMULATIONS_MS
    );

    it('"Check again" after a repeat scans every coin, also one whose content is known', async () => {
      const unread = coin('c', 100_000);
      const named = coin('d', 90_000);
      const scans: string[] = [];
      const deps = previewDeps([unread, named], outpoint => {
        scans.push(outpoint);
        return outpoint === outpointOf(named)
          ? Promise.resolve(NAMED)
          : Promise.reject(new Error('HTTP 503'));
      });
      const { until, repeat, settle, checkAgain } = openPreview(MINT, {
        ...deps,
        getAccountContext: () => ({ ...ctx(), ordinalsAddress: PAYMENT_ADDR }),
      });
      await until('expert-required');
      repeat();
      await settle();
      expect(scans.filter(scan => scan === outpointOf(named))).toHaveLength(1);

      await checkAgain();
      await until('expert-required');
      expect(scans.filter(scan => scan === outpointOf(named))).toHaveLength(2);
      expect(scans.filter(scan => scan === outpointOf(unread))).toHaveLength(3);
    });

    it('"Check again" while a repeat runs scans every coin too', async () => {
      const unread = coin('c', 100_000);
      const named = coin('d', 90_000);
      let isSilent = false;
      const scans: string[] = [];
      const deps = previewDeps([unread, named], outpoint => {
        scans.push(outpoint);
        if (outpoint === outpointOf(named)) return Promise.resolve(NAMED);
        return isSilent ? new Promise(() => undefined) : Promise.reject(new Error('HTTP 503'));
      });
      const { until, repeat, settle, checkAgain } = openPreview(MINT, {
        ...deps,
        getAccountContext: () => ({ ...ctx(), ordinalsAddress: PAYMENT_ADDR }),
      });
      await until('expert-required');
      isSilent = true;
      repeat();
      await settle();
      expect(scans.filter(scan => scan === outpointOf(unread))).toHaveLength(2);
      expect(scans.filter(scan => scan === outpointOf(named))).toHaveLength(1);

      isSilent = false;
      await checkAgain();
      await until('expert-required');
      expect(scans.filter(scan => scan === outpointOf(named))).toHaveLength(2);
      expect(scans.filter(scan => scan === outpointOf(unread))).toHaveLength(3);
    });

    it('does not run without the cat: a failed coin read holds until the cat is there', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      onTestFinished(() => void vi.useRealTimers());
      let isCatThere = false;
      const deps = previewDeps([], undefined, () => {
        if (!isCatThere) throw new Error('cat-data-not-loaded');
        return CAT_UTXO;
      });
      const reads = vi.spyOn(deps, 'spendableUtxos');
      const seen: string[] = [];
      const held: boolean[] = [];
      const { result, rerender } = renderHook(
        ({ catLoading, readFailed }) => {
          const state = useCat21FundingPreview(
            TRANSFER,
            deps,
            false,
            catLoading,
            null,
            '',
            readFailed
          );
          if (seen.at(-1) !== state.status) seen.push(state.status);
          held.push(isApproveBlocked(describeFundingNotice(state)));
          return state;
        },
        { wrapper: wrapper(), initialProps: { catLoading: true, readFailed: true } }
      );
      expect(result.current).toEqual({ status: 'error' });
      await act(async () => {
        vi.advanceTimersByTime(readAgainInterval);
        await new Promise<void>(resolve => setTimeout(resolve, 300));
      });
      expect(deps.resolveCatUtxo).not.toHaveBeenCalled();

      isCatThere = true;
      rerender({ catLoading: false, readFailed: false });
      const end = Date.now() + UNTIL_SIMULATED.timeout;
      while (result.current.status !== 'insufficient' && Date.now() < end)
        await act(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
      expect(reads).toHaveBeenCalled();
      expect(seen).toEqual(['error', 'loading', 'insufficient']);
      expect(held).not.toContain(false);
    });

    it('runs again while the coin read is failed', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      onTestFinished(() => void vi.useRealTimers());
      const deps = previewDeps([coin('c', 100_000)]);
      const reads = vi.spyOn(deps, 'spendableUtxos');
      renderHook(() => useCat21FundingPreview(MINT, deps, false, false, null, '', true), {
        wrapper: wrapper(),
      });
      await waitFor(() => expect(reads).toHaveBeenCalledTimes(1), UNTIL_SIMULATED);
      await act(() => new Promise<void>(resolve => setTimeout(resolve, 300)));
      act(() => void vi.advanceTimersByTime(readAgainInterval));
      await waitFor(() => expect(reads).toHaveBeenCalledTimes(2), UNTIL_SIMULATED);
    });

    it.each([
      ['the scan of a coin', 'expert-required'],
      ['the look-up of what a coin carries', 'error'],
    ] as const)(
      '%s without an answer counts as failed after 60 seconds, not earlier, and is asked again',
      async (read, whenFailed) => {
        vi.useFakeTimers({
          toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
        });
        onTestFinished(() => void vi.useRealTimers());
        let isSilent = true;
        const deps = previewDeps([coin('c', 100_000)]);
        function answering<T>(answer: () => Promise<T>) {
          return vi.fn(() => (isSilent ? new Promise<T>(() => undefined) : answer()));
        }
        const scan = answering(() => Promise.resolve<UtxoClassification>('clean'));
        // The line every coin check waits in holds the limit of a scan.
        const line = createCoinCheckLine({ atOnce: 5, checkMs: 60_000, lastTryMs: 10_000 });
        function classifyOutpoint(outpoint: string, signal?: AbortSignal) {
          return line.checkInTurn(outpoint, scan, signal);
        }
        const inspectCatUtxo = answering(() =>
          deps.catUtxoContent.inspectCatUtxo(outpointOf(CAT_UTXO))
        );
        const isScan = read === 'the scan of a coin';
        const { result } = renderHook(
          () =>
            useCat21FundingPreview(
              isScan ? MINT : BUY,
              {
                ...deps,
                ...(isScan ? { classifyOutpoint } : { catUtxoContent: { inspectCatUtxo } }),
              },
              false,
              false,
              null,
              '',
              false
            ),
          { wrapper: wrapper() }
        );
        await act(() => vi.advanceTimersByTimeAsync(59_900));
        expect(result.current.status).toBe('loading');
        await act(() => vi.advanceTimersByTimeAsync(300));
        expect(result.current.status).toBe(whenFailed);
        expect(isApproveBlocked(describeFundingNotice(result.current))).toBe(true);

        isSilent = false;
        await act(() => vi.advanceTimersByTimeAsync(readAgainInterval + 300));
        expect(result.current.status).toBe('ready');
      }
    );

    it('a failed read stays an error while it runs again, and is ready with the answer', async () => {
      const deps = previewDeps([coin('c', 100_000)]);
      let isDown = true;
      const reads = vi.fn(() =>
        isDown
          ? Promise.reject(new Error('funding-read-failed: HTTP 503'))
          : Promise.resolve([coin('c', 100_000)])
      );
      const { until, repeat, settle, seen } = openPreview(MINT, { ...deps, spendableUtxos: reads });
      await until('error');
      repeat();
      await settle();
      expect(reads).toHaveBeenCalledTimes(2);
      expect(seen).toEqual(['loading', 'error']);
      isDown = false;
      repeat();
      await until('ready');
      expect(seen).toEqual(['loading', 'error', 'ready']);
    });

    it('a coin refused for what is on it ends the repeats, one that could not be read does not', async () => {
      function buyOf(content: () => ReturnType<Cat21RpcDeps['catUtxoContent']['inspectCatUtxo']>) {
        const inspectCatUtxo = vi.fn(content);
        return {
          inspectCatUtxo,
          ...openPreview(BUY, {
            ...previewDeps([coin('c', 100_000)]),
            catUtxoContent: { inspectCatUtxo },
          }),
        };
      }
      const refused = buyOf(() =>
        Promise.resolve({
          indexed: true,
          spent: false,
          assets: [],
          runeNames: ['DOG'],
          runeBalances: null,
          rareSats: [],
          moreRareSats: false,
        })
      );
      await refused.until('error');
      const reads = refused.inspectCatUtxo.mock.calls.length;
      refused.repeat();
      await refused.settle();
      expect(refused.inspectCatUtxo).toHaveBeenCalledTimes(reads);
      cleanup();

      const unread = buyOf(() => Promise.reject(new Error('HTTP 503')));
      await unread.until('error');
      const unreadReads = unread.inspectCatUtxo.mock.calls.length;
      unread.repeat();
      await unread.settle();
      expect(unread.inspectCatUtxo.mock.calls.length).toBeGreaterThan(unreadReads);
    });
  });

  it('reports an error when the fresh read of the coin set failed', () => {
    const deps = previewDeps([coin('c', 100_000)]);
    const { result } = renderHook(
      () => useCat21FundingPreview(MINT, deps, false, false, null, '', true),
      { wrapper: wrapper() }
    );
    expect(result.current).toEqual({ status: 'error' });
  });
});

describe('fundingSetKey', () => {
  it('names each coin by outpoint and value, in a stable order', () => {
    const a = { txid: 'aa', vout: 0, value: 1000 };
    const b = { txid: 'bb', vout: 1, value: 2000 };
    expect(fundingSetKey([b, a])).toBe('aa:0:1000,bb:1:2000');
    expect(fundingSetKey([a, b])).toBe(fundingSetKey([b, a]));
    expect(fundingSetKey([{ ...a, value: 999 }, b])).not.toBe(fundingSetKey([a, b]));
  });
});

describe('the coin list marks the recommended coin with the SDK word', () => {
  // `coinCardView(...).badge`: "Recommended" only for a clean coin the SDK
  // picks on its own; a coin with assets it recommends behind a notice is the
  // "Best fit", never "Recommended", which reads as an endorsement of spending it.
  afterEach(cleanup);

  function badges() {
    return screen.getAllByTestId('cat21-funding-picker-recommended').map(node => node.textContent);
  }

  it('an asset coin on asset-notice is the "Best fit", before Approve', async () => {
    const assetCoin = coin('d', 100_000);
    const state = await simulateFundingPreview(
      MINT,
      previewDeps([assetCoin], () => Promise.resolve(NAMED)),
      null
    );
    expect(state).toMatchObject({ status: 'asset-notice' });
    renderFundingDialog(state, PICKER_CONTEXT, true);
    expect(badges()).toEqual(['Best fit']);
    expect(screen.queryByText('Recommended')).toBeNull();
    const [badge] = screen.getAllByTestId('cat21-funding-picker-recommended');
    expect(isBefore(badge, screen.getByTestId('cat21-confirmation-approve'))).toBe(true);
  });

  it('a clean coin on auto is "Recommended"', async () => {
    const state = await simulateFundingPreview(MINT, previewDeps([coin('c', 100_000)]), null);
    expect(state).toMatchObject({ status: 'ready', picker: { recommendationStatus: 'auto' } });
    renderFundingDialog(state, PICKER_CONTEXT, true);
    expect(badges()).toEqual(['Recommended']);
  });
});

describe('a deliberately picked coin that is not plain bitcoin, in the dialog', () => {
  // SEAM: the real simulate honours a deliberate pick of a coin it cannot call
  // plain bitcoin (asset-notice), and the dialog shows the SDK's notice for
  // that coin (`fundingNoticeView`) before Approve, with Approve live: the
  // person chose the coin knowing what the notice says. What leaves the wallet
  // instead gets a confirmation box (`mintLanding`), which holds Approve.
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('SEAM: a coin whose full ord sends runes: null, scanned from the indexes’ answers, is never auto-spent and once picked says it could not be checked', async () => {
    // The wallet's real scan (`classifyOutpointAt`) over the indexes' answers
    // feeds the real simulate: the partial scan is has-assets `incomplete`,
    // so the SDK stops (expert-required) instead of spending it.
    const partial = coin('e', 100_000);
    const outpoint = outpointOf(partial);
    vi.stubGlobal('fetch', ordOutputFetch({ [outpoint]: ordAnswers.inscribedWithoutRuneIndex }));
    function deps() {
      return previewDeps([partial], op => classifyOutpointAt(op, mainnetIndexes));
    }
    const blocked = await simulateFundingPreview(MINT, deps(), null);
    expect(blocked).toMatchObject({ status: 'expert-required', cause: 'unknown-content' });
    if (!('picker' in blocked)) throw new Error('expected a resolved preview');
    const picked = await simulateFundingPreview(MINT, deps(), blocked.picker.candidates[0]);
    expect(picked).toMatchObject({ status: 'asset-notice', fundingUtxo: { txid: partial.txid } });

    renderFundingDialog(picked, PICKER_CONTEXT);
    const approve = screen.getByTestId('cat21-confirmation-approve');
    expect(screen.getByTestId('cat21-funding-notice-heading').textContent).toBe(
      'This payment uses a coin whose contents could not be checked'
    );
    expect(
      screen.getAllByTestId('cat21-funding-notice-asset').map(line => line.textContent)
    ).toEqual(['Inscription abababab…abababi0', 'Other content on this coin could not be checked']);
    expect(isBefore(screen.getByTestId('cat21-funding-notice'), approve)).toBe(true);
    expect(approve.hasAttribute('disabled')).toBe(false);
  });

  it('SEAM: with no other coin than one that carries more than 1 000 rare sats, the list says what leaves, and never to pick it', async () => {
    // The dialog offers no tick for a coin whose rare sats it cannot list to the end.
    const value = 100_000;
    const onlyCoin = coin('f', value);
    const outpoint = outpointOf(onlyCoin);
    const count = 1_001;
    const common = 1_953_000_000_001_000;
    // The first sat of a block each, behind the sat the new cat lands on.
    const firsts = Array.from({ length: count }, (_, i): [number, number] => {
      const sat = (i + 2) * 5_000_000_000;
      return [sat, sat + 1];
    });
    const answer = {
      address: PAYMENT_ADDR,
      indexed: true,
      spent: false,
      sat_ranges: [
        [common, common + 1],
        ...firsts,
        [common + 1, common + value - count],
      ] satisfies [number, number][],
    };
    const answers = {
      ord: { ...answer, inscriptions: [], runes: {} },
      cat21Ord: { ...answer, cats: [], runes: null },
    };
    const indexAnswers = ordOutputFetch({ [outpoint]: answers });
    const esploraApiUrl = requireServerFor('bitcoin-api', 'mainnet');
    vi.stubGlobal('fetch', (input: string) =>
      input === `${esploraApiUrl}/tx/${onlyCoin.txid}/outspend/0`
        ? Promise.resolve(Response.json({ spent: false }))
        : indexAnswers(input)
    );
    const state = await simulateFundingPreview(
      MINT,
      {
        ...previewDeps([onlyCoin], op => classifyOutpointAt(op, mainnetIndexes)),
        catUtxoContent: {
          inspectCatUtxo: op => inspectCatUtxoViaOrd(op, { ...mainnetIndexes, esploraApiUrl }),
        },
      },
      null
    );
    const picker = describeFundingPicker(state, PICKER_CONTEXT);
    expect(picker?.listLine?.replaceAll('\u00a0', ' ')).toBe(
      'The coin paying for this mint carries more than 1 000 rare sats, some of which can leave your wallet with this transaction. Send plain bitcoin to your payment address.'
    );
    expect(isApproveBlocked(describeFundingNotice(state))).toBe(true);
  });

  it('SEAM, palindromes on: a rare palindrome that comes home as change is named in the notice and on its card, linked to its sat, before Approve', async () => {
    // The palindrome sits at offset 10 000, past the new cat's 546 sats, so it
    // comes back in the change to the payment address: the notice names it,
    // nothing asks for a confirmation, and a separate payment address keeps
    // Approve live.
    const coinWithPalindrome = coin('f', 100_000);
    vi.stubGlobal(
      'fetch',
      ordOutputFetch({ [outpointOf(coinWithPalindrome)]: ordAnswers.palindromeRegtestAt10000 })
    );
    const state = await simulateFundingPreview(
      MINT,
      previewDeps([coinWithPalindrome], op => classifyOutpointAt(op, regtestPalindromesOnIndexes)),
      null
    );
    expect(state).toMatchObject({ status: 'asset-notice' });
    expect(mintLandingHoldsApprove(mintLandingOf(state), [])).toBe(false);

    renderFundingDialog(state, PICKER_CONTEXT, true);
    const approve = screen.getByTestId('cat21-confirmation-approve');
    const satPage = new RegExp(`/sat/${palindromeSat}$`, 'u');
    for (const testId of ['cat21-funding-notice-asset', 'cat21-funding-picker-asset']) {
      const [line] = screen.getAllByTestId(testId);
      expect(line.textContent).toBe(`Rare sat: 3D palindrome ${palindromeSat}`);
      fireEvent.click(line);
      expect(openInNewTab).toHaveBeenLastCalledWith(expect.stringMatching(satPage));
      expect(isBefore(line, approve)).toBe(true);
    }
    expect(approve.hasAttribute('disabled')).toBe(false);
  });

  it('SEAM, palindromes on: a regtest coin with a rare palindrome is named on its card, linked to its sat, and in the box for the recipient, not in the notice', async () => {
    // The lane with the rare palindrome check on: the wallet's real scan over
    // the regtest indexes' answers names the palindrome, on the coin's first
    // sat, where the new cat lands. The cat goes to another address, so the
    // palindrome leaves with it: the SDK names it in a box, the notice leaves
    // it out, and the opened coin list names it on the coin's card.
    const coinWithPalindrome = coin('f', 100_000);
    vi.stubGlobal(
      'fetch',
      ordOutputFetch({ [outpointOf(coinWithPalindrome)]: ordAnswers.palindromeRegtest })
    );
    const state = await simulateFundingPreview(
      MINT,
      previewDeps([coinWithPalindrome], op => classifyOutpointAt(op, regtestPalindromesOnIndexes)),
      null
    );
    expect(state).toMatchObject({ status: 'asset-notice' });

    // The box: the SDK's statement names the palindrome and the recipient in
    // full, and holds Approve until it is ticked.
    const landing = mintLandingOf(state);
    expect(landing?.requests.map(request => request.statements)).toEqual([
      [
        keepNumbersOnOneLine(
          `I know that the rare sat ${palindromeSat} (3D palindrome) goes to the recipient (${OTHER_ADDR}), together with the new cat on its sat.`
        ),
      ],
    ]);
    expect(mintLandingHoldsApprove(landing, [])).toBe(true);

    renderFundingDialog(state, PICKER_CONTEXT, true);
    const approve = screen.getByTestId('cat21-confirmation-approve');
    // Named in the box, so left out of the notice.
    expect(screen.queryAllByTestId('cat21-funding-notice-asset')).toHaveLength(0);
    const [line] = screen.getAllByTestId('cat21-funding-picker-asset');
    expect(line.textContent).toBe(`Rare sat: 3D palindrome ${palindromeSat}`);
    fireEvent.click(line);
    expect(openInNewTab).toHaveBeenLastCalledWith(
      expect.stringMatching(new RegExp(`/sat/${palindromeSat}$`, 'u'))
    );
    expect(isBefore(line, approve)).toBe(true);
  });

  it.each([
    [
      'whose scan failed',
      (): Promise<UtxoClassification> => Promise.reject(new Error('ord answered HTTP 503')),
      'This payment uses a coin whose contents could not be checked',
    ],
    [
      'whose scan found an inscription but could not check the rest',
      (): Promise<UtxoClassification> =>
        Promise.resolve({ verdict: 'has-assets', assets: { ...NAMED.assets, incomplete: true } }),
      'This payment uses a coin whose contents could not be checked',
    ],
    [
      'whose assets the scan could not name',
      (): Promise<UtxoClassification> => Promise.resolve('has-assets'),
      'This payment uses a coin with assets that could not be named',
    ],
  ])(
    'a coin %s: the notice says so before Approve, and Approve is live',
    async (_label, classify, heading) => {
      const odd = coin('e', 100_000);
      function deps() {
        return previewDeps([odd], classify);
      }
      const blocked = await simulateFundingPreview(MINT, deps(), null);
      expect(blocked).toMatchObject({ status: 'expert-required' });
      if (!('picker' in blocked)) throw new Error('expected a resolved preview');
      const picked = await simulateFundingPreview(MINT, deps(), blocked.picker.candidates[0]);
      expect(picked).toMatchObject({ status: 'asset-notice', fundingUtxo: { txid: odd.txid } });

      renderFundingDialog(picked, PICKER_CONTEXT);
      const notice = screen.getByTestId('cat21-funding-notice');
      const approve = screen.getByTestId('cat21-confirmation-approve');
      expect(screen.getByTestId('cat21-funding-notice-heading').textContent).toBe(heading);
      expect(isBefore(notice, approve)).toBe(true);
      expect(approve.hasAttribute('disabled')).toBe(false);
    }
  );
});
