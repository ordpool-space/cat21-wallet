// @vitest-environment jsdom
import { type ReactNode } from 'react';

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
  type CatUtxoRefusal,
  CatUtxoRefusedError,
  type CoreFundingUtxo,
  LEDGER_LABELS,
  type UtxoClassification,
  defaultCoinLink,
  feeSatsAtRate,
  formatSatAmount,
  getDummyKeypair,
  keepNumbersOnOneLine,
  normalizeInscriptionId,
  parseCatId,
} from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  costLedger,
  describeCostLine,
} from '@app/features/cat21-confirmation/cat21-cost-line.model';
import {
  type FundingPreviewState,
  type FundingViewContext,
  describeFundingNotice,
  describeFundingPicker,
  fundingNoticeText,
  fundingPreviewCoin,
  isApproveBlocked,
  outpointOf,
} from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import {
  mintLandingHoldsApprove,
  mintLandingOf,
} from '@app/features/cat21-confirmation/cat21-mint-landing';
import { classifyOutpointAt } from '@app/features/plain-send-coins/classify-coin';
import { readContentWithinLimit } from '@app/features/plain-send-coins/content-read-signal';
import {
  ordAnswers,
  palindromeSat,
} from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import type { Cat21AccountContext, Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';
import type {
  Cat21AcceptBidIntent,
  Cat21CreateAskIntent,
  Cat21MintIntent,
  Cat21PlaceBidIntent,
  Cat21TransferIntent,
} from '@background/cat21/types';

import { fundingSetKey } from './funding-set-key';
import { fundingPreviewApplies, simulateFundingPreview } from './simulate-funding-preview';
import { useCat21FundingPreview } from './use-cat21-funding-preview';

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
 * from an empty set, `not-applicable` from a cat not yet loaded) for the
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
  },
} satisfies UtxoClassification;

/** The SDK's refusal of a coin whose content no index could tell. */
const UNKNOWN_CONTENT: CatUtxoRefusal = {
  reason: 'content-unknown',
  content: null,
  unknownCause: { kind: 'read-failed', detail: 'HTTP 503' },
  catIds: [],
  inscriptionIds: [],
};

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
    otherAddressFunds: () => Promise.resolve(null),
    heldCoins: () => null,
    bookings: () => ({ sats: 0, unclear: 0 }),
    classifyOutpoint: classify,
    // The cat UTXO carries only its cat, on the cat's sat: the preview's
    // simulate reads it like the execute does. Any other coin (a funding coin
    // a mint lands on) carries nothing the index places.
    catUtxoContent: {
      inspectCatUtxo: (outpoint: string) =>
        Promise.resolve({
          indexed: true,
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
        }),
    },
    resolveCatUtxo: vi.fn(resolveCatUtxo),
    signWithConfirmation: vi.fn(),
    confirmAskCoin: vi.fn(() => Promise.resolve()),
    confirmAskPublication: vi.fn(),
    validateBidPsbt: vi.fn(),
    signSilently: vi.fn(),
    signBidInputs: vi.fn(),
    broadcast: vi.fn(),
    postBid: vi.fn(),
    publishAsk: vi.fn(),
  } satisfies Cat21RpcDeps;
}

const MINT: Cat21MintIntent = { recipient: OTHER_ADDR, feeRate: 5 };
/** The view context the route passes for these intents on mainnet, before any rune link resolves. */
const PICKER_CONTEXT: FundingViewContext = {
  feeRate: 5,
  linkFor: (kind, ref) => defaultCoinLink(kind, ref),
  topology: 'separate-payment-address',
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

  it('transfer and buy: an unresolvable cat previews not-applicable, leaving the typed denial to the service', async () => {
    // The service resolves the same cat before any funding and refuses with
    // cat-utxo-resolve-failed ("This cat could not be loaded."), so no coin can
    // be spent; the preview must not hold the CTA behind a scan-failure message.
    // A transfer or buy that fell through to the mint simulate would preview
    // `ready` here instead.
    for (const intent of [TRANSFER, BUY]) {
      const d = previewDeps([coin('c', 100_000)], undefined, () => {
        throw new Error('cat-data-not-loaded');
      });
      expect(await simulateFundingPreview(intent, d, null)).toEqual({ status: 'not-applicable' });
      expect(d.resolveCatUtxo).toHaveBeenCalledWith(CAT_ID);
    }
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
            }),
        },
      };
      const state = await simulateFundingPreview(intent, d, null);
      if (intent === BUY) {
        // The buyer's bid stays strict: no confirmation lifts it.
        expect(state).toEqual({ status: 'error' });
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
              `I know that Inscription ${normalizeInscriptionId(`${'d3'.repeat(32)}i0`)} goes to the recipient (${TRANSFER.recipient}).`
            ),
          ],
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
        amountLabel: '30\u00A0000\u00A0sat',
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
        amountLabel: '100\u00A0000\u00A0sat',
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
    expect(picker?.listLine).toMatch(/^No plain coin covers this\. Pick one of the coins below/u);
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

  it('autonomous transfer is not-applicable even when called directly', async () => {
    const state = await simulateFundingPreview(
      { ...TRANSFER, mode: 'autonomous' },
      previewDeps([coin('c', 100_000)]),
      null
    );
    expect(state).toEqual({ status: 'not-applicable' });
  });
});

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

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

