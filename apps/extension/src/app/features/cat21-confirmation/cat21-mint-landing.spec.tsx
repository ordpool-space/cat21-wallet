// @vitest-environment jsdom
import { useState } from 'react';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { isBefore } from '@tests/unit/document-order';
import {
  type AssetConsent,
  type CatUtxoAsset,
  type CatUtxoContentPort,
  type CoreFundingUtxo,
  NBSP,
  Network,
  type UtxoClassification,
  assetConsentRequest,
  getDummyKeypair,
  normalizeInscriptionId,
  parseCatId,
} from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { simulateFundingPreview } from '@app/pages/cat21-confirm/simulate-funding-preview';
import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';
import type { Cat21MintIntent } from '@background/cat21/types';

import { makeCat21ConfirmationCopy } from './cat21-confirmation-copy';
import { Cat21ConfirmationDialog } from './cat21-confirmation-dialog';
import { Cat21FundingNotice } from './cat21-funding-notice';
import {
  type FundingPreviewState,
  type MintLanding,
  describeFundingNotice,
  isApproveBlocked,
} from './cat21-funding-notice.model';
import {
  Cat21MintLanding,
  mintLandingConsents,
  mintLandingHoldsApprove,
  mintLandingOf,
} from './cat21-mint-landing';

/**
 * What a mint's new cat lands on, in the manual confirm dialog: the funding
 * coin's first sat. The preview is the real one (`simulateFundingPreview` over
 * the SDK's `simulateMint`), so the information lines, the requests, their
 * statements and tokens and the refusal's sentence are the SDK's own; the
 * dialog's funding area is composed as the confirm route composes it (the
 * funding notice for every kind but none, then `Cat21MintLanding`); its gate
 * and its submit error repeat the route's lines, which the architecture spec
 * pins on the route itself.
 */

const { dummyPublicKey } = getDummyKeypair(btc.NETWORK);
const accountKey = hex.decode('030000000000000000000000000000000000000000000000000000000000000003');

function addressOf(payment: { address?: string }): string {
  if (!payment.address) throw new Error('btc-signer returned no address');
  return payment.address;
}

const PAYMENT_ADDR = addressOf(btc.p2wpkh(accountKey, btc.NETWORK));
const ORDINALS_ADDR = addressOf(btc.p2tr(dummyPublicKey.slice(1), undefined, btc.NETWORK));
const OTHER_ADDR = addressOf(btc.p2wpkh(dummyPublicKey, btc.NETWORK));
const INSCRIPTION_ID = normalizeInscriptionId(`${'ab'.repeat(32)}i0`);
const CAT_ID = parseCatId('c1'.repeat(32));
const FUNDING: CoreFundingUtxo = { txid: 'aa'.repeat(32), vout: 0, value: 100_000 };
const FUNDING_OUTPOINT = `${FUNDING.txid}:${FUNDING.vout}`;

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
  },
} satisfies UtxoClassification;

const INSCRIPTION_ON_FIRST_SAT: CatUtxoAsset = {
  kind: 'inscription',
  inscriptionId: INSCRIPTION_ID,
  number: 7,
  satpoint: `${FUNDING_OUTPOINT}:0`,
  sat: null,
};

/** The index's answer for the funding coin: `assets` placed as given. */
function contentPort(assets: CatUtxoAsset[] | 'unreadable'): CatUtxoContentPort {
  return {
    inspectCatUtxo: () =>
      assets === 'unreadable'
        ? Promise.reject(new Error('ord answered HTTP 503'))
        : Promise.resolve({ indexed: true, assets, runeNames: [], runeBalances: null }),
  };
}

function previewDeps(assets: CatUtxoAsset[] | 'unreadable') {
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
    spendableUtxos: () => Promise.resolve([FUNDING]),
    classifyOutpoint: () => Promise.resolve(NAMED_INSCRIPTION),
    catUtxoContent: contentPort(assets),
    resolveCatUtxo: vi.fn(),
    signWithConfirmation: vi.fn(),
    confirmAskPublication: vi.fn(),
    validateBidPsbt: vi.fn(),
    signSilently: vi.fn(),
    signBidInputs: vi.fn(),
    broadcast: vi.fn(),
    postBid: vi.fn(),
    publishAsk: vi.fn(),
  } satisfies Cat21RpcDeps;
}

function mintTo(recipient: string): Cat21MintIntent {
  return { recipient, feeRate: 5 };
}

async function preview(recipient: string, assets: CatUtxoAsset[] | 'unreadable') {
  return simulateFundingPreview(mintTo(recipient), previewDeps(assets), null);
}

interface MintDialogProps {
  intent: Cat21MintIntent;
  state: FundingPreviewState;
  onApprove?(consents: AssetConsent[]): void;
  /** A refusal from an earlier click, as the route holds it. */
  submitError?: string | null;
}

