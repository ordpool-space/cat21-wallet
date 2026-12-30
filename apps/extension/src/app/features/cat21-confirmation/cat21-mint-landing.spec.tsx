// @vitest-environment jsdom
import { useState } from 'react';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { isBefore } from '@tests/unit/document-order';
import { mainnetIndexes, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import {
  type AssetConsent,
  type AssetConsentItem,
  type CatUtxoAsset,
  type CatUtxoContentPort,
  type CoreFundingUtxo,
  type FundingPinContent,
  NBSP,
  Network,
  type RareSatOnCoin,
  type UtxoClassification,
  assetConsentRequest,
  getDummyKeypair,
  inspectCatUtxoViaOrd,
  keepNumbersOnOneLine,
  normalizeInscriptionId,
  parseCatId,
  previewMint,
  rareSatGroupInSentence,
} from 'ordpool-sdk/core';
import {
  catWithInscriptionAt1000CoinAnswers,
  inscribedAt0CoinAnswers,
  routesForCoinAnswers,
} from 'ordpool-sdk/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { classifyOutpointAt } from '@app/features/plain-send-coins/classify-coin';
import { simulateFundingPreview } from '@app/pages/cat21-confirm/simulate-funding-preview';
import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';
import type { Cat21MintIntent } from '@background/cat21/types';

import { makeCat21ConfirmationCopy } from './cat21-confirmation-copy';
import { Cat21ConfirmationDialog } from './cat21-confirmation-dialog';
import { Cat21FundingNotice } from './cat21-funding-notice';
import {
  type FundingPreviewState,
  type FundingViewContext,
  type MintLanding,
  describeFundingNotice,
  describeFundingPicker,
  fundingPreviewCoin,
  isApproveBlocked,
  isPreviewOpen,
} from './cat21-funding-notice.model';
import { Cat21FundingPicker } from './cat21-funding-picker';
import {
  Cat21MintLanding,
  mintLandingConsents,
  mintLandingHoldsApprove,
  mintLandingOf,
} from './cat21-mint-landing';

// The second a button waits is of no matter here.
vi.mock(
  '@app/features/shown-fee/use-deliberate-press',
  () => import('@tests/unit/approve-without-hold')
);

/**
 * What a mint's new cat lands on, in the manual confirm dialog: the funding
 * coin's first sat. The preview is the real one (`simulateFundingPreview` over
 * the SDK's `previewMint`), so the information lines, the requests, their
 * statements and tokens and the refusal's sentence are the SDK's own. The
 * coins are the SDK's recorded ones, read through `inspectCatUtxoViaOrd` over
 * the captured answers: an inscription on the first sat
 * (`inscribedAt0CoinAnswers`), a cat on the first sat with an inscription at
 * offset 1000 (`catWithInscriptionAt1000CoinAnswers`). A coin with an asset the
 * index cannot place has no recorded twin and is placed here. The dialog's
 * funding area is composed as the confirm route composes it (the funding
 * notice for every kind but none, `Cat21MintLanding`, the coin list); its gate
 * and its submit error repeat the route's lines, which the architecture spec
 * pins on the route itself.
 */

/**
 * `previewMint` runs as the SDK ships it; the wrapper only records what each
 * call returns, so a test reads the refusal object the preview itself got.
 */
vi.mock('ordpool-sdk/core', async importOriginal => {
  const actual = await importOriginal<typeof import('ordpool-sdk/core')>();
  return { ...actual, previewMint: vi.fn(actual.previewMint) };
});

const { dummyPublicKey } = getDummyKeypair(btc.NETWORK);
const accountKey = hex.decode('030000000000000000000000000000000000000000000000000000000000000003');

function addressOf(payment: { address?: string }): string {
  if (!payment.address) throw new Error('btc-signer returned no address');
  return payment.address;
}

const PAYMENT_ADDR = addressOf(btc.p2wpkh(accountKey, btc.NETWORK));
const ORDINALS_ADDR = addressOf(btc.p2tr(dummyPublicKey.slice(1), undefined, btc.NETWORK));
const OTHER_ADDR = addressOf(btc.p2wpkh(dummyPublicKey, btc.NETWORK));

/** The SDK's recorded coin: one ord inscription on its first sat. */
const RECORDED = inscribedAt0CoinAnswers();
const [RECORDED_TXID, RECORDED_VOUT] = RECORDED.outpoint.split(':');
const RECORDED_VALUE = RECORDED.ord.value;
if (typeof RECORDED_VALUE !== 'number') throw new Error('the recorded coin has no value');
const [RECORDED_INSCRIPTION] = Object.keys(RECORDED.ordInscriptions);
if (!RECORDED_INSCRIPTION) throw new Error('the recorded coin has no inscription');
const INSCRIPTION_ID = normalizeInscriptionId(RECORDED_INSCRIPTION);
const FUNDING: CoreFundingUtxo = {
  txid: RECORDED_TXID,
  vout: Number(RECORDED_VOUT),
  value: RECORDED_VALUE,
};
const FUNDING_OUTPOINT = RECORDED.outpoint;

/** The SDK's recorded cat coin: the cat on its first sat, an inscription at offset 1000. */
const CAT_RECORDED = catWithInscriptionAt1000CoinAnswers();
const [CAT_TXID, CAT_VOUT] = CAT_RECORDED.outpoint.split(':');
const CAT_VALUE = CAT_RECORDED.ord.value;
if (typeof CAT_VALUE !== 'number') throw new Error('the recorded cat coin has no value');
const [CAT_KEY] = Object.keys(CAT_RECORDED.cat21OrdInscriptions);
const CAT_NUMBER = CAT_KEY ? CAT_RECORDED.cat21OrdInscriptions[CAT_KEY].number : null;
if (!CAT_KEY || typeof CAT_NUMBER !== 'number') throw new Error('the recorded cat coin has no cat');
const CAT_ID = parseCatId(CAT_KEY.replace(/i0$/u, ''));
const [CAT_COIN_INSCRIPTION] = Object.keys(CAT_RECORDED.ordInscriptions);
const CAT_COIN: CoreFundingUtxo = { txid: CAT_TXID, vout: Number(CAT_VOUT), value: CAT_VALUE };
const CAT_COIN_OUTPOINT = CAT_RECORDED.outpoint;

/** A covering coin with an asset the index cannot place: no recorded twin. */
const PLACED_COIN: CoreFundingUtxo = { txid: 'cc'.repeat(32), vout: 0, value: 100_000 };
const PLACED_COIN_OUTPOINT = `${PLACED_COIN.txid}:${PLACED_COIN.vout}`;
const CLEAN_COIN: CoreFundingUtxo = { txid: 'dd'.repeat(32), vout: 0, value: 100_000 };
const CLEAN_COIN_OUTPOINT = `${CLEAN_COIN.txid}:${CLEAN_COIN.vout}`;

const ORD_BASE = 'https://ord.example';
const CAT21_ORD_BASE = 'https://cat21-ord.example';
const ESPLORA_BASE = 'https://electrs.example';

/** The scan's answer for the funding coin: it carries the named inscription. */
const NAMED_INSCRIPTION = {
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

/** The scan's answer for the cat coin: it carries the named cat. */
const NAMED_CAT = {
  verdict: 'has-assets',
  assets: {
    inscriptionIds: [CAT_COIN_INSCRIPTION],
    runeNames: [],
    catIds: [CAT_ID],
    cats: [{ catId: CAT_ID, number: CAT_NUMBER, sat: null }],
    catSat: null,
    rareSat: null,
    runeBalances: null,
    rareSats: [],
    incomplete: false,
    moreRareSats: false,
  },
} satisfies UtxoClassification;

/**
 * The SDK's reader over recorded coins: `inspectCatUtxoViaOrd` against the
 * captured ord and cat21-ord answers (`routesForCoinAnswers`).
 */
function recordedPort(...coins: ReturnType<typeof inscribedAt0CoinAnswers>[]): CatUtxoContentPort {
  const routes = Object.assign(
    {},
    ...coins.map(coin =>
      routesForCoinAnswers(coin, {
        ordApiUrl: ORD_BASE,
        cat21OrdApiUrl: CAT21_ORD_BASE,
        esploraApiUrl: ESPLORA_BASE,
      })
    )
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const body = routes[String(url)];
      return Promise.resolve(
        body === undefined
          ? new Response('not found', { status: 404 })
          : new Response(JSON.stringify(body), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
      );
    })
  );
  return {
    inspectCatUtxo: outpoint =>
      inspectCatUtxoViaOrd(outpoint, {
        ordApiUrl: ORD_BASE,
        cat21OrdApiUrl: CAT21_ORD_BASE,
        esploraApiUrl: ESPLORA_BASE,
        contentScan: { network: Network.Regtest, rarePalindromes: 'off' },
      }),
  };
}

/** The index's answer for a coin: `assets` placed as given, per outpoint; nothing elsewhere. */
function placedPort(placed: Record<string, CatUtxoAsset[] | 'unreadable'>): CatUtxoContentPort {
  return {
    inspectCatUtxo: outpoint => {
      const assets = placed[outpoint] ?? [];
      return assets === 'unreadable'
        ? Promise.reject(new Error('ord answered HTTP 503'))
        : Promise.resolve({
            indexed: true,
            spent: false,
            assets,
            runeNames: [],
            runeBalances: null,
            rareSats: [],
            moreRareSats: false,
          });
    },
  };
}

/** The funding coin alone: the recorded coin, the scan naming its inscription. */
function recordedDeps() {
  return previewDeps(recordedPort(RECORDED), [FUNDING], () => NAMED_INSCRIPTION);
}

function previewDeps(
  catUtxoContent: CatUtxoContentPort,
  coins: CoreFundingUtxo[],
  classify: (outpoint: string) => UtxoClassification
) {
  return {
    getAccountContext: () => ({
      paymentAddress: PAYMENT_ADDR,
      paymentPublicKey: hex.encode(accountKey),
      ordinalsAddress: ORDINALS_ADDR,
      ordinalsPublicKey: hex.encode(dummyPublicKey),
      network: 'mainnet',
    }),
    agentMode: { enabled: false },
    evaluateAgentPolicy: () => ({ allowed: true }),
    spendableUtxos: () => Promise.resolve(coins),
    classifyOutpoint: (outpoint: string) => Promise.resolve(classify(outpoint)),
    catUtxoContent,
    resolveCatUtxo: vi.fn(),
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

function mintTo(recipient: string): Cat21MintIntent {
  return { recipient, feeRate: 5 };
}

async function preview(recipient: string, deps: Cat21RpcDeps = recordedDeps()) {
  return simulateFundingPreview(mintTo(recipient), deps, null);
}

/** The recorded cat coin alone (a hard case: a cat on the landing sat). */
function catCoinDeps() {
  return previewDeps(recordedPort(CAT_RECORDED), [CAT_COIN], () => NAMED_CAT);
}

/** A coin with an inscription the index cannot place, alone (a hard case). */
function unplacedDeps() {
  return previewDeps(
    placedPort({
      [PLACED_COIN_OUTPOINT]: [
        {
          kind: 'inscription',
          inscriptionId: INSCRIPTION_ID,
          number: 7,
          satpoint: null,
          sat: null,
        },
      ],
    }),
    [PLACED_COIN],
    () => NAMED_INSCRIPTION
  );
}

/** The recorded cat coin and a clean coin; the scan names the cat. */
function twoCoinDeps() {
  return previewDeps(recordedPort(CAT_RECORDED), [CAT_COIN, CLEAN_COIN], outpoint =>
    outpoint === CAT_COIN_OUTPOINT ? NAMED_CAT : 'clean'
  );
}

/** The SDK's sentence for a confirmation whose request has changed (`asset-consent-stale`). */
const STALE_SENTENCE =
  'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.';

const CAT_LANDING_SENTENCE = `The coin paying for this mint carries Cat #${CAT_NUMBER}${NBSP}on the sat the new cat goes onto, so it is not used.`;

const PICKER_CONTEXT: FundingViewContext = {
  feeRate: 5,
  linkFor: () => null,
  topology: 'separate-payment-address',
  fiat: null,
};

/** The coin the person picks in the list, as the route takes it: from the preview's candidates. */
function candidateAt(
  state: FundingPreviewState,
  outpoint: string
): CoreFundingUtxo & FundingPinContent {
  const candidate =
    'picker' in state
      ? state.picker.candidates.find(c => `${c.txid}:${c.vout}` === outpoint)
      : undefined;
  if (!candidate) throw new Error(`no candidate ${outpoint} in a ${state.status} preview`);
  return candidate;
}

interface MintDialogProps {
  intent: Cat21MintIntent;
  state: FundingPreviewState;
  onApprove?(consents: AssetConsent[]): void;
  /** The person picked the coin at this outpoint in the list. */
  onPick?(outpoint: string): void;
  /** A refusal from an earlier click, as the route holds it. */
  submitError?: string | null;
}

/** The mint's confirm dialog as the route composes its funding area and gate. */
function MintDialog({
  intent,
  state,
  onApprove = () => undefined,
  onPick = () => undefined,
  submitError = null,
}: MintDialogProps) {
  const [consents, setConsents] = useState<AssetConsent[]>([]);
  const model = describeFundingNotice(state);
  const pickerModel = describeFundingPicker(state, PICKER_CONTEXT);
  const landing = mintLandingOf(state);
  const landingRequestOpen = mintLandingHoldsApprove(landing, consents);
  return (
    <Cat21ConfirmationDialog
      shown=""
      onOpenLimits={null}
      copy={makeCat21ConfirmationCopy(intent, null)}
      fundingNotice={
        <>
          {model.kind === 'none' ? null : (
            <Cat21FundingNotice
              model={model}
              limitReason={null}
              limitTitle={null}
              onTryAgain={null}
              context={PICKER_CONTEXT}
              onChooseCoin={() => undefined}
            />
          )}
          {landing ? (
            <Cat21MintLanding
              landing={landing}
              linkFor={PICKER_CONTEXT.linkFor}
              consents={consents}
              onChange={setConsents}
            />
          ) : null}
          {pickerModel ? (
            <Cat21FundingPicker
              model={pickerModel}
              open={pickerModel.mustChoose}
              onPick={onPick}
              onScan={() => undefined}
            />
          ) : null}
        </>
      }
      approveDisabled={isApproveBlocked(model) || landingRequestOpen}
      submitError={landingRequestOpen ? null : submitError}
      onApprove={() => onApprove(mintLandingConsents(landing, consents))}
      onReject={() => undefined}
    />
  );
}

function approve() {
  return screen.getByTestId('cat21-confirmation-approve');
}
/** The rows above the boxes: every inscription the statements shorten, with its whole id. */
function namedInFull() {
  return screen
    .queryAllByTestId('cat21-asset-consent-count-row')
    .map(({ textContent }) => textContent);
}
/** The whole id behind every name the statements shorten. */
function shortenedIdsOf({ requests }: Pick<ReturnType<typeof landingOrThrow>, 'requests'>) {
  return requests
    .flatMap(({ statementDetails }) => statementDetails)
    .flatMap(({ counts }) => counts)
    .flatMap(({ items }) => items.map(({ id }) => id));
}
function boxes() {
  return screen.queryAllByTestId('cat21-asset-consent-checkbox');
}
/** The class the notice boxes (the warning style) render with. */
const NOTICE_BOX_CLASS = 'bg-c_ink.background-secondary';

/** Whether `node` or a parent of it renders in a notice box. */
function inNoticeBox(node: Element): boolean {
  for (let at: Element | null = node; at; at = at.parentElement) {
    if (at.className.includes(NOTICE_BOX_CLASS)) return true;
  }
  return false;
}

function landingOrThrow(state: FundingPreviewState): MintLanding {
  const landing = mintLandingOf(state);
  if (!landing) throw new Error(`expected a mint landing, got ${state.status}`);
  return landing;
}

function infoTexts(landing: MintLanding): string[] {
  return landing.info.map(line => line.text);
}

/** A request the SDK builds for a mint's funding coin, for `outpoint`. */
function fundingRequest(outpoint: string, asset: Pick<AssetConsentItem, 'kind' | 'id' | 'text'>) {
  return assetConsentRequest({
    network: Network.Mainnet,
    action: 'mint',
    role: 'funding',
    outpoint,
    reason: 'funding-sat-unconfirmed',
    items: [
      {
        ...asset,
        link: null,
        destination: {
          kind: 'recipient',
          vout: 0,
          script: `0014${'11'.repeat(20)}`,
          address: OTHER_ADDR,
        },
        carrying: 'cat',
      },
    ],
    moreRareSats: null,
    unchecked: null,
    reinscription: null,
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the mint’s landing in the confirm dialog', () => {
  it('a landingInfo line shows as information before the CTA, with no box and Approve live', async () => {
    // The new cat goes to the wallet's own ordinals address, onto the sat of
    // the inscription: both stay the wallet's own.
    const state = await preview(ORDINALS_ADDR);
    const landing = landingOrThrow(state);
    expect(landing.info.length).toBe(1);
    expect(landing.requests).toEqual([]);
    render(<MintDialog intent={mintTo(ORDINALS_ADDR)} state={state} />);
    const info = screen.getByTestId('cat21-mint-landing-info');
    expect(
      screen.getAllByTestId('cat21-mint-landing-info-line').map(node => node.textContent)
    ).toEqual(infoTexts(landing));
    // The inscription in its short form, named once (the SDK's landingInfo).
    expect(infoTexts(landing)).toEqual([
      keepNumbersOnOneLine(
        'The new cat is minted on the sat of Inscription 192146ab…0c6da7i0. It is not lost: it stays yours and now also carries the new cat.'
      ),
    ]);
    expect(INSCRIPTION_ID).toMatch(/^192146ab.*0c6da7i0$/u);
    // Information: not inside a warning or confirmation box, and no box of its own.
    expect(info.closest('[data-testid="cat21-mint-landing-consent"]')).toBeNull();
    expect(inNoticeBox(info)).toBe(false);
    expect(boxes()).toHaveLength(0);
    expect(isBefore(info, approve())).toBe(true);
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it('funding-sat-unconfirmed shows the SDK’s sentence and the box, before a held CTA', async () => {
    // The new cat goes to someone else, onto the sat of the wallet's inscription.
    const state = await preview(OTHER_ADDR);
    const landing = landingOrThrow(state);
    expect(landing.requests).toHaveLength(1);
    expect(landing.message).toBe(
      `The coin paying for this mint carries Inscription${NBSP}192146ab…0c6da7i0${NBSP}on the sat the new cat goes onto. Confirm it below to use this coin.`
    );
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    const consent = screen.getByTestId('cat21-mint-landing-consent');
    const message = screen.getByTestId('cat21-mint-landing-message');
    expect(message.textContent).toBe(landing.message);
    // A neutral line directly above the whole id and the box, not in a notice box.
    const inFull = screen.getByTestId('cat21-asset-consent-count');
    expect(message.nextElementSibling).toBe(inFull);
    expect(inFull.nextElementSibling).toBe(screen.getAllByTestId('cat21-asset-consent')[0]);
    expect(namedInFull()).toEqual([`Inscription ${INSCRIPTION_ID}`]);
    expect(inNoticeBox(message)).toBe(false);
    expect(boxes()).toHaveLength(1);
    expect(boxes()[0]).toHaveProperty('checked', false);
    expect(
      screen.getAllByTestId('cat21-asset-consent-statement').map(node => node.textContent)
    ).toEqual(landing.requests[0].statements);
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(isBefore(consent, approve())).toBe(true);
  });

  it('while a request is open, the landing’s sentence is the only refusal shown', async () => {
    const state = await preview(OTHER_ADDR);
    const refused = 'This action was refused: try again.';
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} submitError={refused} />);
    expect(screen.getByTestId('cat21-mint-landing-message')).toBeTruthy();
    expect(screen.queryByText(refused)).toBeNull();
    fireEvent.click(boxes()[0]);
    expect(screen.getByText(refused)).toBeTruthy();
  });

  it('ticking the box releases Approve, which passes the request’s token; unticking holds it again', async () => {
    const state = await preview(OTHER_ADDR);
    const onApprove = vi.fn();
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} onApprove={onApprove} />);
    fireEvent.click(boxes()[0]);
    expect(approve().hasAttribute('disabled')).toBe(false);
    fireEvent.click(approve());
    expect(onApprove).toHaveBeenCalledWith([{ token: landingOrThrow(state).requests[0].token }]);
    fireEvent.click(boxes()[0]);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  // The SDK carries at most one request per mint (the coin the new cat lands
  // on), so no mint preview reaches two boxes; the second request is added here
  // to test the component, which renders one box per request.
  it('component test, a state no mint reaches: with two requests Approve waits until both boxes are ticked, each with its own statements', async () => {
    const base = landingOrThrow(await preview(OTHER_ADDR));
    const second = fundingRequest(`${'bb'.repeat(32)}:1`, {
      kind: 'cat',
      id: 'c1'.repeat(32),
      text: 'Cat #12',
    });
    const state = { ...(await preview(OTHER_ADDR)) };
    if (!('picker' in state)) throw new Error('expected a finished preview');
    const twoRequests: FundingPreviewState = {
      ...state,
      mintLanding: { ...base, requests: [...base.requests, second] },
    };
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={twoRequests} />);
    expect(boxes()).toHaveLength(2);
    expect(
      screen.getAllByTestId('cat21-asset-consent-statement').map(node => node.textContent)
    ).toEqual([...base.requests[0].statements, ...second.statements]);
    fireEvent.click(boxes()[0]);
    expect(approve().hasAttribute('disabled')).toBe(true);
    fireEvent.click(boxes()[1]);
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it('a request with a new token shows its box unticked again, and Approve held', async () => {
    const state = await preview(OTHER_ADDR);
    if (!('picker' in state)) throw new Error('expected a finished preview');
    const view = render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    fireEvent.click(boxes()[0]);
    expect(approve().hasAttribute('disabled')).toBe(false);
    const changed: FundingPreviewState = {
      ...state,
      mintLanding: {
        ...landingOrThrow(state),
        requests: [
          fundingRequest(`${'cc'.repeat(32)}:0`, {
            kind: 'inscription',
            id: INSCRIPTION_ID,
            text: `Inscription ${INSCRIPTION_ID}`,
          }),
        ],
      },
    };
    view.rerender(<MintDialog intent={mintTo(OTHER_ADDR)} state={changed} />);
    expect(boxes()[0]).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('a funding coin that could not be checked: one box, its statements as the SDK gives them', async () => {
    // Every statement is read from the SDK's request, never written here.
    const state = await preview(
      OTHER_ADDR,
      previewDeps(
        placedPort({ [FUNDING_OUTPOINT]: 'unreadable' }),
        [FUNDING],
        () => NAMED_INSCRIPTION
      )
    );
    const landing = landingOrThrow(state);
    expect(landing.requests).toHaveLength(1);
    expect(landing.requests[0].unchecked).not.toBeNull();
    // Each destination once: in the request, and in the statement it renders.
    const destinations = landing.requests[0].unchecked?.destinations ?? [];
    expect(destinations.length).toBeGreaterThan(0);
    const keys = destinations.map(d => `${d.kind}:${String(d.vout)}`);
    expect(new Set(keys).size).toBe(keys.length);
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(boxes()).toHaveLength(1);
    const rendered = screen
      .getAllByTestId('cat21-asset-consent-statement')
      .map(node => node.textContent ?? '');
    expect(rendered).toEqual(landing.requests[0].statements);
    const words: Record<string, string> = { recipient: 'the recipient', fee: 'the miner as fee' };
    for (const destination of destinations) {
      const phrase = words[destination.kind] ?? destination.address ?? '';
      expect(phrase.length).toBeGreaterThan(0);
      expect(rendered.join(' ').split(phrase).length - 1).toBe(1);
    }
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  /** An index answer for the funding coin carrying `assets` on its first sat. */
  function answering(...assets: CatUtxoAsset[]) {
    return Promise.resolve({
      indexed: true,
      spent: false,
      assets,
      runeNames: [],
      runeBalances: null,
      rareSats: [],
      moreRareSats: false,
    });
  }
  function inscriptionOnFirstSat(inscriptionId: string): CatUtxoAsset {
    return {
      kind: 'inscription',
      inscriptionId: normalizeInscriptionId(inscriptionId),
      number: 7,
      satpoint: `${FUNDING_OUTPOINT}:0`,
      sat: null,
    };
  }
  const SECOND_INSCRIPTION = normalizeInscriptionId(`${'cd'.repeat(32)}i0`);
  /** The scan's answer for the funding coin, naming the same inscription as the read. */
  function scanNaming(inscriptionId: string): UtxoClassification {
    return {
      ...NAMED_INSCRIPTION,
      assets: {
        ...NAMED_INSCRIPTION.assets,
        inscriptionIds: [normalizeInscriptionId(inscriptionId)],
      },
    };
  }

  it('a request that changes between the preview’s runs is read again: the SDK’s sentence and box for the request as it is now, Approve held until ticked', async () => {
    // The first read names one inscription; from the second read on, another
    // sits on that sat. The confirmation the preview gave itself for the first
    // matches nothing, so it reads the landing again: no person confirmed
    // anything, so no "changed after you confirmed it" is shown.
    let reads = 0;
    const deps = previewDeps(
      {
        inspectCatUtxo: () => {
          reads += 1;
          return answering(
            inscriptionOnFirstSat(reads === 1 ? INSCRIPTION_ID : SECOND_INSCRIPTION)
          );
        },
      },
      [FUNDING],
      () => scanNaming(reads === 0 ? INSCRIPTION_ID : SECOND_INSCRIPTION)
    );
    const state = await simulateFundingPreview(mintTo(OTHER_ADDR), deps, null);
    const landing = landingOrThrow(state);
    const sentence = `The coin paying for this mint carries Inscription cdcdcdcd…cdcdcdi0${NBSP}on the sat the new cat goes onto. Confirm it below to use this coin.`;
    expect(landing.message).toBe(sentence);
    expect(landing.requests.map(request => request.statements)).toEqual([
      [
        keepNumbersOnOneLine(
          `I know that Inscription cdcdcdcd…cdcdcdi0 goes to the recipient (${OTHER_ADDR}), together with the new cat on its sat.`
        ),
      ],
    ]);
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    // The text and the gate, each asserted on its own.
    expect(screen.getByTestId('cat21-mint-landing-message').textContent).toBe(sentence);
    expect(namedInFull()).toEqual([`Inscription ${SECOND_INSCRIPTION}`]);
    expect(screen.queryByText(STALE_SENTENCE)).toBeNull();
    expect(
      screen.getAllByTestId('cat21-asset-consent-statement').map(node => node.textContent)
    ).toEqual(landing.requests[0].statements);
    expect(boxes()).toHaveLength(1);
    expect(boxes()[0]).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
    // The preview priced the request as it is now: the coin is resolved and no
    // sentence of the wallet's own stands beside the SDK's.
    expect(fundingPreviewCoin(state)).toMatchObject({ txid: FUNDING.txid, vout: FUNDING.vout });
    expect(screen.queryByTestId('cat21-funding-notice-unavailable')).toBeNull();
    fireEvent.click(boxes()[0]);
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it('a request that keeps changing on every read is a failed preview: Approve held, no box', async () => {
    let reads = 0;
    function idOfRead(read: number) {
      return `${String(read % 10).repeat(64)}i0`;
    }
    const deps = previewDeps(
      {
        inspectCatUtxo: () => {
          reads += 1;
          return answering(inscriptionOnFirstSat(idOfRead(reads)));
        },
      },
      [FUNDING],
      () => scanNaming(idOfRead(reads + 1))
    );
    const state = await simulateFundingPreview(mintTo(OTHER_ADDR), deps, null);
    expect(state).toEqual({ status: 'error' });
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('a landing that turns into one no confirmation lifts between the runs shows that refusal: no box, Approve held, the coins listed', async () => {
    // The first read names an inscription (a box would lift it); the pricing
    // read finds a cat on that sat, which nothing lifts.
    let reads = 0;
    const deps = previewDeps(
      {
        inspectCatUtxo: () => {
          reads += 1;
          // Only the pricing read sees the cat: a later read would not, so
          // the refusal shown is the one that run met, not a later answer.
          return reads !== 2
            ? answering(inscriptionOnFirstSat(INSCRIPTION_ID))
            : answering({
                kind: 'cat',
                catId: CAT_ID,
                number: 9,
                satpoint: `${FUNDING_OUTPOINT}:0`,
                sat: null,
              });
        },
      },
      [FUNDING],
      () => NAMED_INSCRIPTION
    );
    const state = await simulateFundingPreview(mintTo(OTHER_ADDR), deps, null);
    const sentence = `The coin paying for this mint carries Cat #9${NBSP}on the sat the new cat goes onto, so it is not used.`;
    expect(landingOrThrow(state)).toMatchObject({ refusal: sentence, requests: [] });
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(screen.getByTestId('cat21-funding-notice-unavailable').textContent).toContain(sentence);
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(screen.getAllByTestId('cat21-funding-picker-row').length).toBeGreaterThan(0);
  });

  // A hard refusal still offers another coin: the coin list, with Approve
  // held. The SDK's previewMint returns the refusal beside a simulation that
  // keeps the recommendation and the rows (MintLanding.refusal).
  it('a hard refusal shows its sentence in the "Can’t fund this action" box, Approve held, and the coin list open', async () => {
    // The person picked the cat coin; the SDK refuses its first sat and keeps
    // the coins, so the list stays open with the clean coin in it.
    const deps = twoCoinDeps();
    const first = await simulateFundingPreview(mintTo(OTHER_ADDR), deps, null);
    const state = await simulateFundingPreview(
      mintTo(OTHER_ADDR),
      deps,
      candidateAt(first, CAT_COIN_OUTPOINT)
    );
    const sentence = CAT_LANDING_SENTENCE;
    expect(landingOrThrow(state).refusal).toBe(sentence);
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(screen.getByTestId('cat21-funding-notice-unavailable').textContent).toContain(sentence);
    const rows = screen.getAllByTestId('cat21-funding-picker-row');
    expect(rows.map(row => row.textContent).join(' ')).toContain(CLEAN_COIN.txid.slice(0, 8));
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('picking a clean coin after a hard refusal releases the normal flow: no refusal, Approve live', async () => {
    const deps = twoCoinDeps();
    const first = await simulateFundingPreview(mintTo(OTHER_ADDR), deps, null);
    const refused = await simulateFundingPreview(
      mintTo(OTHER_ADDR),
      deps,
      candidateAt(first, CAT_COIN_OUTPOINT)
    );
    const onPick = vi.fn();
    const view = render(<MintDialog intent={mintTo(OTHER_ADDR)} state={refused} onPick={onPick} />);
    const cleanRow = screen
      .getAllByTestId('cat21-funding-picker-row')
      .find(row => row.textContent?.includes(CLEAN_COIN.txid.slice(0, 8)));
    const pick = cleanRow?.querySelector('[data-testid="cat21-funding-picker-pick"]');
    if (!pick) throw new Error('expected a pick control on the clean coin');
    fireEvent.click(pick);
    expect(onPick).toHaveBeenCalledWith(CLEAN_COIN_OUTPOINT);
    // The route runs the preview again with the picked coin.
    const picked = await simulateFundingPreview(
      mintTo(OTHER_ADDR),
      deps,
      candidateAt(refused, CLEAN_COIN_OUTPOINT)
    );
    expect(landingOrThrow(picked).refusal).toBeNull();
    view.rerender(<MintDialog intent={mintTo(OTHER_ADDR)} state={picked} />);
    expect(screen.queryByTestId('cat21-funding-notice-unavailable')).toBeNull();
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it.each([
    ['a cat on the sat the new cat goes onto', catCoinDeps, CAT_LANDING_SENTENCE],
    [
      'an asset without a position on the coin',
      unplacedDeps,
      `The coin paying for this mint carries Inscription${NBSP}192146ab…0c6da7i0, which has no position on the coin, so it is not used.`,
    ],
  ])(
    'a hard case (%s) shows the SDK’s sentence, no box, holds Approve, and lists the coins',
    async (_label, deps, sentence) => {
      const state = await preview(OTHER_ADDR, deps());
      expect(landingOrThrow(state)).toMatchObject({ refusal: sentence, requests: [] });
      render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
      expect(screen.getByTestId('cat21-funding-notice-unavailable').textContent).toContain(
        sentence
      );
      expect(screen.getAllByTestId('cat21-funding-picker-row').length).toBeGreaterThan(0);
      expect(boxes()).toHaveLength(0);
      expect(approve().hasAttribute('disabled')).toBe(true);
    }
  );
});

describe('the mint’s landing on the SDK’s refusal codes', () => {
  it('an inscription the scan named on a coin whose sats could not be read: the SDK’s funding-sat-position-unknown sentence and its statement', async () => {
    const state = await preview(
      OTHER_ADDR,
      previewDeps(
        placedPort({ [FUNDING_OUTPOINT]: 'unreadable' }),
        [FUNDING],
        () => NAMED_INSCRIPTION
      )
    );
    const landing = landingOrThrow(state);
    const sentence = `The coin paying for this mint carries Inscription${NBSP}192146ab…0c6da7i0, but on which of its sats could not be checked. Confirm it below to use this coin.`;
    expect(landing.message).toBe(sentence);
    expect(landing.requests.map(request => request.statements)).toEqual([
      [
        keepNumbersOnOneLine(
          `I know that this coin carries Inscription 192146ab…0c6da7i0, but not on which of its sats, so the new cat may go onto it, and it goes to the recipient (${OTHER_ADDR}) and the miner as fee, where it is lost.`
        ),
      ],
    ]);
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(screen.getByTestId('cat21-mint-landing-message').textContent).toBe(sentence);
    expect(
      screen.getAllByTestId('cat21-asset-consent-statement').map(node => node.textContent)
    ).toEqual(landing.requests[0].statements);
    expect(namedInFull()).toEqual([`Inscription ${INSCRIPTION_ID}`]);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('a coin nobody could read, once the person picked it: the sentence above one box, Approve held until it is ticked', async () => {
    const deps = {
      ...previewDeps(placedPort({ [FUNDING_OUTPOINT]: 'unreadable' }), [FUNDING], () => 'clean'),
      classifyOutpoint: () => Promise.reject(new Error('ord answered HTTP 503')),
    };
    const first = await preview(OTHER_ADDR, deps);
    const state = await simulateFundingPreview(
      mintTo(OTHER_ADDR),
      deps,
      candidateAt(first, FUNDING_OUTPOINT)
    );
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(screen.getByTestId('cat21-mint-landing-message').textContent).toBe(
      'The coin paying for this mint could not be checked for what sits on the sat the new cat goes onto. Confirm it below to use this coin.'
    );
    expect(boxes()).toHaveLength(1);
    expect(isBefore(screen.getByTestId('cat21-mint-landing-message'), boxes()[0])).toBe(true);
    expect(approve().hasAttribute('disabled')).toBe(true);
    fireEvent.click(boxes()[0]);
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it('a coin that is spent already: its sentence, no box, Approve held', async () => {
    const port: CatUtxoContentPort = {
      inspectCatUtxo: () =>
        Promise.resolve({
          indexed: true,
          spent: true,
          assets: [],
          runeNames: [],
          runeBalances: null,
          rareSats: [],
          moreRareSats: false,
        }),
    };
    const state = await preview(
      OTHER_ADDR,
      previewDeps(port, [FUNDING], () => NAMED_INSCRIPTION)
    );
    const sentence = 'This coin has already been spent, so it is not used.';
    expect(landingOrThrow(state).refusal).toBe(sentence);
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(screen.getByTestId('cat21-funding-notice-unavailable').textContent).toContain(sentence);
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('a hard refusal marks the refused coin in the open list, and the recommended coin shows no badge', async () => {
    const state = await preview(OTHER_ADDR, catCoinDeps());
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    const row = screen
      .getAllByTestId('cat21-funding-picker-row')
      .find(node => node.getAttribute('data-outpoint') === CAT_COIN_OUTPOINT);
    if (!row) throw new Error('expected the refused coin in the list');
    const mark = row.querySelector('[data-testid="cat21-funding-picker-landing-refusal"]');
    expect(mark?.textContent).toBe(CAT_LANDING_SENTENCE);
    expect(mark?.getAttribute('data-kind')).toBe('hard');
    // The refused coin stays the recommendation for want of another, never as the best fit.
    expect(screen.queryAllByTestId('cat21-funding-picker-recommended')).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });
});

describe('a rare sat on the landing sat', () => {
  /** An inscription on the covering coin; the sentences shorten it to dddddddd…ddddddi0. */
  const DD_INSCRIPTION = normalizeInscriptionId(`${'dd'.repeat(32)}i0`);

  /** The scan's answer: the coin carries the dd inscription and nothing else. */
  const NAMED_DD = {
    verdict: 'has-assets',
    assets: { ...NAMED_INSCRIPTION.assets, inscriptionIds: [DD_INSCRIPTION] },
  } satisfies UtxoClassification;

  /** The scan's answer: the uncommon sat from block 9 at `offset`, and the inscriptions named. */
  function rareAt(offset: number, inscriptionIds: string[] = []): UtxoClassification {
    return {
      verdict: 'has-assets',
      assets: {
        inscriptionIds,
        runeNames: [],
        catIds: [],
        cats: [],
        catSat: null,
        rareSat: { sat: '450000000', block: 9, rarity: 'uncommon' },
        runeBalances: null,
        rareSats: [{ sat: '450000000', offset, block: 9, kind: 'uncommon' }],
        incomplete: false,
        moreRareSats: false,
      },
    };
  }

  /** The coin alone, the index placing `assets` on it, the scan answering `answer`. */
  function rareCoinDeps(answer: UtxoClassification, assets: CatUtxoAsset[] = []) {
    return previewDeps(placedPort({ [PLACED_COIN_OUTPOINT]: assets }), [PLACED_COIN], () => answer);
  }

  const DD_ON_FIRST_SAT: CatUtxoAsset = {
    kind: 'inscription',
    inscriptionId: DD_INSCRIPTION,
    number: 7,
    satpoint: `${PLACED_COIN_OUTPOINT}:0`,
    sat: null,
  };

  it('alone: one information line, the rare sat left out of the notice, Approve live', async () => {
    const state = await preview(ORDINALS_ADDR, rareCoinDeps(rareAt(0)));
    const landing = landingOrThrow(state);
    expect(infoTexts(landing)).toEqual([
      `The new cat is minted on the uncommon sat from block${NBSP}9. The rare sat is not lost: it stays yours and now carries the new cat.`,
    ]);
    expect(landing.requests).toEqual([]);
    expect(describeFundingNotice(state)).toEqual({ kind: 'none' });
    render(<MintDialog intent={mintTo(ORDINALS_ADDR)} state={state} />);
    expect(
      screen.getAllByTestId('cat21-mint-landing-info-line').map(node => node.textContent)
    ).toEqual(infoTexts(landing));
    expect(screen.queryAllByTestId('cat21-funding-notice')).toHaveLength(0);
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it('with an inscription: one shared information line, neither in the notice', async () => {
    const state = await preview(
      ORDINALS_ADDR,
      rareCoinDeps(rareAt(0, [DD_INSCRIPTION]), [DD_ON_FIRST_SAT])
    );
    const landing = landingOrThrow(state);
    expect(infoTexts(landing)).toEqual([
      `The new cat is minted on the sat of Inscription dddddddd…ddddddi0, which is also the uncommon sat from block${NBSP}9. Neither is lost: both stay yours, and the sat now also carries the new cat.`,
    ]);
    expect(describeFundingNotice(state)).toEqual({ kind: 'none' });
    render(<MintDialog intent={mintTo(ORDINALS_ADDR)} state={state} />);
    expect(
      screen.getAllByTestId('cat21-mint-landing-info-line').map(node => node.textContent)
    ).toEqual(infoTexts(landing));
    expect(screen.queryAllByTestId('cat21-funding-notice')).toHaveLength(0);
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it('to someone else: the statement names the rare sat and the recipient in full, a box', async () => {
    const state = await preview(OTHER_ADDR, rareCoinDeps(rareAt(0)));
    const landing = landingOrThrow(state);
    expect(landing.info).toEqual([]);
    expect(landing.requests.map(request => request.statements)).toEqual([
      [
        keepNumbersOnOneLine(
          `I know that the uncommon sat from block${NBSP}9 goes to the recipient (${OTHER_ADDR}), together with the new cat on its sat.`
        ),
      ],
    ]);
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(
      screen.getAllByTestId('cat21-asset-consent-statement').map(node => node.textContent)
    ).toEqual(landing.requests[0].statements);
    expect(boxes()).toHaveLength(1);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('a sat of two rare kinds on the landing sat, to someone else: one statement names it once, with both kinds', async () => {
    const rareSats: RareSatOnCoin[] = [
      { sat: '5000000005', offset: 0, block: 1, kind: 'paliblock' },
      { sat: '5000000005', offset: 0, block: 1, kind: 'palindrome-2d' },
    ];
    const twoKinds: UtxoClassification = {
      verdict: 'has-assets',
      assets: {
        inscriptionIds: [],
        runeNames: [],
        catIds: [],
        cats: [],
        catSat: null,
        rareSat: { sat: '5000000005', block: 1, rarity: 'paliblock' },
        runeBalances: null,
        rareSats,
        incomplete: false,
        moreRareSats: false,
      },
    };
    const state = await preview(OTHER_ADDR, rareCoinDeps(twoKinds));
    const landing = landingOrThrow(state);
    const sat = rareSatGroupInSentence(rareSats);
    expect(sat).toBe('the rare sat 5000000005 (Paliblock palindrome, 2D palindrome)');
    expect(landing.requests.map(request => request.statements)).toEqual([
      [
        keepNumbersOnOneLine(
          `I know that ${sat} goes to the recipient (${OTHER_ADDR}), together with the new cat on its sat.`
        ),
      ],
    ]);
  });

  it('a rare sat away from the landing sat stays in the notice', async () => {
    const state = await preview(ORDINALS_ADDR, rareCoinDeps(rareAt(2_000)));
    expect(landingOrThrow(state)).toMatchObject({ info: [], requests: [] });
    render(<MintDialog intent={mintTo(ORDINALS_ADDR)} state={state} />);
    expect(
      screen.getAllByTestId('cat21-funding-notice-asset').map(node => node.textContent)
    ).toEqual([expect.stringContaining(`sat from block${NBSP}9`)]);
    expect(screen.queryAllByTestId('cat21-mint-landing-info-line')).toHaveLength(0);
  });

  it('an inscription the index cannot find: the SDK’s funding-inscription-not-found sentence, no box, Approve held', async () => {
    const state = await preview(
      ORDINALS_ADDR,
      rareCoinDeps(NAMED_DD, [{ ...DD_ON_FIRST_SAT, satpoint: null, notFound: true }])
    );
    const landing = landingOrThrow(state);
    const sentence =
      'The coin paying for this mint carries Inscription dddddddd…ddddddi0, but the index cannot find it right now, so the coin is not used. Try again in a moment.';
    expect(landing.refusal).toBe(sentence);
    expect(isPreviewOpen(state)).toBe(true);
    expect(landing.requests).toEqual([]);
    render(<MintDialog intent={mintTo(ORDINALS_ADDR)} state={state} />);
    expect(screen.getByTestId('cat21-funding-notice-unavailable').textContent).toContain(sentence);
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });
});

describe('what leaves from elsewhere on the funding coin', () => {
  /** Cat #7 and an inscription the sentences shorten to dddddddd…ddddddi0. */
  const SEVEN_ID = parseCatId('77'.repeat(32));
  const DD_ID = normalizeInscriptionId(`${'dd'.repeat(32)}i0`);

  function catAt(offset: number): CatUtxoAsset {
    return {
      kind: 'cat',
      catId: SEVEN_ID,
      number: 7,
      satpoint: `${PLACED_COIN_OUTPOINT}:${offset}`,
      sat: null,
    };
  }
  function ddAt(offset: number): CatUtxoAsset {
    return {
      kind: 'inscription',
      inscriptionId: DD_ID,
      number: 9,
      satpoint: `${PLACED_COIN_OUTPOINT}:${offset}`,
      sat: null,
    };
  }

  /** The scan names what the index places; the coin is the only one in the pool. */
  function awayDeps(assets: CatUtxoAsset[]) {
    const answer: UtxoClassification = {
      verdict: 'has-assets',
      assets: {
        inscriptionIds: assets.flatMap(a => (a.kind === 'inscription' ? [a.inscriptionId] : [])),
        runeNames: [],
        catIds: assets.flatMap(a => (a.kind === 'cat' ? [a.catId] : [])),
        cats: assets.flatMap(a =>
          a.kind === 'cat' ? [{ catId: a.catId, number: a.number, sat: null }] : []
        ),
        catSat: null,
        rareSat: null,
        runeBalances: null,
        rareSats: [],
        incomplete: false,
        moreRareSats: false,
      },
    };
    return previewDeps(placedPort({ [PLACED_COIN_OUTPOINT]: assets }), [PLACED_COIN], () => answer);
  }

  // The coin is worth 100 000 sats: the new cat takes the first 546, the
  // change the next ones, and the fee the last, so a sat in the coin's last
  // hundred sats goes to the miner and one at 10 000 comes home as change.
  const IN_THE_FEE = 99_900;
  const IN_THE_CHANGE = 10_000;

  /** Twelve inscriptions, more than a sentence names, all on the sat at `offset`. */
  function twelveAt(offset: number): CatUtxoAsset[] {
    return Array.from({ length: 12 }, (_, position) => ({
      kind: 'inscription' as const,
      inscriptionId: normalizeInscriptionId(`${(position + 1).toString(16).padStart(64, 'e')}i0`),
      number: position,
      satpoint: `${PLACED_COIN_OUTPOINT}:${offset}`,
      sat: null,
    }));
  }
  function idsOf(assets: CatUtxoAsset[]) {
    return assets.map(asset => (asset.kind === 'inscription' ? asset.inscriptionId : asset.catId));
  }

  /** The coin once the person picked it: one with many assets is spent no other way. */
  async function pickedPreview(recipient: string, deps: Cat21RpcDeps) {
    const first = await preview(recipient, deps);
    return simulateFundingPreview(
      mintTo(recipient),
      deps,
      candidateAt(first, PLACED_COIN_OUTPOINT)
    );
  }

  it('twelve stay the wallet’s own on the landing sat: one line counts them, with the list under it', async () => {
    const twelve = twelveAt(0);
    const state = await pickedPreview(ORDINALS_ADDR, awayDeps(twelve));
    const landing = landingOrThrow(state);
    expect(landing.info.flatMap(line => line.counts.map(count => count.label))).toEqual([
      '12\u00A0inscriptions',
    ]);
    render(<MintDialog intent={mintTo(ORDINALS_ADDR)} state={state} />);
    expect(screen.getByTestId('cat21-mint-landing-info-count-label').textContent).toBe(
      '12\u00A0inscriptions'
    );
    expect(
      screen.getAllByTestId('cat21-mint-landing-info-count-row').map(row => row.textContent)
    ).toEqual(idsOf(twelve).map(id => `Inscription ${id}`));
    expect(boxes()).toHaveLength(0);
  });

  it('twelve leave with the new cat: the list stands above the one box', async () => {
    const twelve = twelveAt(0);
    const state = await pickedPreview(OTHER_ADDR, awayDeps(twelve));
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(
      screen.getAllByTestId('cat21-asset-consent-count-row').map(row => row.textContent)
    ).toEqual(idsOf(twelve).map(id => `Inscription ${id}`));
    expect(boxes()).toHaveLength(1);
    expect(isBefore(screen.getByTestId('cat21-asset-consent-count'), boxes()[0])).toBe(true);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('more rare sats than the scan lists, and some leave: no box, the sentence says so, Approve held', async () => {
    const answer: UtxoClassification = {
      verdict: 'has-assets',
      assets: {
        ...NAMED_INSCRIPTION.assets,
        inscriptionIds: [],
        rareSat: { sat: '450000000', block: 9, rarity: 'uncommon' },
        rareSats: [{ sat: '450000000', offset: IN_THE_CHANGE, block: 9, kind: 'uncommon' }],
        moreRareSats: true,
      },
    };
    const state = await pickedPreview(
      OTHER_ADDR,
      previewDeps(placedPort({}), [PLACED_COIN], () => answer)
    );
    const landing = landingOrThrow(state);
    expect(landing.requests).toEqual([]);
    expect(landing.refusal?.replaceAll(NBSP, ' ')).toBe(
      'The coin paying for this mint carries more than 1 rare sat, some of which can leave your wallet with this transaction. Pick another coin.'
    );
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('to the miner as fee: the SDK’s sentence above one box, Approve held until it is ticked, the cat left out of the notice', async () => {
    const state = await preview(ORDINALS_ADDR, awayDeps([catAt(IN_THE_FEE)]));
    const landing = landingOrThrow(state);
    const sentence =
      'The coin paying for this mint carries Cat #7, which leaves your wallet with this transaction. Confirm it below to use this coin.';
    expect(landing.message).toBe(sentence);
    expect(landing.requests.map(request => request.statements)).toEqual([
      [keepNumbersOnOneLine('I know that Cat #7 goes to the miner as fee and is lost.')],
    ]);
    render(<MintDialog intent={mintTo(ORDINALS_ADDR)} state={state} />);
    expect(screen.getByTestId('cat21-mint-landing-message').textContent).toBe(sentence);
    expect(
      screen.getAllByTestId('cat21-asset-consent-statement').map(node => node.textContent)
    ).toEqual([keepNumbersOnOneLine('I know that Cat #7 goes to the miner as fee and is lost.')]);
    expect(screen.queryAllByTestId('cat21-funding-notice-asset')).toHaveLength(0);
    expect(boxes()).toHaveLength(1);
    expect(approve().hasAttribute('disabled')).toBe(true);
    fireEvent.click(boxes()[0]);
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it('to the miner as fee: the refusal the preview reads from the SDK carries the code funding-assets-leave', async () => {
    const calls = vi.mocked(previewMint).mock.results.length;
    await preview(ORDINALS_ADDR, awayDeps([catAt(IN_THE_FEE)]));
    const [first] = vi.mocked(previewMint).mock.results.slice(calls);
    if (first?.type !== 'return') throw new Error('the preview did not run previewMint');
    const { refusal } = await first.value;
    expect(refusal?.code).toBe('funding-assets-leave');
  });

  it('to an address that is not the wallet’s: the box names it in full, and the list above it the inscription', async () => {
    // The tip output follows the new cat's 546 sats, so a sat just past them
    // goes to the tip address.
    const intent: Cat21MintIntent = {
      recipient: ORDINALS_ADDR,
      feeRate: 5,
      tip: { address: OTHER_ADDR, value: 1_000 },
    };
    const state = await simulateFundingPreview(intent, awayDeps([ddAt(646)]), null);
    const landing = landingOrThrow(state);
    expect(landing.message).toBe(
      'The coin paying for this mint carries Inscription dddddddd…ddddddi0, which leaves your wallet with this transaction. Confirm it below to use this coin.'
    );
    expect(landing.requests.map(request => request.statements)).toEqual([
      [
        keepNumbersOnOneLine(
          `I know that Inscription dddddddd…ddddddi0 goes to an address that is not yours (${OTHER_ADDR}).`
        ),
      ],
    ]);
    render(<MintDialog intent={intent} state={state} />);
    expect(
      screen.getAllByTestId('cat21-asset-consent-statement').map(node => node.textContent)
    ).toEqual(landing.requests[0].statements);
    expect(namedInFull()).toEqual([`Inscription ${DD_ID}`]);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('to the recipient from inside the new cat’s 546 sats: a box without "on its sat", Approve held', async () => {
    const state = await preview(OTHER_ADDR, awayDeps([ddAt(300)]));
    const landing = landingOrThrow(state);
    expect(landing.message).toBe(
      'The coin paying for this mint carries Inscription dddddddd…ddddddi0, which leaves your wallet with this transaction. Confirm it below to use this coin.'
    );
    expect(landing.requests.map(request => request.statements)).toEqual([
      [
        keepNumbersOnOneLine(
          `I know that Inscription dddddddd…ddddddi0 goes to the recipient (${OTHER_ADDR}).`
        ),
      ],
    ]);
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(boxes()).toHaveLength(1);
    expect(namedInFull()).toEqual([`Inscription ${DD_ID}`]);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('home as change: the notice names it, no box, Approve live', async () => {
    const state = await preview(ORDINALS_ADDR, awayDeps([ddAt(IN_THE_CHANGE)]));
    expect(mintLandingHoldsApprove(mintLandingOf(state), [])).toBe(false);
    render(<MintDialog intent={mintTo(ORDINALS_ADDR)} state={state} />);
    expect(boxes()).toHaveLength(0);
    expect(
      screen.getAllByTestId('cat21-funding-notice-asset').map(node => node.textContent)
    ).toEqual([expect.stringContaining('dddddddd…ddddddi0')]);
    // A mint traced every asset on the coin: what the notice still names comes back.
    expect(screen.getByTestId('cat21-funding-notice-sentence').textContent).toBe(
      'They leave the coin and come back to you, so they stay yours.'
    );
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it('two leave from elsewhere: one sentence names both, each its own statement', async () => {
    const state = await preview(
      ORDINALS_ADDR,
      awayDeps([catAt(IN_THE_FEE), ddAt(IN_THE_FEE + 50)])
    );
    const landing = landingOrThrow(state);
    expect(landing.message).toBe(
      `The coin paying for this mint carries Cat #7${NBSP}and Inscription dddddddd…ddddddi0, which leave your wallet with this transaction. Confirm them below to use this coin.`
    );
    expect(landing.requests.map(request => request.statements)).toEqual([
      [
        keepNumbersOnOneLine('I know that Cat #7 goes to the miner as fee and is lost.'),
        keepNumbersOnOneLine(
          'I know that Inscription dddddddd…ddddddi0 goes to the miner as fee and is lost.'
        ),
      ],
    ]);
    expect(shortenedIdsOf(landing)).toEqual([DD_ID]);
  });

  it('one on the landing sat and one from elsewhere: the sentence names the landing sat first', async () => {
    const state = await preview(OTHER_ADDR, awayDeps([ddAt(0), catAt(IN_THE_FEE)]));
    const landing = landingOrThrow(state);
    expect(landing.message).toBe(
      `The coin paying for this mint carries Inscription dddddddd…ddddddi0${NBSP}on the sat the new cat goes onto, and Cat #7, which leaves your wallet with this transaction. Confirm them below to use this coin.`
    );
    expect(landing.requests.map(request => request.statements)).toEqual([
      [
        keepNumbersOnOneLine(
          `I know that Inscription dddddddd…ddddddi0 goes to the recipient (${OTHER_ADDR}), together with the new cat on its sat.`
        ),
        keepNumbersOnOneLine('I know that Cat #7 goes to the miner as fee and is lost.'),
      ],
    ]);
    expect(shortenedIdsOf(landing)).toEqual([DD_ID]);
  });
});

describe('a coin that carries more rare sats than the scan lists', () => {
  const SEVEN_ID = parseCatId('77'.repeat(32));
  const AA_ID = normalizeInscriptionId(`${'aa'.repeat(32)}i0`);
  const UNREAD = 'This coin could not be read, so it cannot be moved safely. Try again.';
  const SOME_LEAVE =
    'some of which can leave your wallet with this transaction. Pick another coin.';

  const CAT_IN_THE_FEE: CatUtxoAsset = {
    kind: 'cat',
    catId: SEVEN_ID,
    number: 7,
    satpoint: `${PLACED_COIN_OUTPOINT}:99900`,
    sat: null,
  };
  const INSCRIPTION_ON_FIRST_SAT: CatUtxoAsset = {
    kind: 'inscription',
    inscriptionId: AA_ID,
    number: 9,
    satpoint: `${PLACED_COIN_OUTPOINT}:0`,
    sat: null,
  };
  /** As many as the scan lists, none of them on the first sat, where the new cat goes. */
  const LISTED: RareSatOnCoin[] = Array.from({ length: 1_000 }, (_, i) => ({
    sat: String((i + 2) * 5_000_000_000),
    offset: i + 1,
    block: i + 2,
    kind: 'uncommon',
  }));

  /** The scan read the coin to the end and names `assets`; of its rare sats it lists a part, or none. */
  function manyRareSats(assets: CatUtxoAsset[], rareSats = LISTED): UtxoClassification {
    return {
      verdict: 'has-assets',
      assets: {
        ...NAMED_INSCRIPTION.assets,
        inscriptionIds: assets.flatMap(a => (a.kind === 'inscription' ? [a.inscriptionId] : [])),
        catIds: assets.flatMap(a => (a.kind === 'cat' ? [a.catId] : [])),
        cats: assets.flatMap(a =>
          a.kind === 'cat' ? [{ catId: a.catId, number: a.number, sat: null }] : []
        ),
        rareSat: { sat: '10000000000', block: 2, rarity: 'uncommon' },
        rareSats,
        moreRareSats: rareSats.length > 0,
      },
    };
  }

  function manyRareSatsDeps(assets: CatUtxoAsset[], rareSats = LISTED) {
    return previewDeps(
      placedPort({ [PLACED_COIN_OUTPOINT]: assets }),
      [PLACED_COIN, CLEAN_COIN],
      outpoint => (outpoint === PLACED_COIN_OUTPOINT ? manyRareSats(assets, rareSats) : 'clean')
    );
  }

  /** The person picks the coin; it pays no other way. */
  async function pickedPreview(deps: Cat21RpcDeps, recipient = OTHER_ADDR) {
    const first = await preview(recipient, deps);
    return simulateFundingPreview(
      mintTo(recipient),
      deps,
      candidateAt(first, PLACED_COIN_OUTPOINT)
    );
  }

  /** What the coin's card says about confirming it. */
  function lineOnCard(outpoint: string) {
    const card = screen
      .getAllByTestId('cat21-funding-picker-row')
      .find(row => row.getAttribute('data-outpoint') === outpoint);
    if (!card) throw new Error(`no card for ${outpoint}`);
    const line = card.querySelector('[data-testid="cat21-funding-picker-landing-refusal"]');
    return line?.textContent ?? null;
  }

  const contents: [string, CatUtxoAsset[], string][] = [
    ['nothing else', [], ''],
    [
      'a cat that leaves',
      [CAT_IN_THE_FEE],
      'Cat #7, which leaves your wallet with this transaction, and ',
    ],
    [
      'an inscription on the sat of the new cat',
      [INSCRIPTION_ON_FIRST_SAT],
      'Inscription aaaaaaaa…aaaaaai0 on the sat the new cat goes onto, and ',
    ],
  ];
  it.each(
    contents.flatMap(([name, assets, carries]) => [
      {
        name,
        assets,
        carries,
        how: 'more than are listed',
        count: 'more than 1 000 rare sats',
        rareSats: LISTED,
      },
      { name, assets, carries, how: 'none is listed', count: 'rare sats', rareSats: [] },
    ])
  )(
    '$name, $how: told as it is, no box, Approve held, another coin to pick',
    async ({ assets, carries, count, rareSats }) => {
      const state = await pickedPreview(manyRareSatsDeps(assets, rareSats));
      const sentence = `The coin paying for this mint carries ${carries}${count}, ${SOME_LEAVE}`;
      expect(landingOrThrow(state).requests).toEqual([]);
      expect(isPreviewOpen(state)).toBe(false);
      render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
      const reason = screen.getByTestId('cat21-funding-notice-reason').textContent ?? '';
      expect(reason.replaceAll(NBSP, ' ')).toBe(sentence);
      expect(boxes()).toHaveLength(0);
      expect(approve().hasAttribute('disabled')).toBe(true);
      expect(lineOnCard(PLACED_COIN_OUTPOINT)).toBeNull();
      expect(document.body.textContent).not.toMatch(/below to use this coin|could not be read/u);
      expect(candidateAt(state, CLEAN_COIN_OUTPOINT).bucket).toBe('clean');
    }
  );

  it('to the wallet’s own address the same: the miner may still get some', async () => {
    const state = await pickedPreview(manyRareSatsDeps([]), ORDINALS_ADDR);
    expect(landingOrThrow(state).refusal?.replaceAll(NBSP, ' ')).toBe(
      `The coin paying for this mint carries more than 1 000 rare sats, ${SOME_LEAVE}`
    );
  });

  it.each([
    ['more than are listed', LISTED],
    ['none is listed', []],
  ])('alone in the wallet, before a pick, %s: its card asks for nothing', async (_, rareSats) => {
    const deps = {
      ...manyRareSatsDeps([], rareSats),
      spendableUtxos: () => Promise.resolve([PLACED_COIN]),
    };
    const state = await preview(OTHER_ADDR, deps);
    expect(candidateAt(state, PLACED_COIN_OUTPOINT)).toMatchObject({
      landingRefusal: { kind: 'confirm' },
    });
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(lineOnCard(PLACED_COIN_OUTPOINT)).toBeNull();
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it.each([
    ['more than are listed', LISTED],
    ['none is listed', []],
  ])('beside a picked coin that can be confirmed, %s: only that one asks', async (_, rareSats) => {
    const deps = previewDeps(recordedPort(RECORDED), [PLACED_COIN, FUNDING], outpoint =>
      outpoint === PLACED_COIN_OUTPOINT ? manyRareSats([], rareSats) : NAMED_INSCRIPTION
    );
    const first = await preview(OTHER_ADDR, deps);
    const picked = candidateAt(first, FUNDING_OUTPOINT);
    const state = await simulateFundingPreview(mintTo(OTHER_ADDR), deps, picked);
    expect(candidateAt(state, PLACED_COIN_OUTPOINT)).toMatchObject({
      landingRefusal: { kind: 'confirm' },
    });
    const rows = describeFundingPicker(state, PICKER_CONTEXT)?.rows ?? [];
    const lines = Object.fromEntries(
      rows.map(row => [row.card.outpoint, row.landingRefusal?.userMessage ?? null])
    );
    expect(lines).toEqual({
      [PLACED_COIN_OUTPOINT]: null,
      [FUNDING_OUTPOINT]: expect.stringMatching(/Confirm it below to use this coin\.$/u),
    });
  });

  it.each<[string, () => Cat21RpcDeps]>([
    [
      'the places of its assets could not be read',
      () =>
        previewDeps(placedPort({ [PLACED_COIN_OUTPOINT]: 'unreadable' }), [PLACED_COIN], () =>
          manyRareSats([INSCRIPTION_ON_FIRST_SAT])
        ),
    ],
    [
      'the scan failed, and the read names only a part',
      () => ({
        ...previewDeps(placedPort({}), [PLACED_COIN], () => 'clean'),
        classifyOutpoint: () => Promise.reject(new Error('ord answered HTTP 503')),
        catUtxoContent: {
          inspectCatUtxo: () =>
            Promise.resolve({
              indexed: false,
              spent: false,
              assets: [],
              runeNames: [],
              runeBalances: null,
              rareSats: LISTED,
              moreRareSats: true,
            }),
        },
      }),
    ],
  ])('%s: it reads as a coin that could not be read, no box', async (_name, deps) => {
    const state = await pickedPreview(deps());
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(screen.getByTestId('cat21-funding-notice-reason').textContent).toBe(UNREAD);
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(lineOnCard(PLACED_COIN_OUTPOINT)).toBeNull();
  });

  /** The wallet's own scan of a coin with the first sats of `count` blocks, behind a common one. */
  async function scannedPreview(count: number) {
    const common = 1_953_000_000_001_000;
    const satRanges: [number, number][] = [
      [common, common + 1],
      ...LISTED.concat({ sat: '5010000000000', offset: 1_001, block: 1_002, kind: 'uncommon' })
        .slice(0, count)
        .map(({ sat }): [number, number] => [Number(sat), Number(sat) + 1]),
      [common + 1, common + PLACED_COIN.value - count],
    ];
    const output = { address: PAYMENT_ADDR, indexed: true, runes: null, sat_ranges: satRanges };
    vi.stubGlobal(
      'fetch',
      ordOutputFetch({
        [PLACED_COIN_OUTPOINT]: {
          ord: { ...output, inscriptions: [], runes: {} },
          cat21Ord: { ...output, cats: [] },
        },
      })
    );
    return pickedPreview({
      ...previewDeps(placedPort({}), [PLACED_COIN], () => 'clean'),
      classifyOutpoint: outpoint => classifyOutpointAt(outpoint, mainnetIndexes),
    });
  }

  it('exactly 1 000 rare sats: all are listed, and one box releases Approve', async () => {
    const state = await scannedPreview(1_000);
    expect(candidateAt(state, PLACED_COIN_OUTPOINT).assets).toMatchObject({ moreRareSats: false });
    expect(landingOrThrow(state).refusal).toBeNull();
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(boxes()).toHaveLength(1);
    expect(approve().hasAttribute('disabled')).toBe(true);
    fireEvent.click(boxes()[0]);
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it('1 001 rare sats: more than are listed, no box, Approve held', async () => {
    const state = await scannedPreview(1_001);
    expect(candidateAt(state, PLACED_COIN_OUTPOINT).assets).toMatchObject({ moreRareSats: true });
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    const reason = screen.getByTestId('cat21-funding-notice-reason').textContent ?? '';
    expect(reason.replaceAll(NBSP, ' ')).toBe(
      `The coin paying for this mint carries more than 1 000 rare sats, ${SOME_LEAVE}`
    );
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });
});