describe('useCat21FundingPreview', () => {
  it('holds a transfer preview at loading while the cat loads, then previews it once the cat lands', async () => {
    let catLoaded = false;
    const deps = previewDeps([coin('c', 100_000)], undefined, () => {
      if (!catLoaded) throw new Error('cat-data-not-loaded');
      return CAT_UTXO;
    });
    const { result, rerender } = renderHook(
      ({ catLoading }) =>
        useCat21FundingPreview(TRANSFER, deps, false, catLoading, null, '', false, 'repeat', []),
      { wrapper: wrapper(), initialProps: { catLoading: true } }
    );
    expect(result.current).toEqual({ status: 'loading' });

    catLoaded = true;
    rerender({ catLoading: false });
    await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
    expect(deps.resolveCatUtxo).toHaveBeenCalledTimes(1);
  });

  it('holds a mint preview at loading while the funding UTXOs load, then previews the funded wallet', async () => {
    // While the UTXO query loads, the spendable set reads empty. The stub reads
    // this array at call time, so pushing the coin is the query landing; a
    // preview that ran before it would have cached `insufficient`.
    const coins: CoreFundingUtxo[] = [];
    const deps = previewDeps(coins);
    const { result, rerender } = renderHook(
      ({ fundingLoading }) =>
        useCat21FundingPreview(MINT, deps, fundingLoading, false, null, '', false, 'repeat', []),
      { wrapper: wrapper(), initialProps: { fundingLoading: true } }
    );
    expect(result.current).toEqual({ status: 'loading' });

    coins.push(coin('c', 100_000));
    rerender({ fundingLoading: false });
    await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
  });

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
          false,
          'repeat',
          []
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
        ({ setKey }) =>
          useCat21FundingPreview(MINT, deps, false, false, null, setKey, false, 'repeat', []),
        { wrapper: wrapper(), initialProps: { setKey: fundingSetKey(coins) } }
      );
      await waitFor(() => expect(result.current.status).toBe('insufficient'), UNTIL_SIMULATED);

      coins.push(coin('c', 100_000));
      rerender({ setKey: fundingSetKey(coins) });
      await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
    },
    TWO_SIMULATIONS_MS
  );

  it('reports an error when the fresh read of the coin set failed', () => {
    const deps = previewDeps([coin('c', 100_000)]);
    const { result } = renderHook(
      () => useCat21FundingPreview(MINT, deps, false, false, null, '', true, 'repeat', []),
      { wrapper: wrapper() }
    );
    expect(result.current).toEqual({ status: 'coins-not-read', readsAgain: true });
  });

  it('reports the coins as not read at the first failed try, while it still tries again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const read = vi.fn<() => Promise<CoreFundingUtxo[]>>().mockResolvedValue([]);
    const deps = { ...previewDeps([]), spendableUtxos: read };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: 1, retryDelay: 5_000 } },
    });
    const { result, unmount } = renderHook(
      () => useCat21FundingPreview(MINT, deps, false, false, null, '', false, 'repeat', []),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      }
    );
    try {
      await waitFor(() => expect(result.current.status).toBe('insufficient'), UNTIL_SIMULATED);
      read.mockRejectedValue(new Error('funding-read-failed: HTTP 503'));
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(result.current).toEqual({ status: 'coins-not-read', readsAgain: true });
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it('stays at coins not read while the next read runs, until it answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const read = vi.fn<() => Promise<CoreFundingUtxo[]>>().mockResolvedValue([]);
    const deps = { ...previewDeps([]), spendableUtxos: read };
    const { result, unmount } = renderHook(
      () => useCat21FundingPreview(MINT, deps, false, false, null, '', false, 'repeat', []),
      { wrapper: wrapper() }
    );
    try {
      await waitFor(() => expect(result.current.status).toBe('insufficient'), UNTIL_SIMULATED);
      read.mockRejectedValue(new Error('funding-read-failed: HTTP 503'));
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(result.current).toEqual({ status: 'coins-not-read', readsAgain: true });
      read.mockReset().mockReturnValue(new Promise(() => undefined));
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(read).toHaveBeenCalledTimes(1);
      expect(result.current).toEqual({ status: 'coins-not-read', readsAgain: true });
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it('reads again after 30 seconds, not before, when the preview could not be prepared', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const coins = vi
      .fn<() => Promise<CoreFundingUtxo[]>>()
      .mockRejectedValue(new CatUtxoRefusedError('cat', UNKNOWN_CONTENT));
    const deps = { ...previewDeps([]), spendableUtxos: coins };
    const { result, unmount } = renderHook(
      () => useCat21FundingPreview(MINT, deps, false, false, null, '', false, 'repeat', []),
      { wrapper: wrapper() }
    );
    try {
      await waitFor(() => expect(result.current).toEqual({ status: 'error' }), UNTIL_SIMULATED);
      const reads = coins.mock.calls.length;
      coins.mockResolvedValue([coin('c', 100_000)]);
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(coins).toHaveBeenCalledTimes(reads);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it.each([
    { action: 'mint', intent: MINT },
    { action: 'transfer', intent: TRANSFER },
  ])(
    'the coin that pays a $action, its scan ended by our own time limit, is read again only when asked to',
    async ({ intent }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
      const classify = vi.fn((outpoint: string) =>
        readContentWithinLimit<UtxoClassification>('scan', outpoint, () =>
          Promise.reject(new Error('aborted'))
        )
      );
      const funding = coin('c', 100_000);
      const deps = previewDeps([funding], classify);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { result, unmount } = renderHook(
        () => useCat21FundingPreview(intent, deps, false, false, null, '', false, 'repeat', []),
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={client}>{children}</QueryClientProvider>
          ),
        }
      );
      try {
        await waitFor(
          () => expect(result.current).toMatchObject({ cause: 'unknown-content' }),
          UNTIL_SIMULATED
        );
        const scans = classify.mock.calls.length;
        await act(() => vi.advanceTimersByTimeAsync(90_000));
        expect(classify).toHaveBeenCalledTimes(scans);
        // "Check again".
        timeout.mockRestore();
        classify.mockResolvedValue('clean');
        await act(() => client.resetQueries({ queryKey: ['cat21-funding-preview'] }));
        await waitFor(() => expect(result.current.status).toBe('ready'), UNTIL_SIMULATED);
      } finally {
        unmount();
        vi.useRealTimers();
        timeout.mockRestore();
        await readContentWithinLimit('scan', outpointOf(funding), () => Promise.resolve());
      }
    }
  );

  it('a coin with named assets that waits for a pick is not read again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const base = previewDeps([coin('c', 100_000)]);
    const coins = vi.fn(base.spendableUtxos);
    const deps = {
      ...base,
      // One address for everything: a coin with assets is never offered on its own.
      getAccountContext: () => ({ ...ctx(), ordinalsAddress: PAYMENT_ADDR }),
      classifyOutpoint: () => Promise.resolve(NAMED),
      spendableUtxos: coins,
    };
    const { result, unmount } = renderHook(
      () => useCat21FundingPreview(MINT, deps, false, false, null, '', false, 'repeat', []),
      { wrapper: wrapper() }
    );
    try {
      await waitFor(
        () =>
          expect(result.current).toMatchObject({
            status: 'expert-required',
            cause: 'named-assets',
          }),
        UNTIL_SIMULATED
      );
      const reads = coins.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(90_000));
      expect(coins).toHaveBeenCalledTimes(reads);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it.each([
    // The cat's own coin of a transfer, and the coin a mint's new cat lands on.
    { action: 'transfer', intent: TRANSFER },
    { action: 'mint', intent: MINT },
  ])(
    'a $action that asks to confirm a coin nobody could check reads it again',
    async ({ intent }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const classify = vi.fn(() => Promise.resolve<UtxoClassification>(NAMED));
      const base = previewDeps([coin('c', 100_000)], classify);
      const inspect = vi
        .fn(base.catUtxoContent.inspectCatUtxo)
        .mockRejectedValue(new Error('ord: HTTP 503'));
      const deps = { ...base, catUtxoContent: { inspectCatUtxo: inspect } };
      function requestsOf(state: FundingPreviewState) {
        if (!('picker' in state)) return null;
        return [state.assetConsentRequest, ...(state.mintLanding?.requests ?? [])].filter(Boolean);
      }
      const { result, unmount } = renderHook(
        () => useCat21FundingPreview(intent, deps, false, false, null, '', false, 'repeat', []),
        { wrapper: wrapper() }
      );
      try {
        await waitFor(() => expect(requestsOf(result.current)).toHaveLength(1), UNTIL_SIMULATED);
        inspect.mockImplementation(base.catUtxoContent.inspectCatUtxo);
        classify.mockResolvedValue('clean');
        await act(() => vi.advanceTimersByTimeAsync(30_000));
        await waitFor(() => expect(requestsOf(result.current)).toEqual([]), UNTIL_SIMULATED);
      } finally {
        unmount();
        vi.useRealTimers();
      }
    }
  );

  it('a preview that fails for another reason is not told as a failed read', async () => {
    const deps = {
      ...previewDeps([]),
      spendableUtxos: () => Promise.reject(new Error('unexpected')),
    };
    const { result } = renderHook(
      () => useCat21FundingPreview(MINT, deps, false, false, null, '', false, 'repeat', []),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current).toEqual({ status: 'error' }), UNTIL_SIMULATED);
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