/** The mint's confirm dialog as the route composes its funding area and gate. */
function MintDialog({
  intent,
  state,
  onApprove = () => undefined,
  submitError = null,
}: MintDialogProps) {
  const [consents, setConsents] = useState<AssetConsent[]>([]);
  const model = describeFundingNotice(state);
  const landing = mintLandingOf(state);
  const landingRequestOpen = mintLandingHoldsApprove(landing, consents);
  return (
    <Cat21ConfirmationDialog
      copy={makeCat21ConfirmationCopy(intent, null)}
      fundingNotice={
        <>
          {model.kind === 'none' ? null : (
            <Cat21FundingNotice
              model={model}
              context={{
                feeRate: 5,
                linkFor: () => null,
                topology: 'separate-payment-address',
              }}
              onChooseCoin={() => undefined}
            />
          )}
          {landing ? (
            <Cat21MintLanding landing={landing} consents={consents} onChange={setConsents} />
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

/** A request the SDK builds for a mint's funding coin, for `outpoint`. */
function fundingRequest(outpoint: string, text: string) {
  return assetConsentRequest({
    network: Network.Mainnet,
    action: 'mint',
    role: 'funding',
    outpoint,
    reason: 'funding-sat-unconfirmed',
    items: [
      {
        text,
        destination: {
          kind: 'recipient',
          vout: 0,
          script: `0014${'11'.repeat(20)}`,
          address: OTHER_ADDR,
        },
        carrying: 'cat',
      },
    ],
    unchecked: null,
    reinscription: null,
  });
}

afterEach(cleanup);

describe('the mint’s landing in the confirm dialog', () => {
  it('a landingInfo line shows as information before the CTA, with no box and Approve live', async () => {
    // The new cat goes to the wallet's own ordinals address, onto the sat of
    // the inscription: both stay the wallet's own.
    const state = await preview(ORDINALS_ADDR, [INSCRIPTION_ON_FIRST_SAT]);
    const landing = landingOrThrow(state);
    expect(landing.info.length).toBe(1);
    expect(landing.requests).toEqual([]);
    render(<MintDialog intent={mintTo(ORDINALS_ADDR)} state={state} />);
    const info = screen.getByTestId('cat21-mint-landing-info');
    expect(
      screen.getAllByTestId('cat21-mint-landing-info-line').map(node => node.textContent)
    ).toEqual(landing.info);
    expect(info.textContent).toContain(`Inscription ${INSCRIPTION_ID}`);
    // Information: not inside a warning or confirmation box, and no box of its own.
    expect(info.closest('[data-testid="cat21-mint-landing-consent"]')).toBeNull();
    expect(inNoticeBox(info)).toBe(false);
    expect(boxes()).toHaveLength(0);
    expect(isBefore(info, approve())).toBe(true);
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it('funding-sat-unconfirmed shows the SDK’s sentence and the box, before a held CTA', async () => {
    // The new cat goes to someone else, onto the sat of the wallet's inscription.
    const state = await preview(OTHER_ADDR, [INSCRIPTION_ON_FIRST_SAT]);
    const landing = landingOrThrow(state);
    expect(landing.requests).toHaveLength(1);
    expect(landing.message).toBe(
      `The coin paying for this mint carries Inscription ${INSCRIPTION_ID}${NBSP}on the sat the new cat goes onto. Confirm it below to use this coin.`
    );
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    const consent = screen.getByTestId('cat21-mint-landing-consent');
    const message = screen.getByTestId('cat21-mint-landing-message');
    expect(message.textContent).toBe(landing.message);
    // A neutral line directly above the boxes, not in a notice box.
    expect(message.nextElementSibling).toBe(screen.getAllByTestId('cat21-asset-consent')[0]);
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
    const state = await preview(OTHER_ADDR, [INSCRIPTION_ON_FIRST_SAT]);
    const refused = 'This action was refused: try again.';
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} submitError={refused} />);
    expect(screen.getByTestId('cat21-mint-landing-message')).toBeTruthy();
    expect(screen.queryByText(refused)).toBeNull();
    fireEvent.click(boxes()[0]);
    expect(screen.getByText(refused)).toBeTruthy();
  });

  it('ticking the box releases Approve, which passes the request’s token; unticking holds it again', async () => {
    const state = await preview(OTHER_ADDR, [INSCRIPTION_ON_FIRST_SAT]);
    const onApprove = vi.fn();
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} onApprove={onApprove} />);
    fireEvent.click(boxes()[0]);
    expect(approve().hasAttribute('disabled')).toBe(false);
    fireEvent.click(approve());
    expect(onApprove).toHaveBeenCalledWith([{ token: landingOrThrow(state).requests[0].token }]);
    fireEvent.click(boxes()[0]);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('Approve waits until every box is ticked: one box per request, each with its own statements', async () => {
    const base = landingOrThrow(await preview(OTHER_ADDR, [INSCRIPTION_ON_FIRST_SAT]));
    const second = fundingRequest(`${'bb'.repeat(32)}:1`, `Cat #12`);
    const state = { ...(await preview(OTHER_ADDR, [INSCRIPTION_ON_FIRST_SAT])) };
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
    const state = await preview(OTHER_ADDR, [INSCRIPTION_ON_FIRST_SAT]);
    if (!('picker' in state)) throw new Error('expected a finished preview');
    const view = render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    fireEvent.click(boxes()[0]);
    expect(approve().hasAttribute('disabled')).toBe(false);
    const changed: FundingPreviewState = {
      ...state,
      mintLanding: {
        ...landingOrThrow(state),
        requests: [fundingRequest(`${'cc'.repeat(32)}:0`, `Inscription ${INSCRIPTION_ID}`)],
      },
    };
    view.rerender(<MintDialog intent={mintTo(OTHER_ADDR)} state={changed} />);
    expect(boxes()[0]).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('a funding coin that could not be checked: one box, its statements as the SDK gives them', async () => {
    // Every statement is read from the SDK's request, never written here.
    const state = await preview(OTHER_ADDR, 'unreadable');
    const landing = landingOrThrow(state);
    expect(landing.requests).toHaveLength(1);
    expect(landing.requests[0].unchecked).not.toBeNull();
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(boxes()).toHaveLength(1);
    expect(
      screen.getAllByTestId('cat21-asset-consent-statement').map(node => node.textContent)
    ).toEqual(landing.requests[0].statements);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('a request that changes between the preview’s two runs holds Approve as a failed preview, with no sentence asking for a box', async () => {
    // The first run is refused for one inscription; by the second, another
    // sits on that sat, so the confirmation the second run carries is for a
    // request no box shows.
    const other: CatUtxoAsset = {
      ...INSCRIPTION_ON_FIRST_SAT,
      inscriptionId: normalizeInscriptionId(`${'cd'.repeat(32)}i0`),
    };
    let reads = 0;
    const deps = {
      ...previewDeps([INSCRIPTION_ON_FIRST_SAT]),
      catUtxoContent: {
        inspectCatUtxo: () => {
          reads += 1;
          return Promise.resolve({
            indexed: true,
            assets: [reads === 1 ? INSCRIPTION_ON_FIRST_SAT : other],
            runeNames: [],
            runeBalances: null,
          });
        },
      },
    };
    const state = await simulateFundingPreview(mintTo(OTHER_ADDR), deps, null);
    expect(state).toEqual({ status: 'error' });
    render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
    expect(screen.queryByTestId('cat21-mint-landing-message')).toBeNull();
    expect(screen.queryByText(/Confirm it below/u)).toBeNull();
    expect(boxes()).toHaveLength(0);
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  // A hard refusal still offers another coin: the coin list, or "Choose
  // another coin" back to it, with Approve held. ordpool-sdk 9feb5ec throws
  // this refusal from simulateMint with only { role, outpoint } in its
  // details, so the dialog has no candidates to list; the cases are written
  // against the SDK fix that keeps candidates and rows on every funding
  // refusal, and are built with that pin.
  it.todo(
    'a hard refusal shows the coin list (or "Choose another coin"), Approve held; removing the list or the action turns it red'
  );
  it.todo(
    'picking a clean coin after a hard refusal releases the normal flow: no refusal, Approve live'
  );

  it.each([
    [
      'a cat on the sat the new cat goes onto',
      [
        {
          kind: 'cat',
          catId: CAT_ID,
          number: 12,
          satpoint: `${FUNDING_OUTPOINT}:0`,
          sat: null,
        },
      ] satisfies CatUtxoAsset[],
      `The coin paying for this mint carries Cat #12${NBSP}on the sat the new cat goes onto, so it is not used.`,
    ],
    [
      'an asset without a position on the coin',
      [{ ...INSCRIPTION_ON_FIRST_SAT, satpoint: null }] satisfies CatUtxoAsset[],
      `The coin paying for this mint carries inscription ${INSCRIPTION_ID}${NBSP}without a position on it, so it is not used.`,
    ],
  ])(
    'a hard case (%s) shows the SDK’s sentence, no box, and holds Approve',
    async (_label, assets, sentence) => {
      const state = await preview(OTHER_ADDR, assets);
      expect(state).toEqual({ status: 'landing-refused', message: sentence });
      render(<MintDialog intent={mintTo(OTHER_ADDR)} state={state} />);
      expect(screen.getByTestId('cat21-funding-notice-unavailable').textContent).toContain(
        sentence
      );
      expect(boxes()).toHaveLength(0);
      expect(approve().hasAttribute('disabled')).toBe(true);
    }
  );
});
