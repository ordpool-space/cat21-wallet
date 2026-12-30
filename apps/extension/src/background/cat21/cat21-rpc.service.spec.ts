import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { RawPSBTV0 } from '@scure/btc-signer/psbt';
import { SIGNED_TX } from '@tests/unit/signed-tx';
import {
  BroadcastNotSentError,
  BroadcastOutcomeUnknownError,
  type CatId,
  type CatUtxoAsset,
  type CatUtxoContent,
  type CatUtxoRefusalReason,
  CoinDetailsDifferError,
  KnownOrdinalWalletType,
  NBSP,
  Network,
  NoAnswerError,
  OrdHttpStatusError,
  type ToldSentence,
  type UtxoAssetDetail,
  type UtxoClassification,
  cat21OrdKeyOfCat,
  catUtxoAssetLabel,
  defaultCoinLink,
  getDummyKeypair,
  inspectCatUtxoViaOrd,
  keepNumbersOnOneLine,
  normalizeInscriptionId,
  parseCatId,
  previewMint,
  rareSatInSentence,
} from 'ordpool-sdk/core';
import * as sdk from 'ordpool-sdk/core';
import {
  catWithInscriptionAt1000CoinAnswers,
  inscribedAt0CoinAnswers,
  routesForCoinAnswers,
} from 'ordpool-sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { outcomeUnknownText } from '@shared/cat21/outcome-unknown';

import {
  consentHoldsApprove,
  describeCatUnit,
  readCatUnit,
  readConfirmableCatUnit,
} from '@app/features/cat21-confirmation/cat21-cat-unit.model';
import {
  clickRefusalView,
  humanizeCat21Error,
} from '@app/features/cat21-confirmation/cat21-error-copy';
import {
  type FundingPreviewState,
  fundingPreviewCoin,
} from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import { catFundingCoins } from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';
import { catUnitOutpoint } from '@app/pages/cat21-confirm/cat-unit-outpoint';
import {
  consentOutlookOf,
  currentTransferConsentKey,
} from '@app/pages/cat21-confirm/consent-outlook';
import type { DeclaredCat21Intent } from '@app/pages/cat21-confirm/declared-cat21-intent';
import { simulateFundingPreview } from '@app/pages/cat21-confirm/simulate-funding-preview';

import { resolveAcceptBid } from './accept-bid-resolver';
import { answerForAgent } from './answer-for-agent';
import type { Cat21BidValidation } from './builders/accept-bid-validator';
import { validateBidPsbtWithSdk } from './builders/validate-bid-psbt';
import { postCat21Result } from './cat21-result-bus';
import {
  BroadcastResult,
  Cat21AccountContext,
  Cat21RpcDeps,
  Cat21RpcService,
  SignedTx,
} from './cat21-rpc.service';
import type { Cat21Transport } from './mode-resolver';
import type {
  Cat21AcceptBidIntent,
  Cat21CreateAskIntent,
  Cat21Intent,
  Cat21MintIntent,
  Cat21PlaceBidIntent,
  Cat21RpcDenied,
  Cat21RpcResult,
  Cat21TransferIntent,
} from './types';

// The SDK as it is; one mint, or one preview of it, can be made to end with an error.
vi.mock('ordpool-sdk/core', async importOriginal => {
  const actual = await importOriginal<typeof import('ordpool-sdk/core')>();
  return {
    ...actual,
    executeMint: vi.fn(actual.executeMint),
    previewMint: vi.fn(actual.previewMint),
  };
});

// The SDK's well-known dummy keypair. The core's fee simulation
// dummy-signs with this exact key to measure vsize; these fixtures
// derive the account's payment/ordinals addresses + pubkeys from it so
// the core builders can construct valid inputs during the tests.
const { dummyPublicKey } = getDummyKeypair(btc.NETWORK);
const p2wpkhMainnet = btc.p2wpkh(dummyPublicKey, btc.NETWORK);

// A different valid mainnet P2WPKH for the account context, so the
// SDK gate's self-send check (recipient !== ownPaymentAddress) doesn't
// trip on the test fixture. Derived from a different fixed key so the
// address is distinct from the dummy-keypair recipient.
const accountKey = hex.decode('030000000000000000000000000000000000000000000000000000000000000003');
const p2wpkhAccount = btc.p2wpkh(accountKey, btc.NETWORK);
const ACCOUNT_PAYMENT_ADDR = p2wpkhAccount.address!;

// The buyer the SDK validator names on a valid bid (`buyerAddresses`).
const BID_BUYER = 'bid-buyer-address';

// Taproot ordinals (receive) address for the buy flow, where a bought
// cat lands. x-only key derived from the dummy keypair's 33-byte pubkey.
const p2trOrdinals = btc.p2tr(dummyPublicKey.slice(1), undefined, btc.NETWORK);
const ACCOUNT_ORDINALS_ADDR = p2trOrdinals.address!;

function defaultAccountCtx(): Cat21AccountContext {
  return {
    paymentAddress: ACCOUNT_PAYMENT_ADDR,
    // 33-byte compressed pubkey for ACCOUNT_PAYMENT_ADDR (p2wpkh of accountKey).
    paymentPublicKey: hex.encode(accountKey),
    ordinalsAddress: ACCOUNT_ORDINALS_ADDR,
    // dummy pubkey; the SDK x-only-strips it to match ACCOUNT_ORDINALS_ADDR.
    ordinalsPublicKey: hex.encode(dummyPublicKey),
    network: 'mainnet',
  };
}

function defaultUtxo() {
  return {
    txid: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    vout: 0,
    value: 50_000,
    scriptPubKey: p2wpkhMainnet.script,
  };
}

/** A cat id: the cat's mint txid. */
const VALID_CAT_ID = parseCatId('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');

function defaultCatUtxo() {
  return {
    txid: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
    vout: 0,
    value: 546,
    // The cat lives at the account's ordinals (taproot) address; the
    // transfer guard requires this; the SDK core derives input 0 from it.
    scriptPubKey: p2trOrdinals.script,
  };
}

function makeTransferIntent(overrides: Partial<Cat21TransferIntent> = {}): Cat21TransferIntent {
  return {
    catId: VALID_CAT_ID,
    recipient: p2wpkhMainnet.address!,
    feeRate: 5,
    ...overrides,
  };
}

function makeIntent(overrides: Partial<Cat21MintIntent> = {}): Cat21MintIntent {
  return {
    recipient: p2wpkhMainnet.address!,
    feeRate: 5,
    ...overrides,
  };
}

function makeBuyIntent(overrides: Partial<Cat21PlaceBidIntent> = {}): Cat21PlaceBidIntent {
  return {
    catId: VALID_CAT_ID,
    expectedCatIds: [VALID_CAT_ID],
    expectedInscriptionIds: [],
    catNumber: 42,
    bidSats: 21_000,
    // A valid mainnet address distinct from the buyer's own addresses.
    sellerPaymentAddress: p2wpkhMainnet.address!,
    feeRate: 5,
    ...overrides,
  };
}

interface SpyDeps extends Cat21RpcDeps {
  getAccountContext: ReturnType<typeof vi.fn> & Cat21RpcDeps['getAccountContext'];
  evaluateAgentPolicy: ReturnType<typeof vi.fn> & Cat21RpcDeps['evaluateAgentPolicy'];
  spendableUtxos: ReturnType<typeof vi.fn> & Cat21RpcDeps['spendableUtxos'];
  classifyOutpoint: ReturnType<typeof vi.fn> & Cat21RpcDeps['classifyOutpoint'];
  catUtxoContent: { inspectCatUtxo: ReturnType<typeof vi.fn> } & Cat21RpcDeps['catUtxoContent'];
  resolveCatUtxo: ReturnType<typeof vi.fn> & Cat21RpcDeps['resolveCatUtxo'];
  confirmAskPublication: ReturnType<typeof vi.fn> & Cat21RpcDeps['confirmAskPublication'];
  validateBidPsbt: ReturnType<typeof vi.fn> & Cat21RpcDeps['validateBidPsbt'];
  signWithConfirmation: ReturnType<typeof vi.fn> & Cat21RpcDeps['signWithConfirmation'];
  signSilently: ReturnType<typeof vi.fn> & Cat21RpcDeps['signSilently'];
  signBidInputs: ReturnType<typeof vi.fn> & Cat21RpcDeps['signBidInputs'];
  postBid: ReturnType<typeof vi.fn> & Cat21RpcDeps['postBid'];
  publishAsk: ReturnType<typeof vi.fn> & Cat21RpcDeps['publishAsk'];
  broadcast: ReturnType<typeof vi.fn> & Cat21RpcDeps['broadcast'];
}

/**
 * A coin carrying a NAMED inscription, in the object form the production port
 * (`classifyOutpointAt`, the SDK's `contentScanVerdictOf`) returns.
 */
const NAMED_ASSETS: UtxoClassification = {
  verdict: 'has-assets',
  assets: {
    inscriptionIds: [`${'ab'.repeat(32)}i0`],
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
};

/** The default funding coin's outpoint and value, with no notice content. */
const FUNDING_COIN = { txid: defaultUtxo().txid, vout: 0, value: 50_000 };

/** The named inscription NAMED_ASSETS reports, as the notice shows it. */
const ASKS_THE_OWNER =
  'This needs a confirmation by the person who owns the wallet, so nothing was signed. Do not send this again on your own. What has to be confirmed: ';
const ASKS_TO_READ_AGAIN =
  'The contents of a coin could not be read just now, so nothing was signed. Try the same request again later. If the coin still cannot be read then, stop: only the person who owns the wallet can decide. What they would have to confirm: ';
const ASKS_THE_OWNER_AGAIN =
  'What was confirmed has changed since, so nothing was signed. The person who owns the wallet has to confirm again: ';

/** A statement with the whole id where the window shortens it. */
function statementInFull({ text, counts }: ToldSentence): string {
  return counts
    .filter(({ items, complete }) => complete && items.length === 1)
    .reduce(
      (told, { label, items: [{ name }] }) => told.replace(label, keepNumbersOnOneLine(name)),
      text
    );
}
/** What `denial` asks to be confirmed, as an agent reads it: with plain spaces. */
function statementsForAgent({ consentFacts }: Pick<Cat21RpcDenied, 'consentFacts'>): string {
  if (!consentFacts) throw new Error('expected something to confirm');
  return consentFacts.requests
    .flatMap(({ statementDetails }) => statementDetails.map(statementInFull))
    .join(' ')
    .replaceAll(NBSP, ' ');
}

/** Block 9's first sat, as the SDK's read of a coin names it, 300 sats into the coin. */
const RARE_SAT = { sat: '45000000000', block: 9, kind: 'uncommon' as const, offset: 300 };

const NAMED_DETAIL = {
  inscriptionIds: [`${'ab'.repeat(32)}i0`],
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
 * The default funding coin pinned the way the confirm route pins it: the
 * preview's resolved coin WITH what the notice showed on it (bucket + named
 * assets). The SDK honours a pin only while the coin carries nothing beyond
 * that, so a bare outpoint of an asset coin would be refused.
 */
const ANNOTATED_ASSET_PIN = { ...FUNDING_COIN, bucket: 'assets' as const, assets: NAMED_DETAIL };

/**
 * Two clean covering coins. Auto-select takes SMALL_COIN (ord's smallest
 * covering coin); a test pinning LARGE_COIN can therefore only see it spent if
 * the pin actually reached the SDK.
 */
const SMALL_COIN = { txid: 'c'.repeat(64), vout: 0, value: 50_000 };
const LARGE_COIN = { txid: 'e'.repeat(64), vout: 0, value: 80_000 };

/** The txids of every input of a PSBT a signer received. */
function spentTxids(psbt: Uint8Array): string[] {
  const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true });
  const txids: string[] = [];
  for (let i = 0; i < tx.inputsLength; i++) {
    const { txid } = tx.getInput(i);
    if (txid) txids.push(hex.encode(txid));
  }
  return txids;
}

/** A ready preview that showed `FUNDING_COIN` as clean. */
function cleanPreview(): FundingPreviewState {
  return {
    status: 'ready',
    assets: null,
    fundingUtxo: { ...FUNDING_COIN, bucket: 'clean' },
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
      vsize: 200,
      feeSats: 1_000,
      changeSats: null,
      absorbedSubDustSats: null,
      catSats: null,
    },
  };
}

/** Runs one of the three funding actions with the coin the dialog pinned. */
function runFunded(
  service: Cat21RpcService,
  kind: 'mint' | 'transfer' | 'place_bid',
  pin: ReturnType<typeof fundingPreviewCoin>
): Promise<Cat21RpcResult> {
  const run = {
    mint: () => service.mint(makeIntent(), 'popup', pin),
    transfer: () => service.transfer(makeTransferIntent(), 'popup', pin),
    place_bid: () => service.placeBid(makeBuyIntent(), 'popup', pin),
  };
  return run[kind]();
}

/**
 * A cat UTXO's content as `inspectCatUtxoViaOrd` returns it: the cat at
 * offset 0 of the read output, plus whatever `extra` assets sit on it.
 */
function catAt(outpoint: string, ...extra: CatUtxoAsset[]): CatUtxoContent {
  return {
    indexed: true,
    spent: false,
    assets: [
      { kind: 'cat', catId: VALID_CAT_ID, number: 42, satpoint: `${outpoint}:0`, sat: 5_000 },
      ...extra,
    ],
    runeNames: [],
    runeBalances: null,
    rareSats: [],
    moreRareSats: false,
  };
}

/** The port for a cat's coin that a confirmed or waiting transaction spends already. */
function spentCoinPort() {
  return {
    inspectCatUtxo: vi.fn((outpoint: string) =>
      Promise.resolve({ ...catAt(outpoint), spent: true })
    ),
  };
}

/** The action on a spent coin ends with its own sentence, and nothing was signed or sent. */
function expectSpentRefused(result: Cat21RpcResult, deps: SpyDeps, sentence: string) {
  expect(result).toMatchObject({
    ok: false,
    value: { reason: 'cat-utxo-refused', detail: sentence, catUtxoRefused: { reason: 'spent' } },
  });
  for (const spy of [
    deps.signWithConfirmation,
    deps.signSilently,
    deps.signBidInputs,
    deps.broadcast,
    deps.postBid,
    deps.publishAsk,
  ]) {
    expect(spy).toHaveBeenCalledTimes(0);
  }
}

/** A coin the index has read and on which it places nothing. */
const NOTHING_PLACED: CatUtxoContent = {
  indexed: true,
  spent: false,
  assets: [],
  runeNames: [],
  runeBalances: null,
  rareSats: [],
  moreRareSats: false,
};

/** A bonus cat minted onto the moved cat's sat (output 0, offset 0) by an nLockTime=21 transfer. */
const BONUS_CAT_ID = parseCatId('b2'.repeat(32));
/** An ord inscription on another sat of the cat UTXO. */
const OTHER_SAT_INSCRIPTION_ID = normalizeInscriptionId(`${'d3'.repeat(32)}i0`);

/** An id in the short form the SDK's sentences name it by: its first and last eight characters. */
function shortId(id: string): string {
  return `${id.slice(0, 8)}…${id.slice(-8)}`;
}

/** The id an asset is named by: a cat by its cat id, an ord inscription by its inscription id. */
function assetIdOf(asset: CatUtxoAsset): string {
  return asset.kind === 'cat' ? asset.catId : asset.inscriptionId;
}

function bonusCatOn(outpoint: string): CatUtxoAsset {
  return { kind: 'cat', catId: BONUS_CAT_ID, number: 4021, satpoint: `${outpoint}:0`, sat: 5_000 };
}

function inscriptionOnAnotherSat(outpoint: string): CatUtxoAsset {
  return {
    kind: 'inscription',
    inscriptionId: OTHER_SAT_INSCRIPTION_ID,
    number: 7,
    satpoint: `${outpoint}:330`,
    sat: 5_330,
  };
}

/**
 * The production port, `inspectCatUtxoViaOrd`, over a stubbed `fetch`: the
 * SDK reads `/output` from both indexes and `/inscription/<id>` for every cat
 * and inscription, and decides "same sat" itself. The answers follow the
 * shapes the SDK captured on its regtest stack (`cats-at-output.fixtures.ts`,
 * `utxo-content.fixtures.ts`: cat21-ord `d28bf2b8`, 2026-12-09), with the cats
 * and satpoints set for each case.
 */
const ORD_BASE = 'https://ord.example';
const CAT21_ORD_BASE = 'https://cat21-ord.example';
const ESPLORA_BASE = 'https://electrs.example';

interface ReadCat {
  catId: CatId;
  number: number;
  /** Offset of the cat's sat in the output (`<outpoint>:<offset>`). */
  offset: number;
}

interface ReadInscription {
  inscriptionId: string;
  number: number;
  /** Offset of the inscription's sat in the output (`<outpoint>:<offset>`). */
  offset: number;
}

interface Unread {
  server: string;
  /** Nothing but HTTP 503, or an index that has not reached the coin's block and lists nothing. */
  how: 'silent' | 'behind';
}

function ordReaderPort(cats: ReadCat[], inscriptions: ReadInscription[] = [], unread?: Unread) {
  return {
    inspectCatUtxo(outpoint: string) {
      const [txid, vout] = outpoint.split(':');
      const answers: Record<string, unknown> = {
        [`${ESPLORA_BASE}/tx/${txid}/outspend/${vout}`]: { spent: false },
        [`${CAT21_ORD_BASE}/output/${outpoint}`]: {
          address: ACCOUNT_ORDINALS_ADDR,
          confirmations: 1,
          indexed: true,
          cats: cats.map(c => cat21OrdKeyOfCat(c.catId)),
          outpoint,
          runes: null,
          sat_ranges: [[9997991540, 9997992086]],
          script_pubkey: hex.encode(p2trOrdinals.script),
          spent: false,
          transaction: txid,
          value: 546,
        },
        [`${ORD_BASE}/output/${outpoint}`]: {
          address: ACCOUNT_ORDINALS_ADDR,
          confirmations: 1,
          indexed: true,
          inscriptions: inscriptions.map(i => i.inscriptionId),
          outpoint,
          runes: {},
          sat_ranges: [[9997991540, 9997992086]],
          script_pubkey: hex.encode(p2trOrdinals.script),
          spent: false,
          transaction: txid,
          value: 546,
        },
      };
      for (const i of inscriptions) {
        answers[`${ORD_BASE}/inscription/${i.inscriptionId}`] = {
          id: i.inscriptionId,
          number: i.number,
          sat: 9997991540 + i.offset,
          satpoint: `${outpoint}:${i.offset}`,
          value: 546,
        };
      }
      for (const c of cats) {
        // cat21-ord keys a cat `<txid>i0` on the wire.
        const key = cat21OrdKeyOfCat(c.catId);
        answers[`${CAT21_ORD_BASE}/inscription/${key}`] = {
          id: key,
          number: c.number,
          sat: 9997991540 + c.offset,
          satpoint: `${outpoint}:${c.offset}`,
          value: 546,
        };
      }
      if (unread?.how === 'behind') {
        const url = `${unread.server}/output/${outpoint}`;
        const nothing =
          unread.server === ORD_BASE ? { inscriptions: [], runes: {} } : { cats: [], runes: null };
        answers[url] = { value: 546, spent: false, indexed: false, sat_ranges: null, ...nothing };
      }
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
          if (unread?.how === 'silent' && String(url).startsWith(unread.server))
            return Promise.resolve(new Response('busy', { status: 503 }));
          const body = answers[String(url)];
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
      return inspectCatUtxoViaOrd(outpoint, {
        ordApiUrl: ORD_BASE,
        cat21OrdApiUrl: CAT21_ORD_BASE,
        esploraApiUrl: ESPLORA_BASE,
        contentScan: { network: Network.Mainnet },
      });
    },
  };
}

/**
 * The production port over one of the SDK's recorded coins: `inspectCatUtxoViaOrd`
 * against the captured ord and cat21-ord answers (`routesForCoinAnswers`).
 * The captures come from the SDK's regtest stack, so the scan runs on regtest.
 */
function recordedCoinReader(coin: ReturnType<typeof inscribedAt0CoinAnswers>) {
  const routes = routesForCoinAnswers(coin, {
    ordApiUrl: ORD_BASE,
    cat21OrdApiUrl: CAT21_ORD_BASE,
    esploraApiUrl: ESPLORA_BASE,
  });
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
    inspectCatUtxo: vi.fn((outpoint: string) =>
      inspectCatUtxoViaOrd(outpoint, {
        ordApiUrl: ORD_BASE,
        cat21OrdApiUrl: CAT21_ORD_BASE,
        esploraApiUrl: ESPLORA_BASE,
        contentScan: { network: Network.Regtest, rarePalindromes: 'off' },
      })
    ),
  };
}

/** The one key of a recorded coin's answers by id; a coin without it is a broken fixture. */
function onlyKeyOf(answers: Record<string, unknown>, what: string): string {
  const [key, ...more] = Object.keys(answers);
  if (!key || more.length > 0) throw new Error(`expected one ${what} on the recorded coin`);
  return key;
}

/** Cat #2 on the coin's first sat, and the bonus cat #3 an nLockTime=21 move minted onto it. */
const CAT_AND_BONUS_CAT_ON_ONE_SAT: ReadCat[] = [
  { catId: VALID_CAT_ID, number: 2, offset: 0 },
  { catId: BONUS_CAT_ID, number: 3, offset: 0 },
];
/**
 * An inscription revealed with nLockTime=21 is an ord inscription AND a cat
 * on the same sat: ord inscription #7 and cat #2 on the coin's first sat.
 */
const LOCKTIME_21_INSCRIPTION: ReadInscription[] = [
  { inscriptionId: OTHER_SAT_INSCRIPTION_ID, number: 7, offset: 0 },
];

/** Cat #2 on the first sat and cat #4 on another sat of the same coin. */
const CATS_ON_TWO_SATS: ReadCat[] = [
  { catId: VALID_CAT_ID, number: 2, offset: 0 },
  { catId: BONUS_CAT_ID, number: 4, offset: 300 },
];

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeDeps(overrides: Partial<Cat21RpcDeps> = {}): SpyDeps {
  const signedTx: SignedTx = { hex: 'deadbeef', weight: 600 };
  const broadcastResult: BroadcastResult = { txid: 'tx-abc', channel: 'mempool' };
  const deps = {
    getAccountContext: vi.fn(() => defaultAccountCtx()),
    agentMode: { enabled: true },
    evaluateAgentPolicy: vi.fn(() => ({ allowed: true as const })),
    // One clean funding coin covering postage + fee. The core does its
    // own content-checked selection + two-pass fee over this list.
    spendableUtxos: vi.fn(() =>
      Promise.resolve([{ txid: defaultUtxo().txid, vout: 0, value: 50_000 }])
    ),
    classifyOutpoint: vi.fn(() => Promise.resolve('clean' as const)),
    // The cat UTXO carries only its cat, on the cat's sat; any other coin (a
    // funding coin a mint lands on) carries nothing the index places.
    catUtxoContent: {
      inspectCatUtxo: vi.fn((outpoint: string) =>
        Promise.resolve(
          outpoint.startsWith(`${defaultCatUtxo().txid}:`) ? catAt(outpoint) : NOTHING_PLACED
        )
      ),
    },
    resolveCatUtxo: vi.fn(() => defaultCatUtxo()),
    confirmAskPublication: vi.fn(() => Promise.resolve()),
    validateBidPsbt: vi.fn(
      (): Cat21BidValidation => ({
        ok: true,
        pricePaidSats: 100_000,
        postageSats: 546,
        sellerInputValueSats: 546,
        buyerAddresses: [BID_BUYER],
      })
    ),
    signWithConfirmation: vi.fn(() => Promise.resolve(signedTx)),
    signSilently: vi.fn(() => Promise.resolve(signedTx)),
    // Bid signer default: the SDK's createBid finalises the buyer
    // inputs into the ord-acceptable shape, so the signer must return a
    // parseable PSBT whose buyer input (1) is finalised under SIGHASH_ALL.
    // The account key here is a dummy (no real signing), so a
    // structurally-valid SIGHASH_ALL witness stands in; real buyer signing +
    // the exact finalised bytes are covered by the chain-e2e buy lanes.
    signBidInputs: vi.fn((psbt: Uint8Array) => {
      const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true });
      tx.updateInput(1, {
        finalScriptWitness: [new Uint8Array([0x30, 0x01]), new Uint8Array(33)],
      });
      return Promise.resolve(tx.toPSBT());
    }),
    postBid: vi.fn(() => Promise.resolve()),
    keptBid: () => null,
    publishAsk: vi.fn(() => Promise.resolve()),
    broadcast: vi.fn(() => Promise.resolve(broadcastResult)),
    ...overrides,
  };
  return deps as SpyDeps;
}

/** Names what the service and the SDK ask for once the transaction is signed, in order. */
function watchAfterSigning(deps: SpyDeps) {
  const fetched = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
  vi.stubGlobal('fetch', fetched);
  return () => {
    const spies = { ...deps, ...deps.catUtxoContent, fetch: fetched };
    const calls = Object.entries(spies)
      .flatMap(([name, spy]) =>
        vi.isMockFunction(spy)
          ? spy.mock.invocationCallOrder.map((order: number) => ({ name, order }))
          : []
      )
      .sort((a, b) => a.order - b.order)
      .map(({ name }) => name);
    return calls.slice(
      calls.findIndex(name => /^sign(WithConfirmation|Silently)$/u.test(name)) + 1
    );
  };
}

describe.each([
  ['in the dialog', 'manual', 'popup'],
  ['of an agent', 'autonomous', 'mcp-nmh'],
] as const)('nothing is asked between the signature and the sending %s', (_, mode, transport) => {
  it.each([
    ['of a mint', (service: Cat21RpcService) => service.mint(makeIntent({ mode }), transport)],
    [
      'of a transfer',
      (service: Cat21RpcService) => service.transfer(makeTransferIntent({ mode }), transport),
    ],
  ])('%s', async (_action, run) => {
    const deps = makeDeps();
    const askedAfterSigning = watchAfterSigning(deps);
    const result = await run(new Cat21RpcService(deps));
    expect(result.ok).toBe(true);
    expect(askedAfterSigning()).toEqual(['broadcast']);
  });
});

describe('Cat21RpcService.mint', () => {
  let deps: SpyDeps;
  let service: Cat21RpcService;

  beforeEach(() => {
    deps = makeDeps();
    service = new Cat21RpcService(deps);
  });

  describe('happy paths', () => {
    it('mints in manual mode through popup-confirm signer', async () => {
      const result = await service.mint(makeIntent(), 'popup');
      expect(result.ok).toBe(true);
      if (result.ok && result.value.kind === 'broadcast') {
        expect(result.value.txid).toBe('tx-abc');
        expect(result.value.channel).toBe('mempool');
      } else {
        throw new Error('expected broadcast success');
      }
      expect(deps.signWithConfirmation).toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('mints in autonomous mode through silent signer', async () => {
      const result = await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(true);
      expect(deps.signSilently).toHaveBeenCalled();
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it('tells the silent signer that a mint moves no cat', async () => {
      await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(deps.signSilently.mock.calls[0][2]).toEqual({ kind: 'no-cat' });
    });

    it('signs once, through the signer that books the spend before it signs', async () => {
      // The booking (postage + tip + fee, as own inputs minus change) is the
      // signer's: background-signer.spec.ts and the seam test in
      // background-agent-call.spec.ts pin its amount on the real code.
      await service.mint(makeIntent({ feeRate: 5 }), 'popup');
      expect(deps.signWithConfirmation).toHaveBeenCalledTimes(1);
      expect(deps.broadcast).toHaveBeenCalledTimes(1);
    });

    it('mints via content-checked core selection (spendableUtxos + clean scan)', async () => {
      const result = await service.mint(makeIntent(), 'popup');
      expect(result.ok).toBe(true);
      // The core selects over the wallet's spendable bucket (the legacy
      // size-heuristic pickFundingUtxo dep is gone entirely).
      expect(deps.spendableUtxos).toHaveBeenCalled();
    });
  });

  describe('caps bind manual mode too (no cap-free manual path)', () => {
    it('denies a MANUAL mint when a cap is exceeded, before any signing', async () => {
      // "A cap is a cap": a human-confirmed manual mint that trips a
      // configured cap is denied exactly like an autonomous one. agent mode
      // is OFF here, proving the caps do not depend on enabled.
      deps = makeDeps({
        agentMode: { enabled: false },
        evaluateAgentPolicy: vi.fn(() => ({
          allowed: false as const,
          reason: 'spend-above-action-cap',
          detail: '546 > 100',
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup'); // manual (mode omitted)
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('policy-denied');
        expect(result.value.detail).toContain('spend-above-action-cap');
      }
      // The cap fired before the signer / broadcaster were reached.
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.broadcast).not.toHaveBeenCalled();
    });
  });

  describe('autonomous rejections surface as typed RPC denials (no downgrade)', () => {
    it('returns "transport-not-trusted-for-autonomous" when caller declared autonomous from popup', async () => {
      const result = await service.mint(makeIntent({ mode: 'autonomous' }), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('transport-not-trusted-for-autonomous');
      // The popup-confirm signer must NOT have fired.
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('returns "agent-disabled" when caller declared autonomous but agent mode is off', async () => {
      deps = makeDeps({ agentMode: { enabled: false } });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('agent-disabled');
    });

    it('returns "policy-denied" with detail when policy gate denies', async () => {
      deps = makeDeps({
        evaluateAgentPolicy: vi.fn(() => ({
          allowed: false as const,
          reason: 'spend-above-action-cap',
          detail: '21000 > 10000',
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('policy-denied');
        expect(result.value.detail).toContain('spend-above-action-cap');
      }
    });

    it('does NOT fall through to the popup-confirmation path on autonomous rejection', async () => {
      const result = await service.mint(
        makeIntent({ mode: 'autonomous' }),
        'popup' // wrong transport for autonomous
      );
      expect(result.ok).toBe(false);
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });
  });

  describe('intent-invariant violations bubble up as typed denials', () => {
    it('returns "intent-invariant-violated" on bad recipient address', async () => {
      const result = await service.mint(makeIntent({ recipient: 'not-a-real-address' }), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toContain('recipient-not-a-bitcoin-address');
      }
    });

    it('returns "intent-invariant-violated" on non-positive feeRate', async () => {
      const result = await service.mint(makeIntent({ feeRate: 0 }), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toContain('fee-rate-not-positive');
      }
    });

    it('returns "intent-invariant-violated: funding-pick-failed" when nothing covers', async () => {
      deps = makeDeps({ spendableUtxos: vi.fn(() => Promise.resolve([])) });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toContain('funding-pick-failed');
      }
    });

    // Audit step 1.5: the agent gets the same funding answer as a person (the
    // topology is passed, so an asset coin is asset-notice) and the `'refuse'`
    // policy stops it before signing with its own typed reason. GATE and
    // JUSTIFICATION are separate tests.
    it('AUTONOMOUS gate: a named-asset-only coin is refused asset-spend-not-permitted, never signed', async () => {
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('asset-spend-not-permitted');
      expect(deps.signSilently).not.toHaveBeenCalled();
      expect(deps.broadcast).not.toHaveBeenCalled();
    });

    it('AUTONOMOUS justification: the refusal names the coin and its assets, as the notice would', async () => {
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh');
      if (result.ok) throw new Error('expected a denial');
      const facts = result.value.assetSpendNotPermitted;
      expect(facts?.coin.txid).toBe(FUNDING_COIN.txid);
      expect(facts?.coin.assets?.inscriptionIds).toEqual(NAMED_DETAIL.inscriptionIds);
      expect(facts?.recommendation.candidates.map(c => c.txid)).toContain(FUNDING_COIN.txid);
    });

    it('MANUAL: a BARE pin (outpoint only) of an asset coin is refused contents-changed, never signed', async () => {
      // The pin must carry what the notice showed. A bare outpoint says "shown
      // clean", so the SDK refuses a coin that carries assets rather than spend
      // something the notice never named; this is why the route pins the
      // annotated preview coin.
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup', FUNDING_COIN);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('funding-selection-changed');
        expect(result.value.fundingSelectionChanged?.droppedSelection.reason).toBe(
          'contents-changed'
        );
      }
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    // The seam between the dialog and the service: the dialog pins the coin a
    // ready preview showed, annotated clean (`fundingPreviewCoin`). If the coin
    // carries assets by the click, every funding action refuses it before
    // signing; the pin never lets an unshown asset be spent.
    it.each(['mint', 'transfer', 'place_bid'] as const)(
      "MANUAL %s: a ready preview's clean pin on a coin that now carries assets is refused, never signed",
      async kind => {
        const pin = fundingPreviewCoin(cleanPreview());
        expect(pin).toMatchObject({ txid: FUNDING_COIN.txid, bucket: 'clean' });
        deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
        service = new Cat21RpcService(deps);
        const result = await runFunded(service, kind, pin);
        expect(result).toMatchObject({
          ok: false,
          value: {
            reason: 'funding-selection-changed',
            fundingSelectionChanged: { droppedSelection: { reason: 'contents-changed' } },
          },
        });
        expect(deps.signWithConfirmation).not.toHaveBeenCalled();
        expect(deps.signBidInputs).not.toHaveBeenCalled();
      }
    );

    it.each(['mint', 'transfer', 'place_bid'] as const)(
      "MANUAL %s: a ready preview's clean pin on a coin whose check fails at the click is refused, never signed",
      async kind => {
        const pin = fundingPreviewCoin(cleanPreview());
        expect(pin).toMatchObject({ txid: FUNDING_COIN.txid, bucket: 'clean' });
        deps = makeDeps({
          classifyOutpoint: vi.fn(() => Promise.reject(new Error('ord answered HTTP 503'))),
        });
        service = new Cat21RpcService(deps);
        const result = await runFunded(service, kind, pin);
        expect(result).toMatchObject({
          ok: false,
          value: { reason: 'funding-selection-changed' },
        });
        // The coin that was shown is asked about, and no other coin stands in.
        expect(deps.classifyOutpoint).toHaveBeenCalledWith(
          `${FUNDING_COIN.txid}:${FUNDING_COIN.vout}`
        );
        expect(deps.signWithConfirmation).not.toHaveBeenCalled();
        expect(deps.signBidInputs).not.toHaveBeenCalled();
        expect(deps.broadcast).not.toHaveBeenCalled();
        expect(deps.postBid).not.toHaveBeenCalled();
      }
    );

    it('MANUAL: proceeds on the previewed named-asset coin (notice-and-proceed)', async () => {
      // The dialog previewed asset-notice, named the assets and hands that coin
      // to mint. Manual threads separate-payment-address with it, so execute
      // proceeds on exactly that coin; the service trusts that consent.
      // The inscription sits on a sat that comes back to the account as change.
      deps = makeDeps({
        classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)),
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve({
              ...NOTHING_PLACED,
              assets: [
                {
                  kind: 'inscription' as const,
                  inscriptionId: normalizeInscriptionId(NAMED_DETAIL.inscriptionIds[0]),
                  number: 7,
                  satpoint: `${outpoint}:10000`,
                  sat: null,
                },
              ],
            })
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup', ANNOTATED_ASSET_PIN);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.kind).toBe('broadcast');
    });

    it('MANUAL without a previewed coin: an asset-only coin is refused (the dialog named nothing)', async () => {
      // The preview resolved no coin and an asset coin arrived before the
      // click. No notice named it, so the
      // path runs under the `'refuse'` policy and nothing is signed.
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup', null);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('asset-spend-not-permitted');
        expect(result.value.assetSpendNotPermitted?.coin.assets?.inscriptionIds).toEqual(
          NAMED_DETAIL.inscriptionIds
        );
      }
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it('MANUAL: refuses when the only covering coin scans as has-assets without names', async () => {
      // Nothing named means nothing a notice could have shown, so even the
      // separate-payment-address manual path blocks. The SDK's cause-specific
      // message rides in the detail behind the funding-pick-failed prefix.
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve('has-assets' as const)) });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toBe(
          'funding-pick-failed: Select a funding UTXO (the covering coins carry assets the scan could not name)'
        );
      }
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it('MANUAL: refuses when the only covering coin cannot be scanned (content unknown)', async () => {
      deps = makeDeps({
        classifyOutpoint: vi.fn(() => Promise.reject(new Error('ord has not indexed this output'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toBe(
          'funding-pick-failed: Select a funding UTXO (what the covering coins hold could not be checked)'
        );
      }
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    // HARD RULE #8: the agent receives the funding facts as a typed field,
    // not only as prose inside `detail`. A person sees a coin picker; the
    // agent on the NMH bridge gets the same cause + recommended coin +
    // candidates, structured, from the SDK's FundingBlockedError.toJSON().
    it('AUTONOMOUS: a named-asset block denies with funding.cause named-assets, the recommended outpoint and the named assets', async () => {
      // A one-address wallet (payment === ordinals) blocks a named-asset coin
      // on every topology, so this stays expert-required however the
      // autonomous path resolves its funding topology.
      deps = makeDeps({
        getAccountContext: vi.fn(() => ({
          ...defaultAccountCtx(),
          ordinalsAddress: ACCOUNT_PAYMENT_ADDR,
        })),
        classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.funding?.cause).toBe('named-assets');
        expect(result.value.funding?.recommendation.recommended.txid).toBe(defaultUtxo().txid);
        expect(result.value.funding?.recommendation.recommended.vout).toBe(0);
        expect(result.value.funding?.recommendation.recommended.assets?.inscriptionIds).toEqual([
          `${'ab'.repeat(32)}i0`,
        ]);
      }
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('AUTONOMOUS: an unnamed-asset block denies with funding.cause unnamed-assets and assets null', async () => {
      // `has-assets` without names is expert-required on every topology, so the
      // facts reach the agent with a null asset detail and the unnamed cause.
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve('has-assets' as const)) });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.funding?.cause).toBe('unnamed-assets');
        expect(result.value.funding?.recommendation.recommended.assets).toBeNull();
        expect(result.value.funding?.recommendation.recommended.bucket).toBe('assets');
      }
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('AUTONOMOUS: an unknown-content block denies with funding.cause unknown-content and assets null', async () => {
      // A coin whose scan FAILED is expert-required on every topology; the
      // agent gets the unknown-content cause and a `failed` bucket.
      deps = makeDeps({
        classifyOutpoint: vi.fn(() => Promise.reject(new Error('ord has not indexed this output'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.funding?.cause).toBe('unknown-content');
        expect(result.value.funding?.recommendation.recommended.assets).toBeNull();
        expect(result.value.funding?.recommendation.recommended.bucket).toBe('failed');
      }
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('nothing covers: funding is absent, detail keeps Insufficient funds', async () => {
      // No coin covers, so there is nothing for anyone to pick: the SDK throws a
      // plain Error (not FundingBlockedError), and no `funding` field is set.
      deps = makeDeps({ spendableUtxos: vi.fn(() => Promise.resolve([])) });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.funding).toBeUndefined();
        expect(result.value.detail).toContain('Insufficient funds');
      }
    });

    it.each(['mint', 'transfer', 'place_bid'] as const)(
      'nothing covers: a %s ends as a refused pick',
      async kind => {
        deps = makeDeps({ spendableUtxos: vi.fn(() => Promise.resolve([])) });
        expect(await runFunded(new Cat21RpcService(deps), kind, null)).toEqual({
          ok: false,
          value: {
            reason: 'intent-invariant-violated',
            detail: expect.stringMatching(/^funding-pick-failed: Insufficient funds for /u),
          },
        });
      }
    );

    it('transfer and buy carry the same funding block as mint (one mapping, three flows)', async () => {
      // The same mapCoreError serves mint, transfer and buy, so all three
      // surface the structured funding facts. A bare has-assets funding coin is
      // unnamed → expert-required on every topology for each flow.
      deps = makeDeps({
        spendableUtxos: vi.fn(() =>
          Promise.resolve([{ txid: defaultUtxo().txid, vout: 0, value: 200_000 }])
        ),
        classifyOutpoint: vi.fn(() => Promise.resolve('has-assets' as const)),
      });
      service = new Cat21RpcService(deps);

      const transfer = await service.transfer(
        makeTransferIntent({ mode: 'autonomous' }),
        'mcp-nmh'
      );
      expect(transfer.ok).toBe(false);
      if (!transfer.ok) expect(transfer.value.funding?.cause).toBe('unnamed-assets');

      const buy = await service.placeBid(makeBuyIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(buy.ok).toBe(false);
      if (!buy.ok) expect(buy.value.funding?.cause).toBe('unnamed-assets');
    });

    it('MANUAL: a pinned preview coin that is gone denies funding-selection-changed, never signs', async () => {
      // The pre-approve preview pinned coin A; at click A has left the wallet's
      // coin set and only coin B covers. Execution must NOT substitute B (which
      // the human never saw) and must NOT sign: it stops with the structured
      // dropped-pick facts so the human re-confirms.
      const pinnedA = { txid: 'a'.repeat(64), vout: 0, value: 50_000 };
      deps = makeDeps({
        spendableUtxos: vi.fn(() =>
          Promise.resolve([{ txid: 'b'.repeat(64), vout: 0, value: 50_000 }])
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup', pinnedA);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('funding-selection-changed');
        expect(result.value.fundingSelectionChanged?.droppedSelection.txid).toBe(pinnedA.txid);
        expect(result.value.fundingSelectionChanged?.droppedSelection.reason).toBe('gone');
        // The fresh recommendation names coin B as what it would otherwise spend.
        expect(result.value.fundingSelectionChanged?.recommendation.recommended?.txid).toBe(
          'b'.repeat(64)
        );
      }
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.broadcast).not.toHaveBeenCalled();
    });

    it('MANUAL: a pinned preview coin still present and covering is spent, not re-decided', async () => {
      // Two clean coins: auto-select would take the smaller (ord's best fit).
      // The preview pinned the larger, so the larger is the one spent.
      deps = makeDeps({ spendableUtxos: vi.fn(() => Promise.resolve([SMALL_COIN, LARGE_COIN])) });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup', LARGE_COIN);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.kind).toBe('broadcast');
      expect(spentTxids(deps.signWithConfirmation.mock.calls[0][0])).toContain(LARGE_COIN.txid);
    });

    it('returns "intent-invariant-violated: no-payment-public-key" when the pubkey is absent', async () => {
      deps = makeDeps({
        getAccountContext: vi.fn(() => ({
          paymentAddress: ACCOUNT_PAYMENT_ADDR,
          network: 'mainnet' as const,
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toContain('no-payment-public-key');
      }
      expect(deps.spendableUtxos).not.toHaveBeenCalled();
    });
  });

  describe('signer / broadcast failures surface as broadcast-failed', () => {
    it('returns "broadcast-failed" when the signer throws', async () => {
      deps = makeDeps({
        signWithConfirmation: vi.fn(() => Promise.reject(new Error('user cancelled'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('broadcast-failed');
        expect(result.value.detail).toContain('user cancelled');
      }
    });

    it('names a signer refusal that is a plain object by its message, not [object Object]', async () => {
      // A wallet RPC error arrives as `{ code, message }`, not as an Error.
      deps = makeDeps({
        signWithConfirmation: vi
          .fn()
          .mockRejectedValue({ code: 4001, message: 'User rejected the request' }),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('broadcast-failed');
        expect(result.value.detail).toContain('User rejected the request');
      }
    });

    it('returns "broadcast-failed" when the broadcaster throws', async () => {
      deps = makeDeps({
        broadcast: vi.fn(() => Promise.reject(new Error('mempool rejected'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('broadcast-failed');
        expect(result.value.detail).toContain('mempool rejected');
      }
    });

    it("a broadcast that fails after the signature: signed once, the booking stays the signer's", async () => {
      deps = makeDeps({
        broadcast: vi.fn(() => Promise.reject(new Error('mempool rejected'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup');
      expect(result).toMatchObject({ ok: false, value: { reason: 'broadcast-failed' } });
      expect(deps.signWithConfirmation).toHaveBeenCalledTimes(1);
    });

    it('tells an agent the busy API took nothing, and when to send again', async () => {
      deps = makeDeps({
        broadcast: vi.fn(() => Promise.reject(new BroadcastNotSentError(10))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('broadcast-failed');
        expect(result.value.detail).toBe(
          'The network is busy and did not take the transaction. Nothing was sent. Try again in 10 seconds.'
        );
        expect(result.value.broadcastNotSent).toEqual({ retryAfterSeconds: 10 });
      }
      expect(deps.broadcast).toHaveBeenCalledTimes(1);
    });

    it('an agent hears of an unknown outcome without the signed transaction', async () => {
      const signedTx = { txid: 'ab'.repeat(32), hex: SIGNED_TX.hex };
      deps = makeDeps({
        broadcast: vi.fn(() =>
          Promise.reject(
            new BroadcastOutcomeUnknownError('broadcast HTTP 502: bad gateway', { signedTx })
          )
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'mcp-nmh');
      expect(result).toMatchObject({ ok: false, value: { reason: 'result-unknown' } });
      expect(deps.broadcast).toHaveBeenCalledWith('deadbeef');
      expect(JSON.stringify(result)).not.toContain(SIGNED_TX.hex);
      expect(JSON.stringify(result)).not.toContain('deadbeef');
    });

    it('reports result-unknown when the node may have taken the transaction', async () => {
      deps = makeDeps({
        broadcast: vi.fn(() =>
          Promise.reject(new BroadcastOutcomeUnknownError('broadcast HTTP 502: bad gateway'))
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('result-unknown');
        expect(result.value.detail).toBe(
          'The transaction may have been sent. Check your wallet activity before you try again. (broadcast HTTP 502: bad gateway)'
        );
        expect(result.value.broadcastNotSent).toBeUndefined();
      }
    });

    it('carries no not-sent facts for a broadcast the node may have seen', async () => {
      deps = makeDeps({
        broadcast: vi.fn(() => Promise.reject(new Error('broadcast HTTP 503: <html>'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.mint(makeIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.broadcastNotSent).toBeUndefined();
    });
  });

  describe('pipeline ordering', () => {
    it('runs invariants BEFORE consulting the agent policy', async () => {
      const result = await service.mint(makeIntent({ feeRate: 0 }), 'popup');
      expect(result.ok).toBe(false);
      expect(deps.evaluateAgentPolicy).not.toHaveBeenCalled();
    });

    it('resolves mode BEFORE selecting funding', async () => {
      // Autonomous rejection on popup transport must skip core selection.
      await service.mint(makeIntent({ mode: 'autonomous' }), 'popup');
      expect(deps.spendableUtxos).not.toHaveBeenCalled();
    });

    it('signs BEFORE broadcasting (broadcast not called on signer failure)', async () => {
      deps = makeDeps({
        signWithConfirmation: vi.fn(() => Promise.reject(new Error('user cancelled'))),
      });
      service = new Cat21RpcService(deps);
      await service.mint(makeIntent(), 'popup');
      expect(deps.broadcast).not.toHaveBeenCalled();
    });
  });

  describe('transport hygiene', () => {
    it('passes transport through to the mode resolver verbatim', async () => {
      // Cover both transports by triggering policy denial on each; the
      // resulting denial reason is deterministic regardless of transport
      // when the policy itself denies, but the rejection from "transport
      // wrong for autonomous" requires popup transport.
      const popupResult = await service.mint(makeIntent({ mode: 'autonomous' }), 'popup');
      expect(
        popupResult.ok === false &&
          popupResult.value.reason === 'transport-not-trusted-for-autonomous'
      ).toBe(true);

      const nmhResult = await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(nmhResult.ok).toBe(true);
    });
  });

  it('passes a Cat21Intent (Cat21MintIntent in particular) to evaluateAgentPolicy', async () => {
    await service.mint(makeIntent({ mode: 'autonomous', feeRate: 7 }), 'mcp-nmh');
    expect(deps.evaluateAgentPolicy).toHaveBeenCalledTimes(1);
    const passedIntent = deps.evaluateAgentPolicy.mock.calls[0][0] as Cat21Intent;
    // TS compile-time check that the type is the union, runtime that the
    // mint shape is preserved.
    expect(passedIntent).toMatchObject({ feeRate: 7, mode: 'autonomous' });
  });
});

/** `text` with a capital first letter, as the SDK writes an item in a statement. */
function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

describe('Cat21RpcService.transfer', () => {
  let deps: SpyDeps;
  let service: Cat21RpcService;

  beforeEach(() => {
    deps = makeDeps();
    service = new Cat21RpcService(deps);
  });

  describe('a person confirms what leaves with the cat coin', () => {
    /**
     * The SDK's recorded cat coin: the cat on its first sat, an ord inscription
     * at offset 1000 (`catWithInscriptionAt1000CoinAnswers`), read through the
     * SDK's own reader against the captured answers. The coin's script is the
     * account's ordinals script, not the recorded one (a regtest address): the
     * transfer builds input 0 only for a cat at the account's ordinals address.
     */
    const RECORDED_CAT_COIN = catWithInscriptionAt1000CoinAnswers();
    const [RECORDED_CAT_TXID, RECORDED_CAT_VOUT] = RECORDED_CAT_COIN.outpoint.split(':');
    const RECORDED_CAT_KEY = onlyKeyOf(RECORDED_CAT_COIN.cat21OrdInscriptions, 'cat');
    /** The recorded coin's ord inscription, on another sat than the cat's. */
    const RECORDED_OTHER_SAT_INSCRIPTION_ID = normalizeInscriptionId(
      onlyKeyOf(RECORDED_CAT_COIN.ordInscriptions, 'ord inscription')
    );

    /** A transfer of the recorded coin's cat. */
    function recordedTransferIntent(overrides: Partial<Cat21TransferIntent> = {}) {
      return makeTransferIntent({
        catId: parseCatId(RECORDED_CAT_KEY.replace(/i0$/u, '')),
        ...overrides,
      });
    }

    function inscriptionElsewhereDeps() {
      const value = RECORDED_CAT_COIN.ord.value;
      if (typeof value !== 'number') throw new Error('the recorded cat coin has no value');
      return makeDeps({
        resolveCatUtxo: vi.fn(() => ({
          txid: RECORDED_CAT_TXID,
          vout: Number(RECORDED_CAT_VOUT),
          value,
          scriptPubKey: p2trOrdinals.script,
        })),
        catUtxoContent: recordedCoinReader(RECORDED_CAT_COIN),
      });
    }

    /** The request the dialog shows and the coin it pins, from the real preview. */
    async function previewed(d: SpyDeps) {
      const state = await simulateFundingPreview(recordedTransferIntent(), d, null);
      if (!('picker' in state) || !state.assetConsentRequest) {
        throw new Error(`expected a request to confirm, got ${state.status}`);
      }
      return { request: state.assetConsentRequest, coin: fundingPreviewCoin(state) };
    }

    it('signs with the confirmation of the request the dialog showed', async () => {
      deps = inscriptionElsewhereDeps();
      service = new Cat21RpcService(deps);
      const { request, coin } = await previewed(deps);
      expect(request.statements).toEqual([
        keepNumbersOnOneLine(
          `I know that Inscription 7539e40d…9b1756i0 goes to the recipient (${recordedTransferIntent().recipient}).`
        ),
        // The recorded coin begins with block 4's first sat.
        keepNumbersOnOneLine(
          `I know that the uncommon sat from block 4 goes to the recipient (${recordedTransferIntent().recipient}).`
        ),
      ]);
      expect(request.statementDetails.map(statementInFull)[0]).toContain(
        keepNumbersOnOneLine(`Inscription ${RECORDED_OTHER_SAT_INSCRIPTION_ID} goes to`)
      );
      const result = await service.transfer(recordedTransferIntent(), 'popup', coin, [
        { token: request.token },
      ]);
      expect(result).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
      expect(deps.signWithConfirmation).toHaveBeenCalled();
    });

    it.each([
      ['the wallet’s own ordinals address', ACCOUNT_ORDINALS_ADDR, false],
      ['a foreign address', p2wpkhMainnet.address ?? '', true],
    ])(
      'SEAM: the real preview for %s is keyed to the dialog’s current inputs and decides the hold',
      async (_label, recipient, holds) => {
        // The preview (the SDK's simulation) and the dialog (its coin read and
        // the declared intent) build the key apart; only when they agree does
        // the preview's request count. Load-bearing: the unit cases of
        // consentOutlookOf build both keys with one helper.
        deps = inscriptionElsewhereDeps();
        const declared = {
          kind: 'transfer',
          intent: recordedTransferIntent({ recipient }),
        } satisfies DeclaredCat21Intent;
        const state = await simulateFundingPreview(declared.intent, deps, null);
        const outpoint = catUnitOutpoint(declared, deps);
        if (outpoint == null) throw new Error('expected the dialog to read the cat coin');
        const catUnit = await readConfirmableCatUnit(deps.catUtxoContent, outpoint, {
          transferOf: declared.intent.catId,
        });
        expect(catUnit).toMatchObject({ status: 'needs-consent' });
        const currentKey = currentTransferConsentKey(declared, catUnit);
        expect('picker' in state ? state.consentKey : null).toBe(currentKey);
        const outlook = consentOutlookOf('transfer', state, null, currentKey);
        expect(outlook.status).toBe('known');
        expect(consentHoldsApprove(catUnit, outlook, [])).toBe(holds);
      }
    );

    it('row 18: the agent’s refusal carries the same facts as the dialog’s statements', async () => {
      // The same coin, read twice: the dialog's request a person ticks, and the
      // refusal an agent gets in autonomous mode, where no confirmation exists.
      deps = inscriptionElsewhereDeps();
      service = new Cat21RpcService(deps);
      const { request } = await previewed(deps);
      expect(request.statements.length).toBeGreaterThan(0);

      const result = await service.transfer(
        recordedTransferIntent({ mode: 'autonomous' }),
        'mcp-nmh'
      );
      if (result.ok) throw new Error('expected the autonomous transfer to be refused');
      expect(result.value.reason).toBe('cat-utxo-refused');
      const refused = result.value.catUtxoRefused;
      if (!refused) throw new Error('expected the refusal to carry the coin’s facts');

      // Every item a statement names is among the assets and rare sats the
      // agent is told about: each statement opens with one of their labels,
      // worded as the SDK words it (`keepNumbersOnOneLine`).
      const agentLabels = [
        ...refused.assets.map(asset => capitalized(catUtxoAssetLabel(asset))),
        ...refused.rareSats.map(rareSatInSentence),
      ];
      for (const statement of request.statementDetails.map(statementInFull)) {
        const named = agentLabels.find(label =>
          statement.startsWith(keepNumbersOnOneLine(`I know that ${label} goes to `))
        );
        expect(named, statement).toBeDefined();
      }
      // And the notice above the box says what the agent's refusal says.
      const dialog = await readConfirmableCatUnit(deps.catUtxoContent, refused.outpoint, {
        transferOf: recordedTransferIntent().catId,
      });
      expect(dialog).toMatchObject({ status: 'needs-consent', assets: refused.assets });
      expect(describeCatUnit(dialog, () => null, request)).toMatchObject({
        message: refused.message,
      });
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('an agent gets the list behind a count with the rows and the order the dialog shows', async () => {
      const inscriptionIds = Array.from({ length: 12 }, (_, position) =>
        normalizeInscriptionId(`${(position + 1).toString(16).padStart(64, 'e')}i0`)
      );
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(
              catAt(
                outpoint,
                ...inscriptionIds.map((inscriptionId, position) => ({
                  kind: 'inscription' as const,
                  inscriptionId,
                  number: position,
                  satpoint: `${outpoint}:${position + 1}`,
                  sat: 5_001 + position,
                }))
              )
            )
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent({ mode: 'autonomous' }), 'mcp-nmh');
      if (result.ok) throw new Error('expected the autonomous transfer to be refused');
      const { detail, detailCounts, catUtxoRefused } = result.value;
      if (!catUtxoRefused) throw new Error('expected the refusal to carry the coin’s facts');
      expect(detail).toContain('12\u00A0inscriptions');
      expect(detailCounts?.map(({ label, complete }) => ({ label, complete }))).toEqual([
        { label: '12\u00A0inscriptions', complete: true },
      ]);
      const told = detailCounts?.[0].items.map(({ id }) => id);
      expect(told).toEqual(inscriptionIds);

      const dialog = await readConfirmableCatUnit(deps.catUtxoContent, catUtxoRefused.outpoint, {
        transferOf: makeTransferIntent().catId,
      });
      const view = describeCatUnit(dialog, () => null, null);
      if (view?.kind !== 'confirm') throw new Error('expected the dialog to ask');
      const counted = view.items.find(item => item.lines);
      expect(counted?.label).toBe('12\u00A0inscriptions');
      expect(counted?.lines?.map(line => line.parts?.id)).toEqual(told);
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('an agent’s refusal carries the dialog’s request word for word (consentFacts)', async () => {
      deps = inscriptionElsewhereDeps();
      service = new Cat21RpcService(deps);
      const { request } = await previewed(deps);
      const result = await service.transfer(
        recordedTransferIntent({ mode: 'autonomous' }),
        'mcp-nmh'
      );
      if (result.ok) throw new Error('expected the autonomous transfer to be refused');
      expect(result.value.consentFacts).toEqual({
        code: 'additional-inscriptions',
        userMessage: result.value.detail,
        userMessageCounts: result.value.detailCounts,
        requests: [request],
        landingInfo: [],
        landingInfoDetails: [],
      });
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('a refusal no confirmation lifts carries no consentFacts (a coin with no cat)', async () => {
      deps = makeDeps({
        catUtxoContent: { inspectCatUtxo: vi.fn(() => Promise.resolve(NOTHING_PLACED)) },
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent({ mode: 'autonomous' }), 'mcp-nmh');
      if (result.ok) throw new Error('expected the transfer to be refused');
      expect(result.value.reason).toBe('cat-utxo-refused');
      expect(result.value.consentFacts).toBeUndefined();
    });

    it('refuses without the confirmation, and with one for another request', async () => {
      deps = inscriptionElsewhereDeps();
      service = new Cat21RpcService(deps);
      const { coin } = await previewed(deps);
      for (const consents of [[], [{ token: 'ab'.repeat(32) }]]) {
        const result = await service.transfer(recordedTransferIntent(), 'popup', coin, consents);
        expect(result).toMatchObject({ ok: false, value: { reason: 'cat-utxo-refused' } });
      }
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it('a confirmation for a request that has changed is refused with the SDK’s asset-consent-stale sentence', async () => {
      deps = inscriptionElsewhereDeps();
      service = new Cat21RpcService(deps);
      const { request, coin } = await previewed(deps);
      const result = await service.transfer(recordedTransferIntent(), 'popup', coin, [
        { token: 'ab'.repeat(32) },
      ]);
      if (result.ok) throw new Error('expected the transfer to be refused');
      expect(result.value.reason).toBe('cat-utxo-refused');
      expect(result.value.detail).toBe(
        'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.'
      );
      // The dialog shows that sentence, with the current request to confirm again.
      expect(result.value.consentFacts?.userMessage).toBe(result.value.detail);
      expect(result.value.consentFacts?.requests).toEqual([request]);
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it('signs nothing for a confirmation in autonomous mode, even from the popup', async () => {
      deps = inscriptionElsewhereDeps();
      service = new Cat21RpcService(deps);
      const { request, coin } = await previewed(deps);
      const result = await service.transfer(
        recordedTransferIntent({ mode: 'autonomous' }),
        'popup',
        coin,
        [{ token: request.token }]
      );
      expect(result.ok).toBe(false);
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('signs a manual request over the native host with the person’s confirmation from the dialog', async () => {
      // The request came over the native host; the person ticked the box in
      // the popup's confirm dialog, which passes the token. Manual mode signs
      // with confirmation, never silently.
      deps = inscriptionElsewhereDeps();
      service = new Cat21RpcService(deps);
      const { request, coin } = await previewed(deps);
      const result = await service.transfer(recordedTransferIntent(), 'mcp-nmh', coin, [
        { token: request.token },
      ]);
      expect(result).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
      expect(deps.signWithConfirmation).toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('denies a confirmation in autonomous mode over the native host before anything is built', async () => {
      deps = inscriptionElsewhereDeps();
      service = new Cat21RpcService(deps);
      const { request, coin } = await previewed(deps);
      const result = await service.transfer(
        recordedTransferIntent({ mode: 'autonomous' }),
        'mcp-nmh',
        coin,
        [{ token: request.token }]
      );
      expect(result.ok ? '' : result.value.detail).toMatch(/^asset-consent-not-allowed/);
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });
  });

  describe('happy paths', () => {
    it('transfers in manual mode through popup-confirm signer', async () => {
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(true);
      if (result.ok && result.value.kind === 'broadcast') {
        expect(result.value.txid).toBe('tx-abc');
      } else {
        throw new Error('expected broadcast success');
      }
      expect(deps.signWithConfirmation).toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('transfers in autonomous mode through silent signer', async () => {
      const result = await service.transfer(makeTransferIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(true);
      expect(deps.signSilently).toHaveBeenCalled();
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it('tells the silent signer which cat leaves and to whom: the resolved cat coin, the intent recipient', async () => {
      const recipient = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
      deps.resolveCatUtxo.mockReturnValue({ ...defaultCatUtxo(), vout: 3 });
      await service.transfer(makeTransferIntent({ mode: 'autonomous', recipient }), 'mcp-nmh');
      expect(deps.signSilently.mock.calls[0][2]).toEqual({
        kind: 'cat-transfer',
        catOutpoint: { txid: defaultCatUtxo().txid, vout: 3 },
        recipientAddress: recipient,
      });
    });

    it('funds the fee via content-checked core selection (spendableUtxos)', async () => {
      // The cat UTXO rides input 0 preserved; the fee comes from a
      // funding coin the SDK core selects over the spendable bucket.
      await service.transfer(makeTransferIntent(), 'popup');
      expect(deps.spendableUtxos).toHaveBeenCalled();
    });
  });

  describe('autonomous rejections surface as typed RPC denials (no downgrade)', () => {
    it('returns "transport-not-trusted-for-autonomous" on popup transport', async () => {
      const result = await service.transfer(makeTransferIntent({ mode: 'autonomous' }), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('transport-not-trusted-for-autonomous');
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('returns "agent-disabled" when agent mode is off', async () => {
      deps = makeDeps({ agentMode: { enabled: false } });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('agent-disabled');
    });

    it('returns "policy-denied" with detail when policy gate denies', async () => {
      deps = makeDeps({
        evaluateAgentPolicy: vi.fn(() => ({
          allowed: false as const,
          reason: 'counterparty-not-allowed',
          detail: 'bc1qfoo',
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('policy-denied');
        expect(result.value.detail).toContain('counterparty-not-allowed');
      }
    });
  });

  describe('transfer spend cap uses the real cat UTXO value', () => {
    it('feeds the resolved cat UTXO value to the cap gate (not a 546 placeholder)', async () => {
      // "A cap is a cap": a transfer of a cat that sits on a large UTXO must
      // be capped on its REAL outflow. The method resolves the cat UTXO and
      // passes its value as the spend override; the gate sees 1_000_000, not
      // 546. Manual mode (popup), proving the cap binds the manual path too.
      const bigCat = { ...defaultCatUtxo(), value: 1_000_000 };
      const evaluateAgentPolicy = vi.fn((_intent: unknown, resolved?: { spendSats?: number }) =>
        resolved?.spendSats !== undefined && resolved.spendSats > 100_000
          ? {
              allowed: false as const,
              reason: 'spend-above-action-cap',
              detail: `${resolved.spendSats} > 100000`,
            }
          : { allowed: true as const }
      );
      deps = makeDeps({ resolveCatUtxo: vi.fn(() => bigCat), evaluateAgentPolicy });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('policy-denied');
      // The gate was called with the resolved cat value, not a placeholder.
      expect(evaluateAgentPolicy).toHaveBeenCalledWith(expect.anything(), { spendSats: 1_000_000 });
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });
  });

  describe('intent-invariant violations bubble up as typed denials', () => {
    it('returns "intent-invariant-violated" on malformed catId', async () => {
      const result = await service.transfer(makeTransferIntent({ catId: 'not-a-cat-id' }), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toContain('cat-id-malformed');
      }
    });

    it('returns "intent-invariant-violated" on bad recipient', async () => {
      const result = await service.transfer(
        makeTransferIntent({ recipient: 'not-a-real-address' }),
        'popup'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toContain('recipient-not-a-bitcoin-address');
      }
    });

    it('returns "intent-invariant-violated" when cat UTXO resolution fails', async () => {
      deps = makeDeps({
        resolveCatUtxo: vi.fn(() => {
          throw new Error('cat not owned by active account');
        }),
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toContain('cat-utxo-resolve-failed');
      }
    });

    it('returns "intent-invariant-violated: funding-pick-failed" when nothing covers the fee', async () => {
      deps = makeDeps({ spendableUtxos: vi.fn(() => Promise.resolve([])) });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toContain('funding-pick-failed');
      }
    });

    it('denies when the cat does not live at the account ordinals address (SDK core derives input 0 from it)', async () => {
      // resolveCatUtxo returns a cat sitting at a segwit address, not the
      // account's taproot ordinals address. The core would derive a
      // mismatching input-0 script and fail at broadcast; deny early.
      deps = makeDeps({
        resolveCatUtxo: vi.fn(() => ({ ...defaultCatUtxo(), scriptPubKey: p2wpkhMainnet.script })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toContain('cat-not-at-ordinals-address');
      }
      expect(deps.spendableUtxos).not.toHaveBeenCalled();
    });
  });

  // The transfer fee coin follows the same four-state rule as mint. With the
  // coin the dialog previewed, the manual path threads the topology (a
  // named-asset coin is a notice the human saw, so it proceeds) and pins that
  // coin; without one, and on the autonomous path, the block stands.
  describe('funding topology + previewed-coin pin', () => {
    it('MANUAL: proceeds on the previewed named-asset fee coin (notice-and-proceed)', async () => {
      // The confirm dialog previewed asset-notice and named the assets before
      // calling transfer with that coin, so execution spends exactly that coin.
      // Without the pin (see the next test) this coin is refused.
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup', ANNOTATED_ASSET_PIN);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.kind).toBe('broadcast');
      expect(deps.signWithConfirmation).toHaveBeenCalledTimes(1);
    });

    it('MANUAL without a previewed coin: an asset-only fee coin is refused (the dialog named nothing)', async () => {
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup', null);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('asset-spend-not-permitted');
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it('AUTONOMOUS gate: a named-asset-only fee coin is refused asset-spend-not-permitted, never signed', async () => {
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('asset-spend-not-permitted');
      expect(deps.signSilently).not.toHaveBeenCalled();
      expect(deps.broadcast).not.toHaveBeenCalled();
    });

    it('AUTONOMOUS justification: the transfer refusal names the fee coin and its assets', async () => {
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent({ mode: 'autonomous' }), 'mcp-nmh');
      if (result.ok) throw new Error('expected a denial');
      expect(result.value.assetSpendNotPermitted?.coin.txid).toBe(FUNDING_COIN.txid);
      expect(result.value.assetSpendNotPermitted?.coin.assets?.inscriptionIds).toEqual(
        NAMED_DETAIL.inscriptionIds
      );
    });

    it('MANUAL: a pinned preview coin that is gone denies funding-selection-changed, never signs', async () => {
      // The preview pinned coin A; at click only coin B covers. Execution must
      // not substitute B (never shown) and must not sign.
      const pinnedA = { txid: 'a'.repeat(64), vout: 0, value: 50_000 };
      deps = makeDeps({
        spendableUtxos: vi.fn(() =>
          Promise.resolve([{ txid: 'b'.repeat(64), vout: 0, value: 50_000 }])
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup', pinnedA);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('funding-selection-changed');
        expect(result.value.fundingSelectionChanged?.droppedSelection.txid).toBe(pinnedA.txid);
        expect(result.value.fundingSelectionChanged?.droppedSelection.reason).toBe('gone');
        expect(result.value.fundingSelectionChanged?.recommendation.recommended?.txid).toBe(
          'b'.repeat(64)
        );
      }
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.broadcast).not.toHaveBeenCalled();
    });

    // Seam (wallet + SDK, load-bearing): the wallet's funding list
    // (`catFundingCoins`: `available` + `protected`) can hold the very cat the
    // transfer moves. The SDK's `withoutActionInputs` takes it out of the
    // candidates, so it is never funding, not even pinned after a notice.
    it('MANUAL: the cat the transfer moves is never its funding coin, even pinned after a notice', async () => {
      // A cat on a coin large enough to pay the fee, so only the SDK's filter,
      // not the coin's size, keeps the pin from being honoured.
      const cat = { ...defaultCatUtxo(), value: 30_000 };
      const owned = { address: 'bc1q', path: '', keyOrigin: '' };
      const catDetail = {
        inscriptionIds: [],
        runeNames: [],
        catIds: [VALID_CAT_ID],
        cats: [{ catId: VALID_CAT_ID, number: 2, sat: null }],
        catSat: null,
        rareSat: null,
        runeBalances: null,
        rareSats: [],
        incomplete: false,
        moreRareSats: false,
      };
      deps = makeDeps({
        resolveCatUtxo: vi.fn(() => cat),
        spendableUtxos: vi.fn(() =>
          Promise.resolve(
            catFundingCoins({
              available: [{ txid: 'b'.repeat(64), vout: 0, value: 50_000, ...owned }],
              protected: [{ txid: cat.txid, vout: cat.vout, value: cat.value, ...owned }],
              outbound: [],
              dust: [],
            })
          )
        ),
        classifyOutpoint: vi.fn((outpoint: string) =>
          Promise.resolve(
            outpoint === `${cat.txid}:${cat.vout}`
              ? { verdict: 'has-assets' as const, assets: catDetail }
              : ('clean' as const)
          )
        ),
      });
      service = new Cat21RpcService(deps);
      const pinnedCat = {
        txid: cat.txid,
        vout: cat.vout,
        value: cat.value,
        bucket: 'assets' as const,
        assets: catDetail,
      };
      const result = await service.transfer(makeTransferIntent(), 'popup', pinnedCat);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('funding-selection-changed');
        expect(result.value.fundingSelectionChanged?.droppedSelection.txid).toBe(cat.txid);
        expect(result.value.fundingSelectionChanged?.droppedSelection.reason).toBe('gone');
        expect(
          result.value.fundingSelectionChanged?.recommendation.candidates.map(c => c.txid)
        ).toEqual(['b'.repeat(64)]);
      }
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it('MANUAL: a pinned preview coin still present and covering is spent, not re-decided', async () => {
      // Auto-select would take SMALL_COIN; the pinned LARGE_COIN is spent.
      deps = makeDeps({ spendableUtxos: vi.fn(() => Promise.resolve([SMALL_COIN, LARGE_COIN])) });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup', LARGE_COIN);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.kind).toBe('broadcast');
      expect(spentTxids(deps.signWithConfirmation.mock.calls[0][0])).toContain(LARGE_COIN.txid);
    });

    it('AUTONOMOUS: a pin passed on the autonomous path is ignored (no preview exists there)', async () => {
      // Even if a caller hands a stale coin to an autonomous transfer, the pin is
      // manual-only: execution auto-selects the covering clean coin and proceeds.
      const stale = { txid: 'a'.repeat(64), vout: 0, value: 50_000 };
      const result = await service.transfer(
        makeTransferIntent({ mode: 'autonomous' }),
        'mcp-nmh',
        stale
      );
      expect(result.ok).toBe(true);
      expect(deps.signSilently).toHaveBeenCalledTimes(1);
    });
  });

  describe('signer / broadcast failures', () => {
    it('returns "broadcast-failed" when the signer throws', async () => {
      deps = makeDeps({
        signWithConfirmation: vi.fn(() => Promise.reject(new Error('user cancelled'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('broadcast-failed');
        expect(result.value.detail).toContain('user cancelled');
      }
    });

    it('returns "broadcast-failed" when the broadcaster throws', async () => {
      deps = makeDeps({
        broadcast: vi.fn(() => Promise.reject(new Error('mempool rejected'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('broadcast-failed');
    });

    it("a broadcast that fails after the signature: signed once, the booking stays the signer's", async () => {
      deps = makeDeps({
        broadcast: vi.fn(() => Promise.reject(new Error('mempool rejected'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result).toMatchObject({ ok: false, value: { reason: 'broadcast-failed' } });
      expect(deps.signWithConfirmation).toHaveBeenCalledTimes(1);
    });
  });

  describe('pipeline ordering', () => {
    it('runs invariants BEFORE consulting the agent policy', async () => {
      await service.transfer(makeTransferIntent({ catId: 'bad' }), 'popup');
      expect(deps.evaluateAgentPolicy).not.toHaveBeenCalled();
    });

    it('resolves the cat UTXO up front to feed its value to the cap gate', async () => {
      // Transfer resolves the cat UTXO BEFORE mode resolution because its
      // value IS the transfer's real spend, and the cap gate (which runs
      // before the transport/enabled checks) must see it. So on an
      // autonomous-over-popup rejection the cat lookup has already happened.
      // resolveCatUtxo is a cheap cached read; capping the real outflow
      // outweighs skipping it on the reject path.
      await service.transfer(makeTransferIntent({ mode: 'autonomous' }), 'popup');
      expect(deps.resolveCatUtxo).toHaveBeenCalled();
    });
  });

  it('passes a Cat21TransferIntent to evaluateAgentPolicy', async () => {
    await service.transfer(makeTransferIntent({ mode: 'autonomous', feeRate: 8 }), 'mcp-nmh');
    expect(deps.evaluateAgentPolicy).toHaveBeenCalledTimes(1);
    const passedIntent = deps.evaluateAgentPolicy.mock.calls[0][0] as Cat21Intent;
    expect(passedIntent).toMatchObject({
      feeRate: 8,
      mode: 'autonomous',
      catId: VALID_CAT_ID,
    });
  });

  describe("the cat UTXO: everything on the cat's sat moves as one unit", () => {
    it('moves a cat with its bonus cat on the same sat and names both in the result', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, bonusCatOn(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind === 'ask') throw new Error('expected success');
      expect(result.value.catUtxoAssets?.map(assetIdOf)).toEqual([VALID_CAT_ID, BONUS_CAT_ID]);
    });

    it('refuses a cat UTXO with an inscription on another sat, naming it, before signing', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, inscriptionOnAnotherSat(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.value.reason).toBe('cat-utxo-refused');
      expect(result.value.catUtxoRefused?.reason).toBe('additional-inscriptions');
      expect(result.value.catUtxoRefused?.assets.map(assetIdOf)).toEqual([
        VALID_CAT_ID,
        OTHER_SAT_INSCRIPTION_ID,
      ]);
      expect(result.value.detail).toContain(`Inscription ${shortId(OTHER_SAT_INSCRIPTION_ID)}`);
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('through the real ord reader: a cat and its bonus cat on one sat move, both named', async () => {
      deps = makeDeps({ catUtxoContent: ordReaderPort(CAT_AND_BONUS_CAT_ON_ONE_SAT) });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind === 'ask') throw new Error('expected success');
      expect(
        result.value.catUtxoAssets?.map(a => [assetIdOf(a), a.number, a.satpoint?.endsWith(':0')])
      ).toEqual([
        [VALID_CAT_ID, 2, true],
        [BONUS_CAT_ID, 3, true],
      ]);
    });

    it("through the real ord reader: an ord inscription on the cat's sat moves with it, both named", async () => {
      deps = makeDeps({
        catUtxoContent: ordReaderPort(
          [{ catId: VALID_CAT_ID, number: 2, offset: 0 }],
          LOCKTIME_21_INSCRIPTION
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind === 'ask') throw new Error('expected success');
      expect(result.value.catUtxoAssets?.map(a => [a.kind, a.number])).toEqual([
        ['cat', 2],
        ['inscription', 7],
      ]);
    });

    it('through the real ord reader: cats on two sats refuse, naming both cats', async () => {
      deps = makeDeps({ catUtxoContent: ordReaderPort(CATS_ON_TWO_SATS) });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.value.catUtxoRefused?.reason).toBe('multiple-cats');
      // A coin whose content was read has no unknown cause.
      expect(result.value.catUtxoRefused?.unknownCause).toBeNull();
      // The SDK's sentence names the cat's unit first, then what sits on the other sat.
      expect(result.value.detail).toContain('carries Cat #2\u00A0and, on another sat, Cat #4.');
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('refuses when the cat UTXO cannot be read, as unknown content', async () => {
      deps = makeDeps({
        catUtxoContent: { inspectCatUtxo: vi.fn(() => Promise.reject(new Error('ord 503'))) },
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.value.reason).toBe('cat-utxo-refused');
      expect(result.value.catUtxoRefused?.reason).toBe('content-unknown');
      // A read that got no answer says so, and does not blame the indexes.
      expect(result.value.catUtxoRefused?.unknownCause).toEqual({
        kind: 'read-failed',
        detail: 'ord 503',
      });
      expect(result.value.detail).toBe(
        'This coin could not be read, so we cannot say what is on it. Try again, or confirm below.'
      );
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('names the status when an index answers the cat UTXO read with an error', async () => {
      const url = 'http://ord.test/output/x:0';
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn(() =>
            Promise.reject(new OrdHttpStatusError(`${url} returned 503`, 503, url))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          catUtxoRefused: {
            reason: 'content-unknown',
            unknownCause: { kind: 'http-status', status: 503 },
          },
        },
      });
      if (result.ok) return;
      expect(result.value.detail).toBe(
        'This coin could not be read, so we cannot say what is on it. Try again, or confirm below.'
      );
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    /** What the window hands to the agent that asked for `result`. */
    async function toldToAgent(result: Cat21RpcResult) {
      const send = vi.fn((_message: unknown) => Promise.resolve());
      await postCat21Result(send, 'request', result);
      return send.mock.calls[0][0];
    }

    it('a coin that could not be read: the window points to its box, the agent’s answer does not', async () => {
      deps = makeDeps({
        catUtxoContent: { inspectCatUtxo: vi.fn(() => Promise.reject(new Error('ord 503'))) },
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent({ mode: 'manual' }), 'mcp-nmh');
      if (result.ok) throw new Error('expected the transfer to be refused');
      expect(result.value.detail).toContain('confirm below');
      expect(clickRefusalView(result.value).consentRefusal?.message).toBe(result.value.detail);

      const told = await toldToAgent(result);
      const { textForAgent, ...denial } = result.value;
      const sentence = ASKS_TO_READ_AGAIN + statementsForAgent(result.value);
      expect(told).toEqual({
        source: 'cat21-result-bus',
        requestId: 'request',
        result: {
          ok: false,
          value: {
            ...denial,
            detail: sentence,
            catUtxoRefused: { ...denial.catUtxoRefused, message: sentence },
            consentFacts: { ...denial.consentFacts, userMessage: sentence },
          },
        },
      });
      expect(textForAgent).toBe(sentence);
      expect(JSON.stringify(told)).not.toContain('confirm below');
    });

    it('an agent reads a refusal without a box as the window shows it', async () => {
      const result = await new Cat21RpcService(
        makeDeps({ catUtxoContent: spentCoinPort() })
      ).transfer(makeTransferIntent({ mode: 'manual' }), 'mcp-nmh');
      if (result.ok) throw new Error('expected the transfer to be refused');
      expect(result.value.detail).toBe('This coin has already been spent, so it cannot be moved.');
      const { textForAgent: _textForAgent, ...shown } = result.value;
      expect(await toldToAgent(result)).toEqual({
        source: 'cat21-result-bus',
        requestId: 'request',
        result: { ok: false, value: shown },
      });
    });

    it('a coin with more than the cat: the agent reads what its owner has to confirm', async () => {
      const result = await new Cat21RpcService(
        makeDeps({
          catUtxoContent: {
            inspectCatUtxo: (outpoint: string) =>
              Promise.resolve(catAt(outpoint, inscriptionOnAnotherSat(outpoint))),
          },
        })
      ).transfer(makeTransferIntent({ mode: 'manual' }), 'mcp-nmh');
      if (result.ok) throw new Error('expected the transfer to be refused');
      expect(result.value.detail).toMatch(/^This coin carries Cat/u);
      const statements = statementsForAgent(result.value);
      expect(statements).toMatch(/^I know that Inscription [0-9a-f]{64}i0 goes to the recipient/u);
      const text = ASKS_THE_OWNER + statements;
      expect(await toldToAgent(result)).toMatchObject({
        result: {
          value: {
            detail: text,
            catUtxoRefused: { reason: 'additional-inscriptions', message: text },
            consentFacts: { userMessage: text, requests: result.value.consentFacts?.requests },
          },
        },
      });
    });

    describe('a transfer moves the cat its request names', () => {
      /** The coin of the request's cat as the indexes know it: with another cat alone. */
      const anotherCat = {
        inspectCatUtxo: (outpoint: string) =>
          Promise.resolve({ ...catAt(outpoint), assets: [bonusCatOn(outpoint)] }),
      };

      it.each([
        ['manual', 'popup', []],
        ['manual', 'popup', [{ token: 'ab'.repeat(32) }]],
        ['autonomous', 'mcp-nmh', []],
      ] as const)('%s over %s, confirmed %j', async (mode, transport, consents) => {
        deps = makeDeps({ catUtxoContent: anotherCat });
        const result = await new Cat21RpcService(deps).transfer(
          makeTransferIntent({ mode }),
          transport,
          null,
          consents
        );
        expect(result).toMatchObject({
          ok: false,
          value: {
            reason: 'cat-utxo-refused',
            catUtxoRefused: { reason: 'not-on-input', catIds: [VALID_CAT_ID] },
          },
        });
        expect(result.ok ? null : result.value.consentFacts).toBeUndefined();
        for (const spy of [deps.signWithConfirmation, deps.signSilently, deps.broadcast]) {
          expect(spy).toHaveBeenCalledTimes(0);
        }
      });

      it('its preview has no costs to approve', async () => {
        deps = makeDeps({ catUtxoContent: anotherCat });
        expect(
          await simulateFundingPreview(makeTransferIntent({ mode: 'manual' }), deps, null)
        ).toEqual({
          status: 'error',
          certain: true,
        });
      });
    });

    it.each([
      [
        'an unread coin',
        () => Promise.reject(new Error('ord 503')),
        /^I know that the contents of this coin could not be checked/u,
      ],
      [
        'a coin that is read',
        (outpoint: string) => Promise.resolve(catAt(outpoint, inscriptionOnAnotherSat(outpoint))),
        /^I know that Inscription [0-9a-f]{64}i0 goes to the recipient/u,
      ],
    ])(
      '%s confirmed for something else: the window points to its list, the agent’s answer does not',
      async (_name, inspect, statement) => {
        deps = makeDeps({ catUtxoContent: { inspectCatUtxo: vi.fn(inspect) } });
        const result = await new Cat21RpcService(deps).transfer(
          makeTransferIntent({ mode: 'manual' }),
          'mcp-nmh',
          null,
          [{ token: 'ab'.repeat(32) }]
        );
        if (result.ok) throw new Error('expected the transfer to be refused');
        expect(result.value.detail).toContain('Read the list below again');
        expect(clickRefusalView(result.value).consentRefusal?.message).toBe(result.value.detail);
        const told = await toldToAgent(result);
        const statements = statementsForAgent(result.value);
        expect(statements).toMatch(statement);
        const detail = ASKS_THE_OWNER_AGAIN + statements;
        expect(told).toMatchObject({
          result: {
            value: {
              detail,
              catUtxoRefused: { message: detail },
              consentFacts: { userMessage: detail, requests: result.value.consentFacts?.requests },
            },
          },
        });
      }
    );

    it('a coin already spent: its sentence, and nothing is signed', async () => {
      deps = makeDeps({ catUtxoContent: spentCoinPort() });
      service = new Cat21RpcService(deps);
      for (const mode of ['manual', 'autonomous'] as const) {
        const result = await service.transfer(
          makeTransferIntent({ mode }),
          mode === 'manual' ? 'popup' : 'mcp-nmh'
        );
        expectSpentRefused(
          result,
          deps,
          'This coin has already been spent, so it cannot be moved.'
        );
      }
    });

    it('says the indexes have not caught up only when an index has not indexed the coin', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn(() =>
            Promise.resolve({
              indexed: false,
              spent: false,
              assets: [],
              runeNames: [],
              runeBalances: null,
              rareSats: [],
              moreRareSats: false,
            })
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.transfer(makeTransferIntent(), 'popup');
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          catUtxoRefused: { reason: 'content-unknown', unknownCause: { kind: 'not-indexed' } },
        },
      });
      if (result.ok) return;
      expect(result.value.detail).toBe(
        'The content of this coin is not known yet, so we cannot say what is on it. Try again once the indexes have caught up, or confirm below.'
      );
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });
  });
});

describe('Cat21RpcService.createAsk', () => {
  let deps: SpyDeps;
  let service: Cat21RpcService;

  beforeEach(() => {
    deps = makeDeps();
    service = new Cat21RpcService(deps);
  });

  function makeCreateAskIntent(
    overrides: Partial<Cat21CreateAskIntent> = {}
  ): Cat21CreateAskIntent {
    // An ask pays the account's own payment address; tests of another
    // payout pass it explicitly.
    return {
      catId: VALID_CAT_ID,
      expectedCatIds: [VALID_CAT_ID],
      expectedInscriptionIds: [],
      priceSats: 100_000,
      paymentAddress: ACCOUNT_PAYMENT_ADDR,
      ...overrides,
    };
  }

  it('a coin already spent is not listed: its sentence, and nothing is signed or published', async () => {
    deps = makeDeps({ catUtxoContent: spentCoinPort() });
    service = new Cat21RpcService(deps);
    expectSpentRefused(
      await service.createAsk(makeCreateAskIntent(), 'popup'),
      deps,
      "This cat's coin has already been spent, so it cannot be listed for sale. Load the cat again."
    );
    expect(deps.confirmAskPublication).toHaveBeenCalledTimes(0);
  });

  describe("ord's offer rule: every cat and inscription on the coin is named", () => {
    function onCoin(
      ...extra: ((outpoint: string) => CatUtxoAsset)[]
    ): Cat21RpcDeps['catUtxoContent'] {
      return {
        inspectCatUtxo: vi.fn((outpoint: string) =>
          Promise.resolve(catAt(outpoint, ...extra.map(asset => asset(outpoint))))
        ),
      };
    }

    it('refuses a coin with a bonus cat the ask does not name, naming it, before signing', async () => {
      deps = makeDeps({ catUtxoContent: onCoin(bonusCatOn) });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(
        makeCreateAskIntent({ expectedCatIds: [VALID_CAT_ID], expectedInscriptionIds: [] }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          catUtxoRefused: {
            reason: 'not-named',
            catIds: [BONUS_CAT_ID],
            inscriptionIds: [],
            message:
              'This coin also carries Cat #4021, which is not named. Moving it would move it too.',
          },
          // The dialog shows `detail`: the sentence, never ord's wording with the raw id.
          detail:
            'This coin also carries Cat #4021, which is not named. Moving it would move it too.',
        },
      });
      expect(deps.confirmAskPublication).not.toHaveBeenCalled();
    });

    it('refuses an ask that names a cat the coin does not carry, naming it', async () => {
      deps = makeDeps({ catUtxoContent: onCoin() });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(
        makeCreateAskIntent({
          expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID],
          expectedInscriptionIds: [],
        }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          catUtxoRefused: { reason: 'not-on-input', catIds: [BONUS_CAT_ID], inscriptionIds: [] },
        },
      });
      expect(deps.confirmAskPublication).not.toHaveBeenCalled();
    });

    it("refuses a named inscription that does not sit on the coin's first sat, naming it", async () => {
      deps = makeDeps({ catUtxoContent: onCoin(inscriptionOnAnotherSat) });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(
        makeCreateAskIntent({
          expectedCatIds: [VALID_CAT_ID],
          expectedInscriptionIds: [OTHER_SAT_INSCRIPTION_ID],
        }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          catUtxoRefused: {
            reason: 'offset-not-zero',
            inscriptionIds: [OTHER_SAT_INSCRIPTION_ID],
          },
        },
      });
      expect(deps.confirmAskPublication).not.toHaveBeenCalled();
    });
  });

  describe('the cat UTXO: an ask offers only what moves as one unit', () => {
    it('reads the content of the coin the cat sits on and lists it', async () => {
      const result = await service.createAsk(makeCreateAskIntent(), 'popup');
      expect(result.ok).toBe(true);
      const cat = defaultCatUtxo();
      expect(deps.catUtxoContent.inspectCatUtxo).toHaveBeenCalledWith(`${cat.txid}:${cat.vout}`);
    });

    it('refuses to list a cat UTXO with an inscription on another sat, before the dialog', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, inscriptionOnAnotherSat(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(makeCreateAskIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.value.reason).toBe('cat-utxo-refused');
      expect(result.value.catUtxoRefused?.assets.map(assetIdOf)).toEqual([
        VALID_CAT_ID,
        OTHER_SAT_INSCRIPTION_ID,
      ]);
      expect(result.value.detail).toContain(`Inscription ${shortId(OTHER_SAT_INSCRIPTION_ID)}`);
      expect(deps.confirmAskPublication).not.toHaveBeenCalled();
    });

    it('lists a cat with its bonus cat on the same sat', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, bonusCatOn(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(
        makeCreateAskIntent({
          expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID],
          expectedInscriptionIds: [],
        }),
        'popup'
      );
      expect(result.ok).toBe(true);
      expect(deps.confirmAskPublication).toHaveBeenCalledTimes(1);
    });

    it('refuses an ask whose coin cannot be read, as unknown content', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn(() => Promise.reject(new Error('ord unreachable'))),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(makeCreateAskIntent(), 'popup');
      expect(result).toMatchObject({
        ok: false,
        value: { reason: 'cat-utxo-refused', catUtxoRefused: { reason: 'content-unknown' } },
      });
      expect(deps.confirmAskPublication).not.toHaveBeenCalled();
    });

    it('refuses an autonomous ask of such a coin the same way', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, inscriptionOnAnotherSat(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(
        makeCreateAskIntent({ mode: 'autonomous' }),
        'mcp-nmh'
      );
      expect(result).toMatchObject({ ok: false, value: { reason: 'cat-utxo-refused' } });
    });
  });

  describe('happy paths', () => {
    it('returns an ask success on the happy path (manual mode, popup)', async () => {
      const result = await service.createAsk(makeCreateAskIntent(), 'popup');
      expect(result.ok).toBe(true);
      if (result.ok && result.value.kind === 'ask') {
        expect(result.value.ask.catId).toBe(VALID_CAT_ID);
        expect(result.value.ask.priceSats).toBe(100_000);
      } else {
        throw new Error('expected ask success');
      }
      expect(deps.confirmAskPublication).toHaveBeenCalledTimes(1);
    });

    it('returns an ask success on the happy path (autonomous mode, mcp-nmh)', async () => {
      // Over MCP an ask pays the account's own payment address.
      const result = await service.createAsk(
        makeCreateAskIntent({ mode: 'autonomous', paymentAddress: ACCOUNT_PAYMENT_ADDR }),
        'mcp-nmh'
      );
      expect(result.ok).toBe(true);
      if (result.ok && result.value.kind === 'ask') {
        expect(result.value.ask.catId).toBe(VALID_CAT_ID);
      } else {
        throw new Error('expected ask success');
      }
      // Autonomous mode skips user confirmation.
      expect(deps.confirmAskPublication).not.toHaveBeenCalled();
    });

    it('emits all four ask fields (catId, sellerUtxo, priceSats, paymentAddress)', async () => {
      const result = await service.createAsk(makeCreateAskIntent(), 'popup');
      if (result.ok && result.value.kind === 'ask') {
        expect(result.value.ask).toMatchObject({
          catId: VALID_CAT_ID,
          sellerUtxo: expect.objectContaining({
            txid: expect.any(String),
            vout: expect.any(Number),
          }),
          priceSats: 100_000,
          paymentAddress: ACCOUNT_PAYMENT_ADDR,
        });
      } else {
        throw new Error('expected ask success');
      }
    });
  });

  describe('over MCP the wallet publishes the ask to the orderbook itself', () => {
    /** An ask paying the account's own payment address, the only payout over MCP. */
    function ownPayoutIntent(overrides: Partial<Cat21CreateAskIntent> = {}) {
      return makeCreateAskIntent({ paymentAddress: ACCOUNT_PAYMENT_ADDR, ...overrides });
    }

    it.each([
      ['autonomous', 'autonomous' as const],
      ['manual', undefined],
    ])(
      '%s: a foreign payout address is refused before anyone is asked, nothing published',
      async (_label, mode) => {
        const result = await service.createAsk(
          makeCreateAskIntent({ mode, paymentAddress: p2wpkhMainnet.address }),
          'mcp-nmh'
        );
        expect(result).toMatchObject({
          ok: false,
          value: {
            reason: 'intent-invariant-violated',
            detail: expect.stringContaining('ask-payment-address-not-own'),
          },
        });
        expect(deps.confirmAskPublication).not.toHaveBeenCalled();
        expect(deps.publishAsk).not.toHaveBeenCalled();
      }
    );

    it('the sell form (popup transport) refuses another address, nothing confirmed or published', async () => {
      const result = await service.createAsk(
        makeCreateAskIntent({ paymentAddress: p2wpkhMainnet.address }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: expect.stringContaining('ask-payment-address-not-own'),
        },
      });
      expect(deps.confirmAskPublication).not.toHaveBeenCalled();
      expect(deps.publishAsk).not.toHaveBeenCalled();
    });

    it('autonomous: publishes once with the ask and the account ordinals address', async () => {
      const result = await service.createAsk(ownPayoutIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(true);
      const cat = defaultCatUtxo();
      expect(deps.publishAsk).toHaveBeenCalledTimes(1);
      expect(deps.publishAsk).toHaveBeenCalledWith({
        network: 'mainnet',
        catId: VALID_CAT_ID,
        sellerUtxo: { txid: cat.txid, vout: cat.vout },
        priceSats: 100_000,
        paymentAddress: ACCOUNT_PAYMENT_ADDR,
        ordinalsAddress: ACCOUNT_ORDINALS_ADDR,
      });
    });

    it('manual over MCP: publishes only after the person confirms', async () => {
      const order: string[] = [];
      deps = makeDeps({
        confirmAskPublication: vi.fn(() => {
          order.push('confirm');
          return Promise.resolve();
        }),
        publishAsk: vi.fn(() => {
          order.push('publish');
          return Promise.resolve();
        }),
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(ownPayoutIntent(), 'mcp-nmh');
      expect(result.ok).toBe(true);
      expect(order).toEqual(['confirm', 'publish']);
    });

    it('manual over MCP: a cancelled confirmation publishes nothing', async () => {
      deps = makeDeps({
        confirmAskPublication: vi.fn(() => Promise.reject(new Error('cancelled'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(ownPayoutIntent(), 'mcp-nmh');
      expect(result.ok).toBe(false);
      expect(deps.publishAsk).not.toHaveBeenCalled();
    });

    it('the popup transport leaves publishing to the sell form', async () => {
      const result = await service.createAsk(ownPayoutIntent(), 'popup');
      expect(result.ok).toBe(true);
      expect(deps.publishAsk).not.toHaveBeenCalled();
    });

    it('an ask the orderbook does not take is a typed denial, not a success', async () => {
      deps = makeDeps({
        publishAsk: vi.fn(() => Promise.reject(new Error('cats-bundle-drift'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(ownPayoutIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'broadcast-failed',
          detail: 'ask-publish-failed: cats-bundle-drift',
        },
      });
    });

    it('an account without an ordinals address publishes nothing and says why', async () => {
      deps = makeDeps({
        getAccountContext: vi.fn(() => ({ ...defaultAccountCtx(), ordinalsAddress: undefined })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(ownPayoutIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: expect.stringContaining('no-ordinals-address'),
        },
      });
      expect(deps.publishAsk).not.toHaveBeenCalled();
    });

    it('a coin the accept would refuse is never published', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, inscriptionOnAnotherSat(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(ownPayoutIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result).toMatchObject({ ok: false, value: { reason: 'cat-utxo-refused' } });
      expect(deps.publishAsk).not.toHaveBeenCalled();
    });

    it('a policy denial publishes nothing', async () => {
      deps = makeDeps({
        evaluateAgentPolicy: vi.fn(() => ({
          allowed: false as const,
          reason: 'floor-price-violation',
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(ownPayoutIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result).toMatchObject({ ok: false, value: { reason: 'policy-denied' } });
      expect(deps.publishAsk).not.toHaveBeenCalled();
    });

    it('manual over MCP without an ordinals address: refused before the person is asked', async () => {
      deps = makeDeps({
        getAccountContext: vi.fn(() => ({ ...defaultAccountCtx(), ordinalsAddress: undefined })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(ownPayoutIntent(), 'mcp-nmh');
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: expect.stringContaining('no-ordinals-address'),
        },
      });
      expect(deps.confirmAskPublication).not.toHaveBeenCalled();
      expect(deps.publishAsk).not.toHaveBeenCalled();
    });
  });

  describe('autonomous rejections surface as typed RPC denials (no downgrade)', () => {
    it('returns "transport-not-trusted-for-autonomous" on popup transport', async () => {
      const result = await service.createAsk(makeCreateAskIntent({ mode: 'autonomous' }), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('transport-not-trusted-for-autonomous');
      expect(deps.confirmAskPublication).not.toHaveBeenCalled();
    });

    it('returns "agent-disabled" when autonomous but agent mode off', async () => {
      deps = makeDeps({ agentMode: { enabled: false } });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(
        makeCreateAskIntent({ mode: 'autonomous' }),
        'mcp-nmh'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('agent-disabled');
    });

    it('returns "policy-denied" with detail when policy gate denies', async () => {
      deps = makeDeps({
        evaluateAgentPolicy: vi.fn(() => ({
          allowed: false as const,
          reason: 'floor-price-violation',
          detail: '100000 < 200000',
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(
        makeCreateAskIntent({ mode: 'autonomous' }),
        'mcp-nmh'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('policy-denied');
        expect(result.value.detail).toContain('floor-price-violation');
      }
    });
  });

  describe('intent-invariant violations bubble up as typed denials', () => {
    it('returns "intent-invariant-violated" on malformed catId', async () => {
      const result = await service.createAsk(
        makeCreateAskIntent({ catId: 'not-a-cat-id' }),
        'popup'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toContain('cat-id-malformed');
      }
    });

    it('returns "intent-invariant-violated" on bad payment address', async () => {
      const result = await service.createAsk(
        makeCreateAskIntent({ paymentAddress: 'not-an-address' }),
        'popup'
      );
      expect(result.ok).toBe(false);
      if (!result.ok)
        expect(result.value.detail).toContain('payment-address-not-a-bitcoin-address');
    });

    it('accepts a below-dust price (seller nets price + their cat UTXO, always >= dust)', async () => {
      // The SDK dropped the price-below-postage-floor gate: a below-dust PRICE is
      // legal because the seller is paid price + sellerInput.value, which always
      // clears dust. Low-price protection is the per-account agent-policy floor,
      // not a hard invariant.
      const result = await service.createAsk(makeCreateAskIntent({ priceSats: 100 }), 'popup');
      expect(result.ok).toBe(true);
    });

    it('returns "intent-invariant-violated" when wallet does not own the cat', async () => {
      deps = makeDeps({
        resolveCatUtxo: vi.fn(() => {
          throw new Error('cat not owned by active account');
        }),
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(makeCreateAskIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.detail).toContain('cat-utxo-resolve-failed');
    });
  });

  describe('publish flow', () => {
    it('returns "broadcast-failed" with ask-cancelled detail when user cancels in manual mode', async () => {
      deps = makeDeps({
        confirmAskPublication: vi.fn(() => Promise.reject(new Error('user cancelled'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.createAsk(makeCreateAskIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('broadcast-failed');
        expect(result.value.detail).toContain('ask-cancelled');
      }
    });

    it('does NOT call broadcast (asks never broadcast)', async () => {
      await service.createAsk(makeCreateAskIntent(), 'popup');
      expect(deps.broadcast).not.toHaveBeenCalled();
    });

    it('does NOT call signWithConfirmation or signSilently (no signature needed)', async () => {
      await service.createAsk(makeCreateAskIntent(), 'popup');
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('calls no signer, so nothing is booked (no satoshis leave the wallet)', async () => {
      await service.createAsk(makeCreateAskIntent(), 'popup');
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });
  });

  describe('pipeline ordering', () => {
    it('runs invariants BEFORE consulting the agent policy', async () => {
      await service.createAsk(makeCreateAskIntent({ catId: 'bad' }), 'popup');
      expect(deps.evaluateAgentPolicy).not.toHaveBeenCalled();
    });

    it('resolves mode BEFORE resolving the cat UTXO', async () => {
      // Autonomous over popup → mode reject → cat lookup skipped.
      await service.createAsk(makeCreateAskIntent({ mode: 'autonomous' }), 'popup');
      expect(deps.resolveCatUtxo).not.toHaveBeenCalled();
    });

    it('resolves cat UTXO BEFORE asking for manual confirmation', async () => {
      deps = makeDeps({
        resolveCatUtxo: vi.fn(() => {
          throw new Error('cat lookup failed');
        }),
      });
      service = new Cat21RpcService(deps);
      await service.createAsk(makeCreateAskIntent(), 'popup');
      expect(deps.confirmAskPublication).not.toHaveBeenCalled();
    });
  });

  it('passes a Cat21CreateAskIntent to evaluateAgentPolicy', async () => {
    await service.createAsk(
      makeCreateAskIntent({ mode: 'autonomous', priceSats: 250_000 }),
      'mcp-nmh'
    );
    expect(deps.evaluateAgentPolicy).toHaveBeenCalledTimes(1);
    const passedIntent = deps.evaluateAgentPolicy.mock.calls[0][0] as Cat21Intent;
    expect(passedIntent).toMatchObject({
      catId: VALID_CAT_ID,
      expectedCatIds: [VALID_CAT_ID],
      expectedInscriptionIds: [],
      priceSats: 250_000,
      mode: 'autonomous',
    });
  });
});

/**
 * The settle a signer returns for a bid: the bid's transaction with the
 * seller input (0) signed, serialized like a broadcastable tx. `sign` false
 * leaves input 0 unsigned; `swapInput0` spends another outpoint there.
 */
function settleOf(
  psbt: Uint8Array,
  opts: { sign?: boolean; swapInput0?: boolean; changeBuyerSignature?: boolean } = {}
): SignedTx {
  const bid = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true });
  const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
  for (let i = 0; i < bid.outputsLength; i++) tx.addOutput(bid.getOutput(i));
  for (let i = 0; i < bid.inputsLength; i++) {
    const input = bid.getInput(i);
    const txid = i === 0 && opts.swapInput0 ? new Uint8Array(32).fill(7) : input.txid;
    tx.addInput({ txid, index: input.index, witnessUtxo: input.witnessUtxo });
  }
  if (opts.sign !== false) {
    tx.updateInput(0, { finalScriptWitness: [new Uint8Array(71), new Uint8Array(33)] }, true);
  }
  for (let i = 1; i < bid.inputsLength; i++) {
    const buyerWitness = opts.changeBuyerSignature
      ? [new Uint8Array(71).fill(9), new Uint8Array(33)]
      : bid.getInput(i).finalScriptWitness;
    if (buyerWitness) tx.updateInput(i, { finalScriptWitness: buyerWitness }, true);
  }
  return { hex: hex.encode(tx.toBytes(true, true)), weight: 600 };
}

/** Deps for accepting a bid: the signer returns the signed settle of the offer it got. */
function makeAcceptDeps(overrides: Partial<Cat21RpcDeps> = {}): SpyDeps {
  return makeDeps({
    signWithConfirmation: vi.fn((psbt: Uint8Array) => Promise.resolve(settleOf(psbt))),
    signSilently: vi.fn((psbt: Uint8Array) => Promise.resolve(settleOf(psbt))),
    ...overrides,
  });
}

describe('Cat21RpcService.tradeNames: the gate’s names for the dialog, read only', () => {
  /** An ord inscription whose txid reads 'efcd…' from the end, as VALID_CAT_ID's does. */
  const EFCD_INSCRIPTION_ID = `${VALID_CAT_ID}i0`;

  function ask(
    expectedCatIds: string[],
    expectedInscriptionIds: string[] = [],
    catId: string = VALID_CAT_ID
  ) {
    return {
      kind: 'create_ask' as const,
      intent: {
        catId,
        priceSats: 50_000,
        paymentAddress: ACCOUNT_PAYMENT_ADDR,
        expectedCatIds,
        expectedInscriptionIds,
      },
    };
  }

  it('gives the names in canonical spelling and order: cats ascending, inscriptions in ord’s order', () => {
    const deps = makeDeps();
    const names = new Cat21RpcService(deps).tradeNames(
      ask(
        [BONUS_CAT_ID, VALID_CAT_ID.toUpperCase()],
        [EFCD_INSCRIPTION_ID.toUpperCase().replace('I', 'i'), OTHER_SAT_INSCRIPTION_ID]
      )
    );
    // Cat ids are lower-case hex, ascending. ord compares inscription txids by
    // their bytes in internal order, the displayed hex read from the end:
    // EFCD_INSCRIPTION_ID's txid reads 'efcd…', OTHER_SAT_INSCRIPTION_ID's
    // 'd3d3…', so the latter comes first.
    expect(names).toEqual({
      ok: true,
      names: {
        catIds: [VALID_CAT_ID, BONUS_CAT_ID],
        inscriptionIds: [OTHER_SAT_INSCRIPTION_ID, EFCD_INSCRIPTION_ID],
      },
    });
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    expect(deps.signSilently).not.toHaveBeenCalled();
  });

  it('refuses a cat named twice with the gate’s reason and the id', () => {
    const names = new Cat21RpcService(makeDeps()).tradeNames(ask([VALID_CAT_ID, VALID_CAT_ID]));
    expect(names).toEqual({
      ok: false,
      result: {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: expect.stringMatching(/^expected-cat-ids-duplicate/),
        },
      },
    });
  });

  it('refuses an inscription named twice with the gate’s reason and the id', () => {
    const names = new Cat21RpcService(makeDeps()).tradeNames(
      ask([VALID_CAT_ID], [OTHER_SAT_INSCRIPTION_ID, OTHER_SAT_INSCRIPTION_ID])
    );
    expect(names).toEqual({
      ok: false,
      result: {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: expect.stringMatching(/^expected-inscription-id-duplicate/),
        },
      },
    });
  });

  it('refuses a malformed cat id with the gate’s reason', () => {
    const names = new Cat21RpcService(makeDeps()).tradeNames(ask(['not-an-id'], [], 'not-an-id'));
    expect(names).toMatchObject({
      ok: false,
      result: { ok: false, value: { detail: expect.stringMatching(/^cat-id-malformed/) } },
    });
  });

  it('refuses a cat id spelled as cat21-ord’s key, with the gate’s reason', () => {
    const key = `${VALID_CAT_ID}i0`;
    const names = new Cat21RpcService(makeDeps()).tradeNames(ask([key], [], key));
    expect(names).toMatchObject({
      ok: false,
      result: {
        ok: false,
        value: { detail: expect.stringMatching(/^cat-id-has-inscription-suffix/) },
      },
    });
  });
});

// Build a real PSBT with the seller's cat input at index 0 and a
// payment output at index 1 matching the wallet's payment address.
function buildRealBidPsbt(): string {
  const tx = new btc.Transaction({ allowUnknownInputs: true });
  tx.addInput({
    txid: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
    index: 0,
    witnessUtxo: { script: p2trOrdinals.script, amount: 546n },
    sighashType: btc.SigHash.ALL,
  });
  tx.addOutputAddress(p2wpkhMainnet.address!, 546n, btc.NETWORK);
  tx.addOutputAddress(p2wpkhMainnet.address!, 100_000n, btc.NETWORK);
  return hex.encode(tx.toPSBT());
}

describe('Cat21RpcService.acceptBid', () => {
  let deps: SpyDeps;
  let service: Cat21RpcService;

  // Build a real PSBT with the seller's cat input at index 0 and a
  // payment output at index 1 matching the wallet's payment address.
  function buildRealBidPsbt(witnessUtxo = { script: p2trOrdinals.script, amount: 546n }): string {
    const tx = new btc.Transaction({ allowUnknownInputs: true });
    tx.addInput({
      txid: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
      index: 0,
      witnessUtxo,
      sighashType: btc.SigHash.ALL,
    });
    tx.addOutputAddress(p2wpkhMainnet.address!, 546n, btc.NETWORK);
    tx.addOutputAddress(p2wpkhMainnet.address!, 100_000n, btc.NETWORK);
    return hex.encode(tx.toPSBT());
  }

  function makeAcceptBidIntent(
    overrides: Partial<Cat21AcceptBidIntent> = {}
  ): Cat21AcceptBidIntent {
    return {
      bidPsbt: buildRealBidPsbt(),
      expectedCatId: VALID_CAT_ID,
      expectedCatIds: [VALID_CAT_ID],
      expectedInscriptionIds: [],
      expectedPriceSats: 100_000,
      expectedSellerUtxo: {
        txid: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
        vout: 0,
      },
      ...overrides,
    };
  }

  beforeEach(() => {
    deps = makeAcceptDeps();
    service = new Cat21RpcService(deps);
  });

  it('a coin already spent: the bid is not accepted, and nothing is signed or sent', async () => {
    deps = makeAcceptDeps({ catUtxoContent: spentCoinPort() });
    service = new Cat21RpcService(deps);
    for (const mode of ['manual', 'autonomous'] as const) {
      expectSpentRefused(
        await service.acceptBid(makeAcceptBidIntent({ mode }), 'popup'),
        deps,
        'The coin this bid asks for has already been spent, so the bid cannot be accepted.'
      );
    }
  });

  describe('the seller confirms what leaves with the coin', () => {
    /** A statement about the runes, ending with the bid's buyer output (output 0) named in full. */
    const BUYER_STATEMENT_END = new RegExp(
      `UNCOMMON•GOODS 2500${NBSP}.*goes to the buyer \\(${p2wpkhMainnet.address ?? 'no address'}\\)\\.$`,
      'u'
    );
    function runesDeps() {
      return makeAcceptDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve({
              ...catAt(outpoint),
              runeNames: ['UNCOMMON•GOODS'],
              runeBalances: { 'UNCOMMON•GOODS': { amount: '2500', divisibility: 0, symbol: null } },
            })
          ),
        },
      });
    }

    it('an agent’s refusal carries the seller’s request word for word (consentFacts)', async () => {
      deps = runesDeps();
      service = new Cat21RpcService(deps);
      const request = (await service.acceptBidConsent(makeAcceptBidIntent()))?.request;
      if (!request) throw new Error('expected the dialog to ask');
      const result = await service.acceptBid(
        makeAcceptBidIntent({ mode: 'autonomous' }),
        'mcp-nmh'
      );
      if (result.ok) throw new Error('expected the autonomous accept to be refused');
      expect(result.value.consentFacts).toEqual({
        code: 'runes',
        userMessage: result.value.detail,
        userMessageCounts: [],
        requests: [request],
        landingInfo: [],
        landingInfoDetails: [],
      });
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('a refusal no confirmation lifts carries no consentFacts (an item away from the first sat)', async () => {
      deps = makeAcceptDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, inscriptionOnAnotherSat(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({
          mode: 'autonomous',
          expectedInscriptionIds: [OTHER_SAT_INSCRIPTION_ID],
        }),
        'mcp-nmh'
      );
      if (result.ok) throw new Error('expected the accept to be refused');
      expect(result.value.reason).toBe('cat-utxo-refused');
      expect(result.value.consentFacts).toBeUndefined();
    });

    it('names the runes and where the bid sends them', async () => {
      deps = runesDeps();
      service = new Cat21RpcService(deps);
      const request = (await service.acceptBidConsent(makeAcceptBidIntent()))?.request;
      expect(request).toMatchObject({ action: 'accept-bid', role: 'seller-utxo', reason: 'runes' });
      expect(request?.statements).toEqual([expect.stringMatching(BUYER_STATEMENT_END)]);
    });

    it('signs with the confirmation, refuses without it', async () => {
      deps = runesDeps();
      service = new Cat21RpcService(deps);
      const request = (await service.acceptBidConsent(makeAcceptBidIntent()))?.request;
      if (!request) throw new Error('expected a request');
      const refused = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(refused).toMatchObject({
        ok: false,
        value: { reason: 'cat-utxo-refused', catUtxoRefused: { reason: 'runes' } },
      });
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      const accepted = await service.acceptBid(makeAcceptBidIntent(), 'popup', [
        { token: request.token },
      ]);
      expect(accepted).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
      expect(deps.signWithConfirmation).toHaveBeenCalled();
    });

    it('signs a manual accept that came over the native host with the seller’s confirmation from the dialog', async () => {
      deps = runesDeps();
      service = new Cat21RpcService(deps);
      const intent = makeAcceptBidIntent({ mode: 'manual' });
      const request = (await service.acceptBidConsent(intent))?.request;
      if (!request) throw new Error('expected a request');
      const result = await service.acceptBid(intent, 'mcp-nmh', [{ token: request.token }]);
      expect(result).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
      expect(deps.signWithConfirmation).toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('denies a confirmation on an autonomous accept before signing', async () => {
      deps = runesDeps();
      service = new Cat21RpcService(deps);
      const request = (await service.acceptBidConsent(makeAcceptBidIntent()))?.request;
      if (!request) throw new Error('expected a request');
      vi.mocked(deps.catUtxoContent.inspectCatUtxo).mockClear();
      const result = await service.acceptBid(
        makeAcceptBidIntent({ mode: 'autonomous' }),
        'mcp-nmh',
        [{ token: request.token }]
      );
      expect(result.ok ? '' : result.value.detail).toMatch(/^asset-consent-not-allowed/);
      expect(deps.catUtxoContent.inspectCatUtxo).not.toHaveBeenCalled();
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('builds the request from a fresh read of the coin, never from the request’s payload', async () => {
      // Each request reads the coin again: a rune that turns up between two
      // dialogs is in the second request's statements.
      let runes = false;
      deps = makeAcceptDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(
              runes
                ? {
                    ...catAt(outpoint),
                    runeNames: ['UNCOMMON•GOODS'],
                    runeBalances: {
                      'UNCOMMON•GOODS': { amount: '2500', divisibility: 0, symbol: null },
                    },
                  }
                : catAt(outpoint)
            )
          ),
        },
      });
      service = new Cat21RpcService(deps);
      expect(await service.acceptBidConsent(makeAcceptBidIntent())).toBeNull();
      runes = true;
      expect((await service.acceptBidConsent(makeAcceptBidIntent()))?.request?.statements).toEqual([
        expect.stringMatching(BUYER_STATEMENT_END),
      ]);
      // A payload carrying its own confirmations or statements is no intent:
      // the gate refuses it, so no request is built from it.
      const payload = {
        ...makeAcceptBidIntent(),
        assetConsents: [{ token: 'ab'.repeat(32) }],
        statements: ['I know that nothing leaves.'],
      };
      expect(await service.acceptBidConsent(payload)).toBeNull();
    });

    it('has no request for a refusal no confirmation lifts (an item away from the first sat)', async () => {
      deps = makeAcceptDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, inscriptionOnAnotherSat(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      expect(
        await service.acceptBidConsent(
          makeAcceptBidIntent({ expectedInscriptionIds: [OTHER_SAT_INSCRIPTION_ID] })
        )
      ).toBeNull();
    });
  });

  describe('a rare sat on the seller’s coin', () => {
    const COIN_SATS = 10_000;
    const BUYER_ADDRESS = p2wpkhMainnet.address ?? 'no address';
    /** Block 9's first sat, `offset` sats into the coin. */
    function rareSatAt(offset: number) {
      return { ...RARE_SAT, offset };
    }
    function depsWith(content: Partial<CatUtxoContent>) {
      deps = makeAcceptDeps({
        resolveCatUtxo: vi.fn(() => ({ ...defaultCatUtxo(), value: COIN_SATS })),
        validateBidPsbt: vi.fn(
          (): Cat21BidValidation => ({
            ok: true,
            pricePaidSats: 100_000,
            postageSats: 546,
            sellerInputValueSats: COIN_SATS,
            buyerAddresses: [BUYER_ADDRESS],
          })
        ),
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve({ ...catAt(outpoint), valueSats: COIN_SATS, ...content })
          ),
        },
      });
      service = new Cat21RpcService(deps);
    }
    /** A bid for the coin whose buyer takes its first 546 sats; the rest comes back with the price. */
    function bidOnTheCoin(overrides: Partial<Cat21AcceptBidIntent> = {}, buyer = BUYER_ADDRESS) {
      const tx = new btc.Transaction({ allowUnknownInputs: true });
      const { txid, vout } = makeAcceptBidIntent(overrides).expectedSellerUtxo;
      tx.addInput({
        txid,
        index: vout,
        witnessUtxo: { script: p2trOrdinals.script, amount: BigInt(COIN_SATS) },
        sighashType: btc.SigHash.ALL,
      });
      tx.addOutputAddress(buyer, 546n, btc.NETWORK);
      tx.addOutputAddress(ACCOUNT_PAYMENT_ADDR, BigInt(100_000 + COIN_SATS), btc.NETWORK);
      return makeAcceptBidIntent({ bidPsbt: hex.encode(tx.toPSBT()), ...overrides });
    }

    it('goes to the buyer: the dialog and the click ask for the same tick', async () => {
      depsWith({ rareSats: [rareSatAt(300)] });
      const consent = await service.acceptBidConsent(bidOnTheCoin());
      expect(consent).toMatchObject({
        request: {
          reason: 'rare-sats',
          statements: [
            keepNumbersOnOneLine(
              `I know that the uncommon sat from block 9 goes to the buyer (${BUYER_ADDRESS}).`
            ),
          ],
        },
        stays: [],
      });
      const refused = await service.acceptBid(bidOnTheCoin(), 'popup');
      expect(refused).toMatchObject({
        ok: false,
        value: { reason: 'cat-utxo-refused', catUtxoRefused: { reason: 'rare-sats' } },
      });
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      const accepted = await service.acceptBid(bidOnTheCoin(), 'popup', [
        { token: consent?.request?.token ?? '' },
      ]);
      expect(accepted).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
    });

    it('comes back with the price: nothing to confirm, and the line that says so', async () => {
      depsWith({ rareSats: [rareSatAt(5_000)] });
      expect(await service.acceptBidConsent(bidOnTheCoin())).toEqual({
        request: null,
        stays: [
          {
            text: keepNumbersOnOneLine(
              'The uncommon sat from block 9 is not lost: it stays yours.'
            ),
            counts: [],
          },
        ],
      });
      const accepted = await service.acceptBid(bidOnTheCoin(), 'popup');
      expect(accepted).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
    });

    describe('the tick for more rare sats than the scan lists', () => {
      const HERE = {
        txid: defaultCatUtxo().txid,
        vout: 0,
        to: BUYER_ADDRESS,
      };
      /** A transfer and an accepted bid of the cat on `coin`, all else the same. */
      const actions = {
        async transfer({ txid, vout, to }: typeof HERE, consents?: { token: string }[]) {
          depsWith({ rareSats: [rareSatAt(300)], moreRareSats: true });
          deps.resolveCatUtxo.mockReturnValue({
            ...defaultCatUtxo(),
            txid,
            vout,
            value: COIN_SATS,
          });
          deps.catUtxoContent.inspectCatUtxo = vi.fn((outpoint: string) =>
            Promise.resolve(
              outpoint === `${txid}:${vout}`
                ? {
                    ...catAt(outpoint),
                    valueSats: COIN_SATS,
                    rareSats: [rareSatAt(300)],
                    moreRareSats: true,
                  }
                : NOTHING_PLACED
            )
          );
          const intent = makeTransferIntent({ recipient: to });
          const state = await simulateFundingPreview(intent, deps, null);
          if (!('picker' in state)) throw new Error(`expected a preview, got ${state.status}`);
          return {
            token: state.assetConsentRequest?.token,
            result:
              consents &&
              (await service.transfer(intent, 'popup', fundingPreviewCoin(state), consents)),
          };
        },
        async accept({ txid, vout, to }: typeof HERE, consents?: { token: string }[]) {
          depsWith({ rareSats: [rareSatAt(300)], moreRareSats: true });
          deps.resolveCatUtxo.mockReturnValue({
            ...defaultCatUtxo(),
            txid,
            vout,
            value: COIN_SATS,
          });
          deps.validateBidPsbt.mockReturnValue({
            ok: true,
            pricePaidSats: 100_000,
            postageSats: 546,
            sellerInputValueSats: COIN_SATS,
            buyerAddresses: [to],
          });
          const intent = bidOnTheCoin({ expectedSellerUtxo: { txid, vout } }, to);
          return {
            token: (await service.acceptBidConsent(intent))?.request?.token,
            result: consents && (await service.acceptBid(intent, 'popup', consents)),
          };
        },
      };
      const OTHER_ADDRESS =
        btc.p2wpkh(
          hex.decode('02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'),
          btc.NETWORK
        ).address ?? 'no address';
      const elsewhere: [string, Partial<typeof HERE>][] = [
        ['another transaction', { txid: 'ad'.repeat(32) }],
        ['another output of the same transaction', { vout: 1 }],
        ['another destination', { to: OTHER_ADDRESS }],
      ];
      const both = ['transfer', 'accept'] as const;

      /** Neither the signer, which books before it signs, nor the network was asked. */
      function expectNothingDone(result: Cat21RpcResult | undefined) {
        expect(result).toMatchObject({ ok: false, value: { reason: 'cat-utxo-refused' } });
        expect(deps.signWithConfirmation).not.toHaveBeenCalled();
        expect(deps.signSilently).not.toHaveBeenCalled();
        expect(deps.broadcast).not.toHaveBeenCalled();
      }

      it.each(both)('%s: counts for the coin and the destination it was given for', async kind => {
        const { token } = await actions[kind](HERE);
        if (!token) throw new Error('expected something to confirm');
        const { result } = await actions[kind](HERE, [{ token }]);
        expect(result).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
      });

      it.each(both.flatMap(kind => elsewhere.map(([name, over]) => [kind, name, over] as const)))(
        '%s: does not count for %s',
        async (kind, _name, over) => {
          const { token } = await actions[kind](HERE);
          if (!token) throw new Error('expected something to confirm');
          const other = await actions[kind]({ ...HERE, ...over }, [{ token }]);
          expect(other.token).toMatch(/^[0-9a-f]{64}$/u);
          expect(other.token).not.toBe(token);
          expectNothingDone(other.result);
        }
      );

      it.each([
        ['transfer', 'accept'],
        ['accept', 'transfer'],
      ] as const)('given for %s: does not count for %s of the same coin', async (given, asked) => {
        const { token } = await actions[given](HERE);
        if (!token) throw new Error('expected something to confirm');
        const other = await actions[asked](HERE, [{ token }]);
        expect(other.token).not.toBe(token);
        expectNothingDone(other.result);
      });
    });

    it('an agent’s refusal lists the rare sats, and says when there are more', async () => {
      const rareSats = [rareSatAt(300)];
      for (const moreRareSats of [false, true]) {
        depsWith({ rareSats, moreRareSats });
        const result = await service.acceptBid(bidOnTheCoin({ mode: 'autonomous' }), 'mcp-nmh');
        expect(result).toMatchObject({
          ok: false,
          value: { catUtxoRefused: { reason: 'rare-sats', rareSats, moreRareSats } },
        });
        expect(deps.signSilently).not.toHaveBeenCalled();
      }
    });
  });

  describe('acceptBidProceeds: what the dialog says the person receives', () => {
    function validatorPaying(pricePaidSats: number, postageSats = 546, sellerInputValueSats = 546) {
      return vi.fn(
        (): Cat21BidValidation => ({
          ok: true,
          pricePaidSats,
          postageSats,
          sellerInputValueSats,
          buyerAddresses: [BID_BUYER],
        })
      );
    }

    it('is what the bid pays, more than the floor when it pays more', () => {
      const floor = makeAcceptBidIntent().expectedPriceSats;
      deps = makeAcceptDeps({ validateBidPsbt: validatorPaying(floor + 20_000) });
      expect(new Cat21RpcService(deps).acceptBidProceeds(makeAcceptBidIntent())).toEqual({
        pricePaidSats: floor + 20_000,
        sellerInputValueSats: 546,
      });
    });

    it("pays back the seller input's value, not output 0's, when the two differ", () => {
      // Output 0 (where the cat lands for the buyer) holds 400, the seller's
      // coin 546; output 1 pays the price plus the 546.
      const floor = makeAcceptBidIntent().expectedPriceSats;
      deps = makeAcceptDeps({ validateBidPsbt: validatorPaying(floor, 400, 546) });
      expect(new Cat21RpcService(deps).acceptBidProceeds(makeAcceptBidIntent())).toEqual({
        pricePaidSats: floor,
        sellerInputValueSats: 546,
      });
    });

    it('SEAM, real SDK validator: a bid landing the cat on 400 sats pays back the 546-sat seller coin', () => {
      // Load-bearing: the only test that runs acceptBidProceeds against the
      // real validator, so a service handing on output 0 (postageSats) as the
      // seller input is caught on a real bid, not only on a stub.
      const sellerUtxo = { txid: 'fe'.repeat(32), vout: 0 };
      const price = 100_000;
      const tx = new btc.Transaction({ lockTime: 21, allowUnknownInputs: true });
      tx.addInput({
        txid: sellerUtxo.txid,
        index: sellerUtxo.vout,
        witnessUtxo: { script: p2wpkhAccount.script, amount: 546n },
      });
      tx.addInput({
        txid: 'ab'.repeat(32),
        index: 1,
        witnessUtxo: { script: p2wpkhMainnet.script, amount: 200_000n },
      });
      tx.addOutputAddress(p2wpkhMainnet.address!, 400n, btc.NETWORK);
      tx.addOutputAddress(ACCOUNT_PAYMENT_ADDR, BigInt(price) + 546n, btc.NETWORK);
      // The buyer's finalised input, set last: a finalised input freezes the outputs.
      tx.updateInput(1, {
        finalScriptWitness: [new Uint8Array([0x30, 0x01]), new Uint8Array(33)],
      });
      deps = makeAcceptDeps({ validateBidPsbt: validateBidPsbtWithSdk });
      const intent = makeAcceptBidIntent({
        bidPsbt: hex.encode(tx.toPSBT()),
        expectedPriceSats: price,
        expectedSellerUtxo: sellerUtxo,
      });
      expect(new Cat21RpcService(deps).acceptBidProceeds(intent)).toEqual({
        pricePaidSats: price,
        sellerInputValueSats: 546,
      });
    });

    it('is null for a bid acceptBid refuses: one that pays less, or one the SDK rejects', () => {
      const floor = makeAcceptBidIntent().expectedPriceSats;
      deps = makeAcceptDeps({ validateBidPsbt: validatorPaying(floor - 1) });
      expect(new Cat21RpcService(deps).acceptBidProceeds(makeAcceptBidIntent())).toBeNull();
      deps = makeAcceptDeps({
        validateBidPsbt: vi.fn(
          (): Cat21BidValidation => ({ ok: false, reason: 'wrong-price', detail: 'x' })
        ),
      });
      expect(new Cat21RpcService(deps).acceptBidProceeds(makeAcceptBidIntent())).toBeNull();
    });
  });

  // The orderbook form of cat21_accept_bid: the bid comes from the orderbook,
  // which is untrusted. It runs through the same checks as a pasted bid, with
  // the real SDK validator, and a bid that does not pay what the orderbook
  // claims, or pays someone else, is refused before anything signs.
  describe('orderbook form: the orderbook is untrusted', () => {
    // Where the deps' cat21-ord has the cat.
    const SELLER_UTXO = { txid: 'fedcba9876543210'.repeat(4), vout: 0 };
    const CLAIMED_SATS = 100_000;

    function orderbookBid(paidSats: number, payTo: string): string {
      const tx = new btc.Transaction({ lockTime: 21, allowUnknownInputs: true });
      tx.addInput({
        txid: SELLER_UTXO.txid,
        index: SELLER_UTXO.vout,
        witnessUtxo: { script: p2trOrdinals.script, amount: 546n },
      });
      tx.addInput({
        txid: 'ab'.repeat(32),
        index: 1,
        witnessUtxo: { script: p2wpkhMainnet.script, amount: 200_000n },
      });
      tx.addOutputAddress(p2wpkhMainnet.address!, 546n, btc.NETWORK);
      tx.addOutputAddress(payTo, BigInt(paidSats) + 546n, btc.NETWORK);
      // The buyer's finalised input, set last: a finalised input freezes the outputs.
      tx.updateInput(1, {
        finalScriptWitness: [new Uint8Array([0x30, 0x01]), new Uint8Array(33)],
      });
      return base64.encode(tx.toPSBT());
    }

    async function acceptFromOrderbook(psbtBase64: string, mode: 'manual' | 'autonomous') {
      const resolution = await resolveAcceptBid(
        {
          catId: VALID_CAT_ID,
          bidSats: CLAIMED_SATS,
          expectedCatIds: [VALID_CAT_ID],
          expectedInscriptionIds: [],
          mode,
        },
        {
          walletNetwork: () => Promise.resolve('mainnet'),
          catSatpoint: () => Promise.resolve(`${SELLER_UTXO.txid}:${SELLER_UTXO.vout}:0`),
          bidsOnOutpoint: () =>
            Promise.resolve([
              {
                id: '0b7f8a9e-1c2d-4e5f-8a6b-7c8d9e0f1a2b',
                network: 'mainnet',
                catTxid: SELLER_UTXO.txid,
                catVout: SELLER_UTXO.vout,
                bidSats: CLAIMED_SATS,
                psbtBase64,
                createdAt: '2026-12-16T21:00:00.000Z',
              },
            ]),
        }
      );
      if (!resolution.ok) throw new Error('the orderbook bid did not resolve');
      deps = makeAcceptDeps({ validateBidPsbt: validateBidPsbtWithSdk });
      service = new Cat21RpcService(deps);
      return service.acceptBid(resolution.intent, mode === 'autonomous' ? 'mcp-nmh' : 'popup');
    }

    it('accepts an honest orderbook bid (control: the refusals below are the manipulation)', async () => {
      const result = await acceptFromOrderbook(
        orderbookBid(CLAIMED_SATS, ACCOUNT_PAYMENT_ADDR),
        'autonomous'
      );
      expect(result).toEqual({ ok: true, value: expect.anything() });
      expect(deps.signSilently).toHaveBeenCalledTimes(1);
    });

    it.each(['manual', 'autonomous'] as const)(
      '%s: refuses a bid that pays less than the orderbook claims, before signing',
      async mode => {
        const result = await acceptFromOrderbook(
          orderbookBid(CLAIMED_SATS - 10_000, ACCOUNT_PAYMENT_ADDR),
          mode
        );
        expect(result).toEqual({
          ok: false,
          value: { reason: 'inbound-bid-mismatch', detail: 'wrong-price: 90000 < 100000' },
        });
        expect(deps.signWithConfirmation).not.toHaveBeenCalled();
        expect(deps.signSilently).not.toHaveBeenCalled();
        expect(deps.broadcast).not.toHaveBeenCalled();
      }
    );

    it.each(['manual', 'autonomous'] as const)(
      '%s: refuses a bid that pays the price to another address, before signing',
      async mode => {
        const result = await acceptFromOrderbook(
          orderbookBid(CLAIMED_SATS, p2wpkhMainnet.address!),
          mode
        );
        expect(result).toEqual({
          ok: false,
          value: {
            reason: 'inbound-bid-mismatch',
            detail: expect.stringMatching(
              new RegExp(`^payment-output-wrong-address: expected ${ACCOUNT_PAYMENT_ADDR}, got `)
            ),
          },
        });
        expect(deps.signWithConfirmation).not.toHaveBeenCalled();
        expect(deps.signSilently).not.toHaveBeenCalled();
        expect(deps.broadcast).not.toHaveBeenCalled();
      }
    );
  });

  describe('policy counterparties', () => {
    it('hands the buyers the validated bid names to the policy gate', async () => {
      // The allowlist checks who receives the outputs that are not the
      // seller's payment; only the SDK validator names them.
      deps = makeAcceptDeps({
        validateBidPsbt: vi.fn(
          (): Cat21BidValidation => ({
            ok: true,
            pricePaidSats: 100_000,
            postageSats: 546,
            sellerInputValueSats: 546,
            buyerAddresses: ['buyer-landing-address', 'buyer-change-address'],
          })
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(true);
      expect(deps.evaluateAgentPolicy).toHaveBeenCalledWith(
        expect.objectContaining({ expectedPriceSats: 100_000 }),
        { counterpartyAddresses: ['buyer-landing-address', 'buyer-change-address'] }
      );
    });

    it('denies with the gate reason when a named buyer is not allowed, and signs nothing', async () => {
      deps = makeAcceptDeps({
        evaluateAgentPolicy: vi.fn(() => ({
          allowed: false as const,
          reason: 'counterparty-not-allowed',
          detail: BID_BUYER,
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result).toMatchObject({ ok: false, value: { reason: 'policy-denied' } });
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });
  });

  describe('happy paths', () => {
    it('accepts a bid in manual mode through popup-confirm signer', async () => {
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(true);
      if (result.ok && result.value.kind === 'broadcast') {
        expect(result.value.txid).toBe('tx-abc');
      } else {
        throw new Error('expected broadcast success');
      }
      expect(deps.signWithConfirmation).toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('accepts a bid in autonomous mode through silent signer', async () => {
      const result = await service.acceptBid(
        makeAcceptBidIntent({ mode: 'autonomous' }),
        'mcp-nmh'
      );
      expect(result.ok).toBe(true);
      expect(deps.signSilently).toHaveBeenCalled();
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it('signs the sale as a cat-sale, which books nothing (accepting is a receive, not a spend)', async () => {
      // The seller's BTC outflow is zero (ord's balance_change == amount is a
      // receive; the buyer funds the fee), so the signer's booking, own inputs
      // minus what returns to the payment address, is zero: background-signer
      // spec "a sale books nothing".
      await service.acceptBid(makeAcceptBidIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(deps.signSilently).toHaveBeenCalledTimes(1);
      expect(deps.signSilently.mock.calls[0][2]).toMatchObject({ kind: 'cat-sale' });
    });
  });

  describe('autonomous rejections surface as typed RPC denials (no downgrade)', () => {
    it('returns "transport-not-trusted-for-autonomous" on popup transport', async () => {
      const result = await service.acceptBid(makeAcceptBidIntent({ mode: 'autonomous' }), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('transport-not-trusted-for-autonomous');
    });

    it('returns "agent-disabled" when autonomous but agent mode off', async () => {
      deps = makeAcceptDeps({ agentMode: { enabled: false } });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({ mode: 'autonomous' }),
        'mcp-nmh'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('agent-disabled');
    });

    it('returns "policy-denied" when policy gate denies', async () => {
      deps = makeAcceptDeps({
        evaluateAgentPolicy: vi.fn(() => ({
          allowed: false as const,
          reason: 'counterparty-not-allowed',
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({ mode: 'autonomous' }),
        'mcp-nmh'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('policy-denied');
    });
  });

  describe('intent-invariant violations bubble up as typed denials', () => {
    it('returns "intent-invariant-violated" on malformed expectedCatId', async () => {
      const result = await service.acceptBid(
        makeAcceptBidIntent({ expectedCatId: 'bad' }),
        'popup'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('intent-invariant-violated');
        expect(result.value.detail).toContain('expected-cat-id-malformed');
      }
    });

    it('returns "intent-invariant-violated" on a payload that is not a parseable PSBT', async () => {
      const result = await service.acceptBid(makeAcceptBidIntent({ bidPsbt: 'deadbeef' }), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.detail).toContain('bid-psbt-missing-magic-bytes');
    });

    it('returns "intent-invariant-violated" when wallet cannot resolve the cat UTXO', async () => {
      deps = makeAcceptDeps({
        resolveCatUtxo: vi.fn(() => {
          throw new Error('cat not owned');
        }),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.detail).toContain('cat-utxo-resolve-failed');
    });
  });

  it.each([
    ['an accept in the dialog', 'manual', 'popup'],
    ['an accept of an agent', 'autonomous', 'mcp-nmh'],
  ] as const)(
    'nothing is asked between the signature and the sending of %s',
    async (_, mode, transport) => {
      const askedAfterSigning = watchAfterSigning(deps);
      const result = await service.acceptBid(makeAcceptBidIntent({ mode }), transport);
      expect(result.ok).toBe(true);
      expect(askedAfterSigning()).toEqual(['broadcast']);
    }
  );

  describe('inbound-bid-mismatch', () => {
    it('returns "inbound-bid-mismatch" when cat21-ord disagrees with intent.expectedSellerUtxo', async () => {
      deps = makeAcceptDeps({
        resolveCatUtxo: vi.fn(() => ({
          txid: '00'.repeat(32),
          vout: 9,
          value: 546,
          scriptPubKey: p2wpkhMainnet.script,
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('inbound-bid-mismatch');
        expect(result.value.detail).toContain('disagrees with on-chain cat location');
      }
    });

    it('returns "inbound-bid-mismatch" when SDK validator rejects the PSBT', async () => {
      deps = makeAcceptDeps({
        validateBidPsbt: vi.fn(
          (): Cat21BidValidation => ({
            ok: false,
            reason: 'payment-output-wrong-address',
            detail: 'expected bc1qfoo, got bc1qbar',
          })
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('inbound-bid-mismatch');
        expect(result.value.detail).toContain('payment-output-wrong-address');
      }
    });

    it('returns "inbound-bid-mismatch" with reason=wrong-price when buyer underpays', async () => {
      deps = makeAcceptDeps({
        validateBidPsbt: vi.fn(
          (): Cat21BidValidation => ({
            ok: true,
            pricePaidSats: 90_000,
            postageSats: 546,
            sellerInputValueSats: 546,
            buyerAddresses: [BID_BUYER],
          })
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('inbound-bid-mismatch');
        expect(result.value.detail).toContain('wrong-price');
      }
    });

    // WAL HARD RULE #12: an accept-bid intent mismatch is a hard error in BOTH
    // modes. The autonomous path signs without a prompt, so it is the one where
    // a missed mismatch would sell a cat silently.
    it.each([
      [
        'cat21-ord disagrees with intent.expectedSellerUtxo',
        (): Partial<Cat21RpcDeps> => ({
          resolveCatUtxo: vi.fn(() => ({
            txid: '00'.repeat(32),
            vout: 9,
            value: 546,
            scriptPubKey: p2wpkhMainnet.script,
          })),
        }),
        'disagrees with on-chain cat location',
      ],
      [
        'the SDK validator rejects the PSBT',
        (): Partial<Cat21RpcDeps> => ({
          validateBidPsbt: vi.fn(
            (): Cat21BidValidation => ({
              ok: false,
              reason: 'payment-output-wrong-address',
              detail: 'expected bc1qfoo, got bc1qbar',
            })
          ),
        }),
        'payment-output-wrong-address',
      ],
      [
        'the buyer underpays',
        (): Partial<Cat21RpcDeps> => ({
          validateBidPsbt: vi.fn(
            (): Cat21BidValidation => ({
              ok: true,
              pricePaidSats: 90_000,
              postageSats: 546,
              sellerInputValueSats: 546,
              buyerAddresses: [BID_BUYER],
            })
          ),
        }),
        'wrong-price',
      ],
    ])(
      'AUTONOMOUS: denies inbound-bid-mismatch when %s, never signs silently',
      async (_case, overrides, detail) => {
        deps = makeAcceptDeps(overrides());
        service = new Cat21RpcService(deps);
        const result = await service.acceptBid(
          makeAcceptBidIntent({ mode: 'autonomous' }),
          'mcp-nmh'
        );
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.value.reason).toBe('inbound-bid-mismatch');
          expect(result.value.detail).toContain(detail);
        }
        expect(deps.signSilently).not.toHaveBeenCalled();
        expect(deps.broadcast).not.toHaveBeenCalled();
      }
    );

    it.each(
      (['manual', 'autonomous'] as const).flatMap(mode => [
        { mode, field: 'script', coin: { script: p2wpkhAccount.script, amount: 546n } },
        { mode, field: 'value', coin: { script: p2trOrdinals.script, amount: 547n } },
      ])
    )(
      '$mode: refuses a bid whose cat coin has another $field than the coin on the chain, before signing',
      async ({ mode, coin }) => {
        const result = await service.acceptBid(
          makeAcceptBidIntent({ bidPsbt: buildRealBidPsbt(coin), mode }),
          mode === 'manual' ? 'popup' : 'mcp-nmh'
        );
        expect(result).toMatchObject({
          ok: false,
          value: {
            reason: 'inbound-bid-mismatch',
            detail: expect.stringContaining('names another script or value for the cat coin'),
          },
        });
        expect(deps.evaluateAgentPolicy).not.toHaveBeenCalled();
        expect(deps.signSilently).not.toHaveBeenCalled();
        expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      }
    );

    describe('a bid with the witness UTXO and the previous transaction of the cat coin', () => {
      const chainSats = 546n;
      const kinds = [
        { kind: 'P2TR', script: p2trOrdinals.script },
        { kind: 'P2WPKH', script: p2wpkhAccount.script },
      ];

      function intentNaming(script: Uint8Array, named: { witness: bigint; parent: bigint }) {
        const parent = new btc.Transaction();
        parent.addOutput({ script, amount: named.parent });
        // Final, because only a final transaction has its txid.
        parent.addInput({
          txid: '11'.repeat(32),
          index: 0,
          finalScriptWitness: [new Uint8Array(1)],
        });
        const coin = { txid: parent.id, vout: 0 };
        const tx = new btc.Transaction();
        tx.addInput({
          txid: coin.txid,
          index: coin.vout,
          nonWitnessUtxo: parent.unsignedTx,
          witnessUtxo: { script, amount: named.parent },
        });
        tx.addOutputAddress(p2wpkhMainnet.address!, chainSats, btc.NETWORK);
        tx.addOutputAddress(ACCOUNT_PAYMENT_ADDR, 100_000n + chainSats, btc.NETWORK);
        // btc-signer adds only a pair that agrees, so the witness UTXO is set in the raw PSBT.
        const raw = RawPSBTV0.decode(tx.toPSBT(0));
        raw.inputs[0] = { ...raw.inputs[0], witnessUtxo: { script, amount: named.witness } };
        deps = makeAcceptDeps({
          resolveCatUtxo: vi.fn(() => ({
            ...coin,
            value: Number(chainSats),
            scriptPubKey: script,
          })),
          catUtxoContent: {
            inspectCatUtxo: vi.fn((outpoint: string) => Promise.resolve(catAt(outpoint))),
          },
        });
        service = new Cat21RpcService(deps);
        return makeAcceptBidIntent({
          bidPsbt: hex.encode(RawPSBTV0.encode(raw)),
          expectedSellerUtxo: coin,
        });
      }

      it.each(kinds)(
        '$kind: accepts it when both name the coin on the chain',
        async ({ script }) => {
          const intent = intentNaming(script, { witness: chainSats, parent: chainSats });
          expect(service.acceptBidRefusal(intent)).toBeNull();
          expect(await service.acceptBid(intent, 'popup')).toMatchObject({ ok: true });
        }
      );

      it.each(
        kinds.flatMap(kind => [
          { ...kind, field: 'witness UTXO', named: { witness: 9_000n, parent: chainSats } },
          { ...kind, field: 'previous transaction', named: { witness: chainSats, parent: 9_000n } },
        ])
      )(
        '$kind: refuses it before the click and before signing when the $field names another value',
        async ({ script, named }) => {
          const intent = intentNaming(script, named);
          const refusal = {
            reason: 'inbound-bid-mismatch',
            detail:
              'seller-coin-mismatch: the bid names another script or value for the cat coin than the chain has',
          };
          expect(service.acceptBidRefusal(intent)).toEqual(refusal);
          expect(service.acceptBidProceeds(intent)).toBeNull();
          expect(await service.acceptBid(intent, 'popup')).toEqual({ ok: false, value: refusal });
          expect(deps.signWithConfirmation).not.toHaveBeenCalled();
        }
      );
    });

    it('leaves the coin uncompared while the cat is not loaded, and compares it once it is', () => {
      const intent = makeAcceptBidIntent({
        bidPsbt: buildRealBidPsbt({ script: p2trOrdinals.script, amount: 547n }),
      });
      deps.resolveCatUtxo.mockImplementationOnce(() => {
        throw new Error('cat-data-not-loaded');
      });
      expect(service.acceptBidRefusal(intent)).toBeNull();
      expect(service.acceptBidRefusal(intent)).toMatchObject({ reason: 'inbound-bid-mismatch' });
    });

    it('ACCEPTS overpay: pricePaidSats > expectedPriceSats is a tip the seller pockets', async () => {
      deps = makeAcceptDeps({
        validateBidPsbt: vi.fn(
          (): Cat21BidValidation => ({
            ok: true,
            pricePaidSats: 110_000,
            postageSats: 546,
            sellerInputValueSats: 546,
            buyerAddresses: [BID_BUYER],
          })
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(true);
    });
  });

  describe('signer / broadcast failures', () => {
    it('returns "broadcast-failed" on signer throw', async () => {
      deps = makeAcceptDeps({
        signWithConfirmation: vi.fn(() => Promise.reject(new Error('user cancelled'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('broadcast-failed');
        expect(result.value.detail).toContain('user cancelled');
      }
    });

    it('returns "broadcast-failed" on broadcaster throw', async () => {
      deps = makeAcceptDeps({
        broadcast: vi.fn(() => Promise.reject(new Error('mempool rejected'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('broadcast-failed');
    });
    it('an accept with an unknown outcome is told without the signed transaction', async () => {
      const signedTx = { txid: 'ab'.repeat(32), hex: SIGNED_TX.hex };
      deps = makeAcceptDeps({
        broadcast: vi.fn(() =>
          Promise.reject(
            new BroadcastOutcomeUnknownError('broadcast HTTP 502: bad gateway', { signedTx })
          )
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'mcp-nmh');
      expect(result).toMatchObject({ ok: false, value: { reason: 'result-unknown' } });
      expect(JSON.stringify(result)).not.toContain(SIGNED_TX.hex);
    });

    it('reports result-unknown when an accept broadcast may have reached the node', async () => {
      deps = makeAcceptDeps({
        broadcast: vi.fn(() =>
          Promise.reject(
            new BroadcastOutcomeUnknownError('broadcast HTTP 200 without a txid: <html>')
          )
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('result-unknown');
    });

    it.each<[string, (service: Cat21RpcService) => Promise<Cat21RpcResult>]>([
      ['a mint', on => on.mint(makeIntent(), 'popup')],
      ['a cat that is sent', on => on.transfer(makeTransferIntent(), 'popup')],
      ['an accepted bid', on => on.acceptBid(makeAcceptBidIntent(), 'popup')],
    ])('the dialog of %s says so when its outcome is unknown', async (_, approve) => {
      const error = new BroadcastOutcomeUnknownError('broadcast HTTP 502: an error, it failed');
      const wires = makeAcceptDeps({ broadcast: vi.fn(() => Promise.reject(error)) });
      const result = await approve(new Cat21RpcService(wires));
      expect(wires.broadcast).toHaveBeenCalledTimes(1);
      expect(result.ok ? null : clickRefusalView(result.value)).toEqual({
        error: 'The transaction may have been sent. Check your activity before you try again.',
        consentRefusal: null,
      });
    });

    it('tells an agent the busy API took nothing when an accept broadcast finds it busy', async () => {
      deps = makeAcceptDeps({
        broadcast: vi.fn(() => Promise.reject(new BroadcastNotSentError(null))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('broadcast-failed');
        expect(result.value.detail).toBe(
          'The network is busy and did not take the transaction. Nothing was sent. Try again shortly.'
        );
        expect(result.value.broadcastNotSent).toEqual({ retryAfterSeconds: null });
      }
    });
  });

  describe('signer scope (HARD RULE: only input 0)', () => {
    it('passes inputIndexes=[0] to signWithConfirmation in manual mode', async () => {
      await service.acceptBid(makeAcceptBidIntent(), 'popup');
      const callArgs = deps.signWithConfirmation.mock.calls[0];
      expect(callArgs[2]).toEqual([0]);
    });

    it('passes inputIndexes=[0] to signSilently in autonomous mode', async () => {
      await service.acceptBid(makeAcceptBidIntent({ mode: 'autonomous' }), 'mcp-nmh');
      const callArgs = deps.signSilently.mock.calls[0];
      expect(callArgs[1]).toEqual([0]);
    });

    it("tells the silent signer the sale: the seller's expected cat coin and price", async () => {
      await service.acceptBid(
        makeAcceptBidIntent({ mode: 'autonomous', expectedPriceSats: 77_000 }),
        'mcp-nmh'
      );
      expect(deps.signSilently.mock.calls[0][2]).toEqual({
        kind: 'cat-sale',
        catOutpoint: {
          txid: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
          vout: 0,
        },
        priceSats: 77_000,
      });
    });
  });

  describe('pipeline ordering', () => {
    it('runs invariants BEFORE consulting the agent policy', async () => {
      await service.acceptBid(makeAcceptBidIntent({ expectedCatId: 'bad' }), 'popup');
      expect(deps.evaluateAgentPolicy).not.toHaveBeenCalled();
    });

    it('denies an autonomous accept over the popup transport, and signs nothing', async () => {
      // The validated bid names the buyers the policy checks, so accept
      // validates before resolving the mode; a wrong-transport request is
      // still refused by the mode resolver before anything is signed.
      const result = await service.acceptBid(
        makeAcceptBidIntent({ mode: 'autonomous' }),
        'popup' // wrong transport
      );
      expect(result).toMatchObject({
        ok: false,
        value: { reason: 'transport-not-trusted-for-autonomous' },
      });
      expect(deps.signSilently).not.toHaveBeenCalled();
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it('cat-UTXO resolution + SDK validation run BEFORE signing', async () => {
      deps = makeAcceptDeps({
        validateBidPsbt: vi.fn(
          (): Cat21BidValidation => ({ ok: false, reason: 'sighash-not-all' })
        ),
      });
      service = new Cat21RpcService(deps);
      await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.broadcast).not.toHaveBeenCalled();
    });
  });

  describe('the signed settle is checked against the bid before broadcast (ord accept)', () => {
    /** A bid with the seller input 0 and a buyer input 1 the buyer already signed. */
    function bidWithBuyerInput(): string {
      const tx = new btc.Transaction({ allowUnknownInputs: true });
      tx.addInput({
        txid: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
        index: 0,
        witnessUtxo: { script: p2trOrdinals.script, amount: 546n },
        sighashType: btc.SigHash.ALL,
      });
      tx.addOutputAddress(p2wpkhMainnet.address!, 546n, btc.NETWORK);
      tx.addOutputAddress(p2wpkhMainnet.address!, 100_000n, btc.NETWORK);
      tx.addInput({
        txid: 'ab'.repeat(32),
        index: 1,
        witnessUtxo: { script: p2wpkhMainnet.script, amount: 200_000n },
        finalScriptWitness: [new Uint8Array(71).fill(1), new Uint8Array(33)],
      });
      return hex.encode(tx.toPSBT());
    }

    it('broadcasts the settle of a bid with a buyer input whose signature is unchanged', async () => {
      const result = await service.acceptBid(
        makeAcceptBidIntent({ bidPsbt: bidWithBuyerInput() }),
        'popup'
      );
      expect(result.ok).toBe(true);
      expect(deps.broadcast).toHaveBeenCalledTimes(1);
    });

    it('refuses a settle whose buyer signature changed after signing, broadcasting nothing', async () => {
      deps = makeAcceptDeps({
        signWithConfirmation: vi.fn((psbt: Uint8Array) =>
          Promise.resolve(settleOf(psbt, { changeBuyerSignature: true }))
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({ bidPsbt: bidWithBuyerInput() }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: { reason: 'broadcast-failed', detail: expect.stringContaining('signature changed') },
      });
      expect(deps.broadcast).not.toHaveBeenCalled();
    });

    it('checks an autonomous accept the same way', async () => {
      deps = makeAcceptDeps({
        signSilently: vi.fn((psbt: Uint8Array) => Promise.resolve(settleOf(psbt, { sign: false }))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({ mode: 'autonomous' }),
        'mcp-nmh'
      );
      expect(result).toMatchObject({ ok: false, value: { reason: 'broadcast-failed' } });
      expect(deps.signSilently).toHaveBeenCalled();
      expect(deps.broadcast).not.toHaveBeenCalled();
    });

    it("broadcasts a settle that spends the bid's inputs with the seller input signed", async () => {
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(true);
      expect(deps.broadcast).toHaveBeenCalledTimes(1);
    });

    it('refuses a settle whose seller input came back unsigned, broadcasting nothing', async () => {
      deps = makeAcceptDeps({
        signWithConfirmation: vi.fn((psbt: Uint8Array) =>
          Promise.resolve(settleOf(psbt, { sign: false }))
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'broadcast-failed',
          // The prefix selects the dialog's sentence (humanizeCat21Error).
          detail: 'settle-refused: Settle refused: the seller input was not signed by the wallet',
        },
      });
      expect(deps.broadcast).not.toHaveBeenCalled();
    });

    it('refuses a settle that spends another outpoint than the bid, broadcasting nothing', async () => {
      deps = makeAcceptDeps({
        signWithConfirmation: vi.fn((psbt: Uint8Array) =>
          Promise.resolve(settleOf(psbt, { swapInput0: true }))
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'broadcast-failed',
          detail: expect.stringContaining('different outpoint'),
        },
      });
      expect(deps.broadcast).not.toHaveBeenCalled();
    });
  });

  describe("ord's offer rule: every cat and inscription on the coin is named", () => {
    function onCoin(
      ...extra: ((outpoint: string) => CatUtxoAsset)[]
    ): Cat21RpcDeps['catUtxoContent'] {
      return {
        inspectCatUtxo: vi.fn((outpoint: string) =>
          Promise.resolve(catAt(outpoint, ...extra.map(asset => asset(outpoint))))
        ),
      };
    }

    it('refuses a coin with a bonus cat the accept does not name, naming it, before signing', async () => {
      deps = makeAcceptDeps({ catUtxoContent: onCoin(bonusCatOn) });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({ expectedCatIds: [VALID_CAT_ID], expectedInscriptionIds: [] }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          catUtxoRefused: {
            reason: 'not-named',
            catIds: [BONUS_CAT_ID],
            inscriptionIds: [],
            message:
              'This coin also carries Cat #4021, which is not named. Moving it would move it too.',
          },
          // The dialog shows `detail`: the sentence, never ord's wording with the raw id.
          detail:
            'This coin also carries Cat #4021, which is not named. Moving it would move it too.',
        },
      });
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it('refuses an accept that names a cat the coin does not carry, naming it', async () => {
      deps = makeAcceptDeps({ catUtxoContent: onCoin() });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({
          expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID],
          expectedInscriptionIds: [],
        }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          catUtxoRefused: { reason: 'not-on-input', catIds: [BONUS_CAT_ID], inscriptionIds: [] },
        },
      });
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });

    it("refuses a named inscription that does not sit on the coin's first sat, naming it", async () => {
      deps = makeAcceptDeps({ catUtxoContent: onCoin(inscriptionOnAnotherSat) });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({
          expectedCatIds: [VALID_CAT_ID],
          expectedInscriptionIds: [OTHER_SAT_INSCRIPTION_ID],
        }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          catUtxoRefused: {
            reason: 'offset-not-zero',
            inscriptionIds: [OTHER_SAT_INSCRIPTION_ID],
          },
        },
      });
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    });
  });

  describe("the cat UTXO: everything on the cat's sat moves as one unit", () => {
    it('moves a cat with its bonus cat on the same sat and names both in the result', async () => {
      deps = makeAcceptDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, bonusCatOn(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({
          expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID],
          expectedInscriptionIds: [],
        }),
        'popup'
      );
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind === 'ask') throw new Error('expected success');
      expect(result.value.catUtxoAssets?.map(assetIdOf)).toEqual([VALID_CAT_ID, BONUS_CAT_ID]);
    });

    it('refuses a bonus cat named only by cat21-ord’s key among the inscriptions, before signing', async () => {
      deps = makeAcceptDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, bonusCatOn(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({
          expectedCatIds: [VALID_CAT_ID],
          expectedInscriptionIds: [`${BONUS_CAT_ID}i0`],
        }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          // A named item that is not on the coin is reported first: no
          // confirmation lifts it (the SDK's order of refusals).
          catUtxoRefused: {
            reason: 'not-on-input',
            catIds: [],
            inscriptionIds: [`${BONUS_CAT_ID}i0`],
          },
        },
      });
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    });

    it('refuses a cat UTXO with an inscription away from its first sat, naming it, before signing', async () => {
      deps = makeAcceptDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, inscriptionOnAnotherSat(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.value.reason).toBe('cat-utxo-refused');
      // The inscription sits away from the coin's first sat: that refusal
      // comes first, as no confirmation lifts it.
      expect(result.value.catUtxoRefused?.reason).toBe('offset-not-zero');
      expect(result.value.catUtxoRefused?.inscriptionIds).toEqual([OTHER_SAT_INSCRIPTION_ID]);
      expect(result.value.catUtxoRefused?.assets.map(assetIdOf)).toEqual([
        VALID_CAT_ID,
        OTHER_SAT_INSCRIPTION_ID,
      ]);
      expect(result.value.detail).toContain(`Inscription ${shortId(OTHER_SAT_INSCRIPTION_ID)}`);
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('through the real ord reader: a cat and its bonus cat on one sat move, both named', async () => {
      deps = makeAcceptDeps({ catUtxoContent: ordReaderPort(CAT_AND_BONUS_CAT_ON_ONE_SAT) });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({
          expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID],
          expectedInscriptionIds: [],
        }),
        'popup'
      );
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind === 'ask') throw new Error('expected success');
      expect(
        result.value.catUtxoAssets?.map(a => [assetIdOf(a), a.number, a.satpoint?.endsWith(':0')])
      ).toEqual([
        [VALID_CAT_ID, 2, true],
        [BONUS_CAT_ID, 3, true],
      ]);
    });

    it("through the real ord reader: an ord inscription on the cat's sat moves with it, both named", async () => {
      deps = makeAcceptDeps({
        catUtxoContent: ordReaderPort(
          [{ catId: VALID_CAT_ID, number: 2, offset: 0 }],
          LOCKTIME_21_INSCRIPTION
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({
          expectedCatIds: [VALID_CAT_ID],
          expectedInscriptionIds: [OTHER_SAT_INSCRIPTION_ID],
        }),
        'popup'
      );
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind === 'ask') throw new Error('expected success');
      expect(result.value.catUtxoAssets?.map(a => [a.kind, a.number])).toEqual([
        ['cat', 2],
        ['inscription', 7],
      ]);
    });

    it("through the real ord reader: a named cat away from the coin's first sat refuses, naming it", async () => {
      deps = makeAcceptDeps({ catUtxoContent: ordReaderPort(CATS_ON_TWO_SATS) });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(
        makeAcceptBidIntent({
          expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID],
          expectedInscriptionIds: [],
        }),
        'popup'
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.value.catUtxoRefused?.reason).toBe('offset-not-zero');
      expect(result.value.catUtxoRefused?.catIds).toEqual([BONUS_CAT_ID]);
      expect(result.value.catUtxoRefused?.inscriptionIds).toEqual([]);
      // The SDK's sentence names the cat by its number, read from the real ord answer.
      expect(result.value.detail).toBe(
        'Cat #4\u00A0does not sit on the first sat of this coin. A coin like this cannot be traded for now.'
      );
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('refuses when the cat UTXO cannot be read, as unknown content', async () => {
      deps = makeAcceptDeps({
        catUtxoContent: { inspectCatUtxo: vi.fn(() => Promise.reject(new Error('ord 503'))) },
      });
      service = new Cat21RpcService(deps);
      const result = await service.acceptBid(makeAcceptBidIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.value.reason).toBe('cat-utxo-refused');
      expect(result.value.catUtxoRefused?.reason).toBe('content-unknown');
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });
  });

  describe('an answer about a cat’s coin that was read only in part', () => {
    const CATS: ReadCat[] = [{ catId: VALID_CAT_ID, number: 2, offset: 0 }];
    /** What keeps the coin from being read to the end, and what is read all the same. */
    const unreads: { how: string; unread: Unread; read: string[] }[] = [
      {
        how: 'ord does not answer',
        unread: { server: ORD_BASE, how: 'silent' },
        read: [VALID_CAT_ID],
      },
      {
        how: 'ord is behind',
        unread: { server: ORD_BASE, how: 'behind' },
        read: [VALID_CAT_ID],
      },
      {
        how: 'the cat index does not answer',
        unread: { server: CAT21_ORD_BASE, how: 'silent' },
        read: [OTHER_SAT_INSCRIPTION_ID],
      },
      {
        how: 'the cat index is behind',
        unread: { server: CAT21_ORD_BASE, how: 'behind' },
        read: [OTHER_SAT_INSCRIPTION_ID],
      },
      {
        how: 'the bitcoin API does not answer',
        unread: { server: ESPLORA_BASE, how: 'silent' },
        read: [VALID_CAT_ID, OTHER_SAT_INSCRIPTION_ID],
      },
    ];

    /** The confirmation of the one request the window shows. */
    function confirmed(request: { token: string } | null | undefined) {
      if (!request) throw new Error('expected a request to confirm');
      return [{ token: request.token }];
    }
    /** A transfer asks for what sits beside the cat's sat, an accept for what the bid does not name. */
    const onAnotherSat = LOCKTIME_21_INSCRIPTION.map(read => ({ ...read, offset: 100 }));
    async function transferred(transport: Cat21Transport, unread?: Unread) {
      const d = makeDeps({ catUtxoContent: ordReaderPort(CATS, onAnotherSat, unread) });
      const intent = makeTransferIntent();
      const state = await simulateFundingPreview(intent, d, null);
      if (!('picker' in state)) throw new Error(`expected a preview, got ${state.status}`);
      const request = state.assetConsentRequest;
      return new Cat21RpcService(d).transfer(
        intent,
        transport,
        fundingPreviewCoin(state),
        confirmed(request)
      );
    }
    async function accepted(transport: Cat21Transport, unread?: Unread) {
      const d = makeAcceptDeps({
        catUtxoContent: ordReaderPort(CATS, LOCKTIME_21_INSCRIPTION, unread),
      });
      const service = new Cat21RpcService(d);
      // The inscription is not named, so the seller confirms it when it is read.
      const intent = makeAcceptBidIntent({ expectedCatIds: [VALID_CAT_ID] });
      const consent = await service.acceptBidConsent(intent);
      return service.acceptBid(intent, transport, confirmed(consent?.request));
    }
    const actions = [
      { name: 'a transfer', act: transferred },
      { name: 'an accepted bid', act: accepted },
    ];
    // An agent's request a person confirms in the window comes over the native bridge.
    const transports: Cat21Transport[] = ['popup', 'mcp-nmh'];
    const ways = actions.flatMap(action => transports.map(transport => ({ ...action, transport })));

    describe.each(ways)('$name over $transport', ({ act, transport }) => {
      it.each(unreads)('says so when $how, with what was read', async ({ unread, read }) => {
        const result = await act(transport, unread);
        expect(result).toMatchObject({
          ok: true,
          value: { kind: 'broadcast', catUtxoReadInPart: true },
        });
        if (!result.ok || result.value.kind !== 'broadcast') throw new Error('expected success');
        expect(result.value.catUtxoAssets?.map(assetIdOf)).toEqual(read);
      });

      it('does not say so of a coin read completely, also after a confirmation', async () => {
        const result = await act(transport);
        if (!result.ok || result.value.kind !== 'broadcast') throw new Error('expected success');
        expect(result.value.catUtxoAssets?.map(assetIdOf)).toEqual([
          VALID_CAT_ID,
          OTHER_SAT_INSCRIPTION_ID,
        ]);
        expect(Object.keys(result.value)).not.toContain('catUtxoReadInPart');
      });
    });

    describe.each(transports)('a bid on such a coin over %s', transport => {
      it.each(unreads)(
        'is refused before anything is signed or posted: $how',
        async ({ unread }) => {
          const d = makeDeps({ catUtxoContent: ordReaderPort(CATS, [], unread) });
          const result = await new Cat21RpcService(d).placeBid(
            makeBuyIntent({ catNumber: 2 }),
            transport
          );
          expect(result).toMatchObject({
            ok: false,
            value: { reason: 'cat-utxo-refused', catUtxoRefused: { reason: 'content-unknown' } },
          });
          expect(d.signBidInputs).not.toHaveBeenCalled();
          expect(d.postBid).not.toHaveBeenCalled();
        }
      );
    });
  });
});

describe('Cat21RpcService.buy', () => {
  let deps: SpyDeps;
  let service: Cat21RpcService;

  beforeEach(() => {
    deps = makeDeps();
    service = new Cat21RpcService(deps);
  });

  it('a coin already spent gets no bid: its sentence, and nothing is signed or posted', async () => {
    deps = makeDeps({ catUtxoContent: spentCoinPort() });
    service = new Cat21RpcService(deps);
    for (const mode of ['manual', 'autonomous'] as const) {
      expectSpentRefused(
        await service.placeBid(makeBuyIntent({ mode }), mode === 'manual' ? 'popup' : 'mcp-nmh'),
        deps,
        "This cat's coin has already been spent, so no bid can be made on it. Load the cat again."
      );
    }
  });

  describe('policy counterparties', () => {
    it('hands the seller payment address and the address the cat sits at to the policy gate', async () => {
      // A seller's cat at an address of its own, distinct from the seller's
      // payment address: both are who the buyer trades with.
      const sellerCatKey = hex.decode(
        '0400000000000000000000000000000000000000000000000000000000000004'
      );
      const sellerCat = btc.p2tr(sellerCatKey, undefined, btc.NETWORK);
      deps = makeDeps({
        resolveCatUtxo: vi.fn(() => ({ ...defaultCatUtxo(), scriptPubKey: sellerCat.script })),
      });
      service = new Cat21RpcService(deps);
      await service.placeBid(makeBuyIntent(), 'popup');
      expect(deps.evaluateAgentPolicy).toHaveBeenCalledWith(
        expect.objectContaining({ bidSats: 21_000 }),
        { counterpartyAddresses: [p2wpkhMainnet.address, sellerCat.address] }
      );
    });
  });

  describe('happy paths', () => {
    it('builds + buyer-signs + posts a bid, returns { kind: "bid" }', async () => {
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind !== 'bid') throw new Error('expected bid success');
      expect(result.value.catNumber).toBe(42);
      expect(result.value.bidSats).toBe(21_000);
      // The seller cat UTXO the service pinned (from resolveCatUtxo).
      expect(result.value.catTxid).toBe(defaultCatUtxo().txid);
      expect(result.value.catVout).toBe(0);
      // The bid carries a parseable bid PSBT: seller cat (input 0) + the
      // finalised buyer funding input (1). The exact finalised bytes are
      // covered by the chain-e2e buy lanes (real buyer signing).
      const bidTx = btc.Transaction.fromPSBT(
        new Uint8Array(Buffer.from(result.value.psbtBase64, 'base64')),
        { allowUnknownInputs: true }
      );
      expect(bidTx.inputsLength).toBe(2);
      // Buyer inputs are 1..N, so one funding UTXO ⇒ index [1]. Input 0
      // (the seller's cat) is NEVER signed by the buyer.
      const signArgs = deps.signBidInputs.mock.calls[0];
      expect(signArgs[1]).toEqual([1]);
      // Bid is broadcast to the orderbook, not the chain.
      expect(deps.postBid).toHaveBeenCalledTimes(1);
      expect(deps.broadcast).not.toHaveBeenCalled();
    });

    it('lands the cat at the main Taproot address of the buyer', async () => {
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      if (!result.ok || result.value.kind !== 'bid') throw new Error('expected bid success');
      const bidTx = btc.Transaction.fromPSBT(
        new Uint8Array(Buffer.from(result.value.psbtBase64, 'base64')),
        { allowUnknownInputs: true }
      );
      expect(bidTx.getOutput(0).script).toEqual(
        btc.OutScript.encode(btc.Address(btc.NETWORK).decode(ACCOUNT_ORDINALS_ADDR))
      );
    });

    it('posts the bid with the buyer/seller addresses + single-cat bundle', async () => {
      await service.placeBid(makeBuyIntent(), 'popup');
      const postArgs = deps.postBid.mock.calls[0][0];
      expect(postArgs).toMatchObject({
        network: 'mainnet',
        catTxid: defaultCatUtxo().txid,
        catVout: 0,
        cats: [42],
        headlineCatNumber: 42,
        bidSats: 21_000,
        buyerOrdinalsAddress: ACCOUNT_ORDINALS_ADDR,
        buyerPaymentAddress: ACCOUNT_PAYMENT_ADDR,
        sellerPaymentAddress: p2wpkhMainnet.address,
      });
      // The posted bid carries the finalised bid PSBT (exact bytes:
      // chain-e2e); here just that it is a non-empty base64 payload.
      expect(postArgs.psbtBase64.length).toBeGreaterThan(0);
    });

    it('posts every cat number on a coin with a bonus cat as the bundle, sorted, headline the chosen cat', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, { ...bonusCatOn(outpoint), number: 7 }))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(
        makeBuyIntent({ expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID], expectedInscriptionIds: [] }),
        'popup'
      );
      expect(result.ok).toBe(true);
      // The orderbook compares `cats` with cat21-ord's cats on the coin exactly
      // (400 cats-bundle-drift otherwise), so the bonus cat is in it.
      expect(deps.postBid).toHaveBeenCalledWith({
        network: 'mainnet',
        catTxid: defaultCatUtxo().txid,
        catVout: 0,
        cats: [7, 42],
        headlineCatNumber: 42,
        bidSats: 21_000,
        buyerOrdinalsAddress: ACCOUNT_ORDINALS_ADDR,
        buyerPaymentAddress: ACCOUNT_PAYMENT_ADDR,
        sellerPaymentAddress: p2wpkhMainnet.address,
        psbtBase64: expect.stringMatching(/^cHNidP8/),
      });
    });

    it('posts a cat the index lists twice once in the bundle', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, bonusCatOn(outpoint), bonusCatOn(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      await service.placeBid(
        makeBuyIntent({ expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID], expectedInscriptionIds: [] }),
        'popup'
      );
      expect(deps.postBid.mock.calls[0][0].cats).toEqual([42, 4021]);
    });

    it('posts only cats in the bundle, never an ord inscription on the coin', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(
              catAt(outpoint, { ...inscriptionOnAnotherSat(outpoint), satpoint: `${outpoint}:0` })
            )
          ),
        },
      });
      service = new Cat21RpcService(deps);
      await service.placeBid(
        makeBuyIntent({
          expectedCatIds: [VALID_CAT_ID],
          expectedInscriptionIds: [OTHER_SAT_INSCRIPTION_ID],
        }),
        'popup'
      );
      expect(deps.postBid.mock.calls[0][0].cats).toEqual([42]);
    });

    it('posts no bid whose catNumber is not the number cat21-ord has for its cat', async () => {
      const result = await service.placeBid(makeBuyIntent({ catNumber: 41 }), 'popup');
      expect(result).toEqual({
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: `bid-headline-mismatch: catNumber 41 is not the number of cat ${VALID_CAT_ID} on the coin (cat21-ord: 42)`,
        },
      });
      expect(deps.postBid).not.toHaveBeenCalled();
      // Refused before the buyer signs: signing books the spend, so nothing is booked.
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('checks the bundle again on the coin the core read: a cat that lost its number since is not posted', async () => {
      const read = vi
        .fn<(outpoint: string) => Promise<CatUtxoContent>>()
        .mockImplementationOnce((outpoint: string) =>
          Promise.resolve(catAt(outpoint, bonusCatOn(outpoint)))
        )
        .mockImplementation((outpoint: string) =>
          Promise.resolve(catAt(outpoint, { ...bonusCatOn(outpoint), number: null }))
        );
      deps = makeDeps({ catUtxoContent: { inspectCatUtxo: read } });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(
        makeBuyIntent({ expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID], expectedInscriptionIds: [] }),
        'popup'
      );
      expect(result).toEqual({
        ok: false,
        value: {
          reason: 'broadcast-failed',
          detail: `bid-bundle-unknown: cat21-ord gave no number for cat ${BONUS_CAT_ID}`,
        },
      });
      expect(deps.signBidInputs).toHaveBeenCalledTimes(1);
      expect(deps.postBid).not.toHaveBeenCalled();
    });

    it('posts no bid when a cat on the coin has no number, saying the bundle is unknown', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, { ...bonusCatOn(outpoint), number: null }))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(
        makeBuyIntent({ expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID], expectedInscriptionIds: [] }),
        'popup'
      );
      expect(result).toEqual({
        ok: false,
        value: {
          reason: 'broadcast-failed',
          detail: `bid-bundle-unknown: cat21-ord gave no number for cat ${BONUS_CAT_ID}`,
        },
      });
      expect(deps.postBid).not.toHaveBeenCalled();
      // Refused before the buyer signs: signing books the spend, so nothing is booked.
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it("signs the buyer's inputs once, through the signer that books the spend before it signs", async () => {
      // The booking (bid + the seller's cat coin + fee, as own inputs minus
      // change) is the signer's: background-agent-call.spec.ts pins its
      // amount on the real code.
      await service.placeBid(makeBuyIntent({ bidSats: 21_000 }), 'popup');
      expect(deps.signBidInputs).toHaveBeenCalledTimes(1);
    });

    it('works in autonomous mode via the same no-finalize signer', async () => {
      const result = await service.placeBid(makeBuyIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(true);
      expect(deps.signBidInputs).toHaveBeenCalledTimes(1);
      expect(deps.postBid).toHaveBeenCalledTimes(1);
    });
  });

  // The buyer's funding coin follows the same four-state rule as mint.
  describe('funding topology + previewed-coin pin', () => {
    it('MANUAL: bids on the previewed named-asset buyer coin (notice-and-proceed)', async () => {
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup', ANNOTATED_ASSET_PIN);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.kind).toBe('bid');
      expect(deps.signBidInputs).toHaveBeenCalledTimes(1);
    });

    it('MANUAL without a previewed coin: an asset-only buyer coin is refused (the dialog named nothing)', async () => {
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup', null);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('asset-spend-not-permitted');
      expect(deps.signBidInputs).not.toHaveBeenCalled();
      expect(deps.postBid).not.toHaveBeenCalled();
    });

    it('AUTONOMOUS gate: a named-asset-only buyer coin is refused asset-spend-not-permitted, never signed or posted', async () => {
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.value.reason).toBe('asset-spend-not-permitted');
      expect(deps.signBidInputs).not.toHaveBeenCalled();
      expect(deps.postBid).not.toHaveBeenCalled();
    });

    it('AUTONOMOUS justification: the bid refusal names the buyer coin and its assets', async () => {
      deps = makeDeps({ classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent({ mode: 'autonomous' }), 'mcp-nmh');
      if (result.ok) throw new Error('expected a denial');
      expect(result.value.assetSpendNotPermitted?.coin.txid).toBe(FUNDING_COIN.txid);
      expect(result.value.assetSpendNotPermitted?.coin.assets?.inscriptionIds).toEqual(
        NAMED_DETAIL.inscriptionIds
      );
    });

    it('MANUAL: a pinned preview coin that is gone denies funding-selection-changed, never signs or posts', async () => {
      const pinnedA = { txid: 'a'.repeat(64), vout: 0, value: 50_000 };
      deps = makeDeps({
        spendableUtxos: vi.fn(() =>
          Promise.resolve([{ txid: 'b'.repeat(64), vout: 0, value: 50_000 }])
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup', pinnedA);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.value.reason).toBe('funding-selection-changed');
        expect(result.value.fundingSelectionChanged?.droppedSelection.txid).toBe(pinnedA.txid);
        expect(result.value.fundingSelectionChanged?.droppedSelection.reason).toBe('gone');
        expect(result.value.fundingSelectionChanged?.recommendation.recommended?.txid).toBe(
          'b'.repeat(64)
        );
      }
      expect(deps.signBidInputs).not.toHaveBeenCalled();
      expect(deps.postBid).not.toHaveBeenCalled();
    });

    it('MANUAL: a pinned preview coin still present and covering funds the bid, not re-decided', async () => {
      // Auto-select would take SMALL_COIN; the pinned LARGE_COIN funds the bid.
      deps = makeDeps({ spendableUtxos: vi.fn(() => Promise.resolve([SMALL_COIN, LARGE_COIN])) });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup', LARGE_COIN);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.kind).toBe('bid');
      expect(spentTxids(deps.signBidInputs.mock.calls[0][0])).toContain(LARGE_COIN.txid);
    });
  });

  describe('intent-invariant violations bubble up as typed denials', () => {
    it('denies when the account has no ordinals (taproot) address', async () => {
      deps = makeDeps({
        getAccountContext: vi.fn(() => ({
          paymentAddress: ACCOUNT_PAYMENT_ADDR,
          paymentPublicKey: hex.encode(accountKey),
          network: 'mainnet' as const,
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected denial');
      expect(result.value.reason).toBe('intent-invariant-violated');
      expect(result.value.detail).toContain('no-ordinals-address');
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('denies when the account has no payment public key', async () => {
      deps = makeDeps({
        getAccountContext: vi.fn(() => ({
          paymentAddress: ACCOUNT_PAYMENT_ADDR,
          ordinalsAddress: ACCOUNT_ORDINALS_ADDR,
          network: 'mainnet' as const,
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected denial');
      expect(result.value.detail).toContain('no-payment-public-key');
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('denies when the cat UTXO cannot be resolved on-chain', async () => {
      deps = makeDeps({
        resolveCatUtxo: vi.fn(() => {
          throw new Error('cat21-ord 404');
        }),
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      expect(result).toMatchObject({
        ok: false,
        value: { reason: 'intent-invariant-violated' },
      });
      if (result.ok) throw new Error('expected denial');
      expect(result.value.detail).toContain('cat-utxo-resolve-failed');
      expect(deps.postBid).not.toHaveBeenCalled();
    });

    it('denies a malformed catId at the SDK gate (never signs)', async () => {
      const result = await service.placeBid(makeBuyIntent({ catId: 'not-a-cat' }), 'popup');
      expect(result).toMatchObject({
        ok: false,
        value: { reason: 'intent-invariant-violated' },
      });
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('denies when allowedOperations excludes buy', async () => {
      deps = makeDeps({
        getAccountContext: vi.fn(() => ({
          paymentAddress: ACCOUNT_PAYMENT_ADDR,
          ordinalsAddress: ACCOUNT_ORDINALS_ADDR,
          network: 'mainnet' as const,
          allowedOperations: ['mint'] as const,
        })),
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      expect(result).toMatchObject({
        ok: false,
        value: { reason: 'intent-invariant-violated' },
      });
      if (result.ok) throw new Error('expected denial');
      expect(result.value.detail).toContain('operation-kind-not-allowed');
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });
  });

  describe('signer / bid-post failures surface as broadcast-failed', () => {
    it('maps a signer rejection to broadcast-failed (sign-failed)', async () => {
      deps = makeDeps({
        signBidInputs: vi.fn(() => Promise.reject(new Error('user cancelled'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      expect(result).toMatchObject({ ok: false, value: { reason: 'broadcast-failed' } });
      if (result.ok) throw new Error('expected denial');
      expect(result.value.detail).toContain('sign-failed');
      expect(deps.postBid).not.toHaveBeenCalled();
    });

    it.each([
      ['the wallet picks', null],
      ['a person picked', FUNDING_COIN],
    ])(
      'a coin %s is compared with its previous transaction before anything is signed',
      async (_, pin) => {
        deps = makeDeps({
          getAccountContext: vi.fn(() => ({
            ...defaultAccountCtx(),
            paymentAddress: btc.p2pkh(accountKey, btc.NETWORK).address!,
          })),
          spendableUtxos: vi.fn(() =>
            Promise.resolve([{ ...FUNDING_COIN, transactionHex: 'ab'.repeat(10) }])
          ),
        });
        service = new Cat21RpcService(deps);
        expect(await service.mint(makeIntent(), 'popup', pin)).toMatchObject({
          ok: false,
          value: {
            reason: 'coin-details-differ',
            detail: new CoinDetailsDifferError(`${FUNDING_COIN.txid}:0`, 'any').message,
          },
        });
        expect(deps.signWithConfirmation).not.toHaveBeenCalled();
        expect(deps.broadcast).not.toHaveBeenCalled();
      }
    );

    it('maps a bid-post rejection to broadcast-failed (bid-post-failed)', async () => {
      deps = makeDeps({
        postBid: vi.fn(() => Promise.reject(new Error('rate-limited'))),
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      expect(result).toMatchObject({ ok: false, value: { reason: 'broadcast-failed' } });
      if (result.ok) throw new Error('expected denial');
      expect(result.value.detail).toContain('bid-post-failed');
      // The signer ran and booked; a refused bid stays booked.
      expect(deps.signBidInputs).toHaveBeenCalledTimes(1);
    });
  });

  describe('a bid that was signed before and not posted', () => {
    function keptBid(change: { cats?: number[]; catVout?: number } = {}) {
      return {
        network: 'mainnet' as const,
        catTxid: defaultCatUtxo().txid,
        catVout: defaultCatUtxo().vout,
        cats: [42],
        headlineCatNumber: 42,
        bidSats: 50_000,
        buyerOrdinalsAddress: 'kept',
        buyerPaymentAddress: 'kept',
        sellerPaymentAddress: 'kept',
        psbtBase64: 'a2VwdA==',
        ...change,
      };
    }
    it('is posted as it is: no coin read, nothing signed', async () => {
      const kept = keptBid();
      deps = makeDeps({ keptBid: () => kept });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      expect(result).toMatchObject({ ok: true, value: { kind: 'bid', psbtBase64: 'a2VwdA==' } });
      expect(deps.postBid.mock.calls).toEqual([[kept]]);
      expect(deps.signBidInputs).not.toHaveBeenCalled();
      expect(deps.spendableUtxos).not.toHaveBeenCalled();
    });

    it.each([
      ['another coin', { catVout: 9 }],
      ['another set of cats', { cats: [42, 43] }],
    ])('is not posted when it names %s: the bid is signed anew', async (_label, change) => {
      deps = makeDeps({ keptBid: () => keptBid(change) });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      expect(result).toMatchObject({ ok: true });
      expect(deps.signBidInputs).toHaveBeenCalledTimes(1);
      expect(deps.postBid.mock.calls[0][0].psbtBase64).not.toBe('a2VwdA==');
    });
  });

  describe('autonomous rejections surface as typed RPC denials (no downgrade)', () => {
    it('refuses autonomous buy when agent mode is disabled', async () => {
      deps = makeDeps({ agentMode: { enabled: false } });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent({ mode: 'autonomous' }), 'mcp-nmh');
      expect(result.ok).toBe(false);
      expect(deps.signBidInputs).not.toHaveBeenCalled();
      expect(deps.postBid).not.toHaveBeenCalled();
    });
  });

  describe("ord's offer rule: every cat and inscription on the coin is named", () => {
    function onCoin(
      ...extra: ((outpoint: string) => CatUtxoAsset)[]
    ): Cat21RpcDeps['catUtxoContent'] {
      return {
        inspectCatUtxo: vi.fn((outpoint: string) =>
          Promise.resolve(catAt(outpoint, ...extra.map(asset => asset(outpoint))))
        ),
      };
    }

    it('refuses a coin with a bonus cat the bid does not name, naming it, before signing', async () => {
      deps = makeDeps({ catUtxoContent: onCoin(bonusCatOn) });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(
        makeBuyIntent({ expectedCatIds: [VALID_CAT_ID], expectedInscriptionIds: [] }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          catUtxoRefused: {
            reason: 'not-named',
            catIds: [BONUS_CAT_ID],
            inscriptionIds: [],
            message:
              'This coin also carries Cat #4021, which is not named. Moving it would move it too.',
          },
          // The dialog shows `detail`: the sentence, never ord's wording with the raw id.
          detail:
            'This coin also carries Cat #4021, which is not named. Moving it would move it too.',
        },
      });
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('refuses a bid that names a cat the coin does not carry, naming it', async () => {
      deps = makeDeps({ catUtxoContent: onCoin() });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(
        makeBuyIntent({ expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID], expectedInscriptionIds: [] }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          catUtxoRefused: { reason: 'not-on-input', catIds: [BONUS_CAT_ID], inscriptionIds: [] },
        },
      });
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it("refuses a named inscription that does not sit on the coin's first sat, naming it", async () => {
      deps = makeDeps({ catUtxoContent: onCoin(inscriptionOnAnotherSat) });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(
        makeBuyIntent({
          expectedCatIds: [VALID_CAT_ID],
          expectedInscriptionIds: [OTHER_SAT_INSCRIPTION_ID],
        }),
        'popup'
      );
      expect(result).toMatchObject({
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          catUtxoRefused: {
            reason: 'offset-not-zero',
            inscriptionIds: [OTHER_SAT_INSCRIPTION_ID],
          },
        },
      });
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });
  });

  describe("the cat UTXO: everything on the cat's sat moves as one unit", () => {
    it('moves a cat with its bonus cat on the same sat and names both in the result', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, bonusCatOn(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(
        makeBuyIntent({ expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID], expectedInscriptionIds: [] }),
        'popup'
      );
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind === 'ask') throw new Error('expected success');
      expect(result.value.catUtxoAssets?.map(assetIdOf)).toEqual([VALID_CAT_ID, BONUS_CAT_ID]);
    });

    it('refuses a cat UTXO with an inscription away from its first sat, naming it, before signing', async () => {
      deps = makeDeps({
        catUtxoContent: {
          inspectCatUtxo: vi.fn((outpoint: string) =>
            Promise.resolve(catAt(outpoint, inscriptionOnAnotherSat(outpoint)))
          ),
        },
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.value.reason).toBe('cat-utxo-refused');
      // The inscription sits away from the coin's first sat: that refusal
      // comes first, as no confirmation lifts it.
      expect(result.value.catUtxoRefused?.reason).toBe('offset-not-zero');
      expect(result.value.catUtxoRefused?.inscriptionIds).toEqual([OTHER_SAT_INSCRIPTION_ID]);
      expect(result.value.catUtxoRefused?.assets.map(assetIdOf)).toEqual([
        VALID_CAT_ID,
        OTHER_SAT_INSCRIPTION_ID,
      ]);
      expect(result.value.detail).toContain(`Inscription ${shortId(OTHER_SAT_INSCRIPTION_ID)}`);
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('through the real ord reader: a cat and its bonus cat on one sat move, both named', async () => {
      deps = makeDeps({ catUtxoContent: ordReaderPort(CAT_AND_BONUS_CAT_ON_ONE_SAT) });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(
        makeBuyIntent({
          // cat21-ord's number for the cat (the real reader's fixture).
          catNumber: 2,
          expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID],
          expectedInscriptionIds: [],
        }),
        'popup'
      );
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind === 'ask') throw new Error('expected success');
      expect(
        result.value.catUtxoAssets?.map(a => [assetIdOf(a), a.number, a.satpoint?.endsWith(':0')])
      ).toEqual([
        [VALID_CAT_ID, 2, true],
        [BONUS_CAT_ID, 3, true],
      ]);
    });

    it("through the real ord reader: an ord inscription on the cat's sat moves with it, both named", async () => {
      deps = makeDeps({
        catUtxoContent: ordReaderPort(
          [{ catId: VALID_CAT_ID, number: 2, offset: 0 }],
          LOCKTIME_21_INSCRIPTION
        ),
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(
        makeBuyIntent({
          // cat21-ord's number for the cat (the real reader's fixture).
          catNumber: 2,
          expectedCatIds: [VALID_CAT_ID],
          expectedInscriptionIds: [OTHER_SAT_INSCRIPTION_ID],
        }),
        'popup'
      );
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind === 'ask') throw new Error('expected success');
      expect(result.value.catUtxoAssets?.map(a => [a.kind, a.number])).toEqual([
        ['cat', 2],
        ['inscription', 7],
      ]);
    });

    it("through the real ord reader: a named cat away from the coin's first sat refuses, naming it", async () => {
      deps = makeDeps({ catUtxoContent: ordReaderPort(CATS_ON_TWO_SATS) });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(
        makeBuyIntent({ expectedCatIds: [VALID_CAT_ID, BONUS_CAT_ID], expectedInscriptionIds: [] }),
        'popup'
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.value.catUtxoRefused?.reason).toBe('offset-not-zero');
      expect(result.value.catUtxoRefused?.catIds).toEqual([BONUS_CAT_ID]);
      expect(result.value.catUtxoRefused?.inscriptionIds).toEqual([]);
      // The SDK's sentence names the cat by its number, read from the real ord answer.
      expect(result.value.detail).toBe(
        'Cat #4\u00A0does not sit on the first sat of this coin. A coin like this cannot be traded for now.'
      );
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });

    it('refuses when the cat UTXO cannot be read, as unknown content', async () => {
      deps = makeDeps({
        catUtxoContent: { inspectCatUtxo: vi.fn(() => Promise.reject(new Error('ord 503'))) },
      });
      service = new Cat21RpcService(deps);
      const result = await service.placeBid(makeBuyIntent(), 'popup');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.value.reason).toBe('cat-utxo-refused');
      expect(result.value.catUtxoRefused?.reason).toBe('content-unknown');
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signBidInputs).not.toHaveBeenCalled();
    });
  });
});

describe("the confirm dialog's cat line, through the real ord reader", () => {
  const outpoint = `${defaultCatUtxo().txid}:0`;

  it('names a cat and its bonus cat on one sat before Approve, and leaves Approve free', async () => {
    const state = await readCatUnit(
      ordReaderPort(CAT_AND_BONUS_CAT_ON_ONE_SAT),
      outpoint,
      'transfer'
    );
    expect(describeCatUnit(state, defaultCoinLink, null)).toEqual({
      kind: 'moves',
      heading: 'On the cat’s sat, moving together:',
      items: [
        { label: 'Cat #2', href: 'https://cat21.space/cat/2' },
        { label: 'Cat #3', href: 'https://cat21.space/cat/3' },
      ],
    });
  });

  it("names an ord inscription on the cat's sat as moving with the cat", async () => {
    const state = await readCatUnit(
      ordReaderPort([{ catId: VALID_CAT_ID, number: 2, offset: 0 }], LOCKTIME_21_INSCRIPTION),
      outpoint,
      'transfer'
    );
    expect(describeCatUnit(state, defaultCoinLink, null)).toMatchObject({
      kind: 'moves',
      items: [{ label: 'Cat #2' }, { label: `inscription ${OTHER_SAT_INSCRIPTION_ID}` }],
    });
  });

  it('shows the refusal naming both cats when they sit on two sats', async () => {
    const state = await readCatUnit(ordReaderPort(CATS_ON_TWO_SATS), outpoint, 'transfer');
    const view = describeCatUnit(state, defaultCoinLink, null);
    expect(view?.kind).toBe('refused');
    if (view?.kind !== 'refused') return;
    expect(view.message).toContain('carries Cat #2\u00A0and, on another sat, Cat #4.');
  });
});

// The agent policy tells the actions apart by the intent's shape, so an
// intent carries only the fields of the action it is sent to. A stray field
// of another action (an accept that also carries `bidSats`, which the policy
// would read as a bid and skip the accept's floor) is refused before the
// policy, the gate or any signer sees it.
describe('Cat21RpcService.mint: the person confirms what the new cat lands on', () => {
  let deps: SpyDeps;
  let service: Cat21RpcService;

  /**
   * The SDK's recorded coin with one ord inscription on its first sat, where
   * the new cat lands (`inscribedAt0CoinAnswers`), read through the SDK's own
   * reader against the captured answers.
   */
  const RECORDED = inscribedAt0CoinAnswers();
  const [RECORDED_TXID, RECORDED_VOUT] = RECORDED.outpoint.split(':');
  const RECORDED_VALUE = RECORDED.ord.value;
  const [RECORDED_INSCRIPTION] = Object.keys(RECORDED.ordInscriptions);
  const RECORDED_DETAIL = { ...NAMED_DETAIL, inscriptionIds: [RECORDED_INSCRIPTION] };

  function recordedReader(coin = RECORDED) {
    return recordedCoinReader(coin);
  }

  /** The recorded coin is the only funding coin; the scan names its inscription. */
  function landingDeps() {
    if (typeof RECORDED_VALUE !== 'number') throw new Error('the recorded coin has no value');
    return makeDeps({
      spendableUtxos: vi.fn(() =>
        Promise.resolve([
          { txid: RECORDED_TXID, vout: Number(RECORDED_VOUT), value: RECORDED_VALUE },
        ])
      ),
      classifyOutpoint: vi.fn(() =>
        Promise.resolve({ verdict: 'has-assets' as const, assets: RECORDED_DETAIL })
      ),
      catUtxoContent: recordedReader(),
    });
  }

  /** The coin the dialog previews for `intent` and pins, as the route does. */
  async function previewedCoin(d: SpyDeps, intent: Cat21MintIntent) {
    return fundingPreviewCoin(await simulateFundingPreview(intent, d, null));
  }

  it('to the account’s own ordinals address the landing is information: signed with no confirmation', async () => {
    // The own addresses reach the SDK from the account: without them the
    // ordinals address would be a recipient, and the landing would ask.
    deps = landingDeps();
    service = new Cat21RpcService(deps);
    const intent = makeIntent({ recipient: ACCOUNT_ORDINALS_ADDR });
    const result = await service.mint(intent, 'popup', await previewedCoin(deps, intent));
    expect(result).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
    expect(deps.signWithConfirmation).toHaveBeenCalled();
  });

  it('to another address it signs only with the person’s confirmation of the dialog’s request', async () => {
    deps = landingDeps();
    service = new Cat21RpcService(deps);
    const state = await simulateFundingPreview(makeIntent(), deps, null);
    const request = 'picker' in state ? state.mintLanding?.requests[0] : undefined;
    if (!request) throw new Error(`expected the landing to ask, got ${state.status}`);

    const coin = fundingPreviewCoin(state);
    const unconfirmed = await service.mint(makeIntent(), 'popup', coin);
    expect(unconfirmed.ok).toBe(false);
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();

    const confirmed = await service.mint(makeIntent(), 'popup', coin, [{ token: request.token }]);
    expect(confirmed).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
    expect(deps.signWithConfirmation).toHaveBeenCalled();
  });

  it('a mint refused for its landing carries the dialog’s requests word for word (consentFacts)', async () => {
    deps = landingDeps();
    service = new Cat21RpcService(deps);
    const state = await simulateFundingPreview(makeIntent(), deps, null);
    const requests = 'picker' in state ? state.mintLanding?.requests : undefined;
    if (!requests?.length) throw new Error(`expected the landing to ask, got ${state.status}`);
    // The coin the dialog previewed, as the route pins it.
    const result = await service.mint(makeIntent(), 'popup', fundingPreviewCoin(state));
    if (result.ok) throw new Error('expected the mint to be refused');
    expect(result.value.detail).toMatch(/^funding-sat-unconfirmed: /u);
    expect(result.value.consentFacts).toEqual({
      code: 'funding-sat-unconfirmed',
      userMessage: result.value.detail?.replace(/^funding-sat-unconfirmed: /u, ''),
      userMessageCounts: result.value.detailCounts,
      requests,
      landingInfo: [],
      landingInfoDetails: [],
    });
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
  });

  it('a refusal no confirmation lifts carries no consentFacts (a cat on the landing sat)', async () => {
    // The SDK's recorded cat coin: the cat on its first sat, an inscription at
    // offset 1000. Pinned as an earlier dialog would have shown it.
    const catCoin = catWithInscriptionAt1000CoinAnswers();
    const [catTxid, catVout] = catCoin.outpoint.split(':');
    const catValue = catCoin.ord.value;
    if (typeof catValue !== 'number') throw new Error('the recorded cat coin has no value');
    const [catKey] = Object.keys(catCoin.cat21OrdInscriptions);
    const catDetail = {
      ...NAMED_DETAIL,
      inscriptionIds: Object.keys(catCoin.ordInscriptions),
      catIds: [parseCatId(catKey.replace(/i0$/u, ''))],
    };
    const coin = { txid: catTxid, vout: Number(catVout), value: catValue };
    deps = makeDeps({
      spendableUtxos: vi.fn(() => Promise.resolve([coin])),
      classifyOutpoint: vi.fn(() =>
        Promise.resolve({ verdict: 'has-assets' as const, assets: catDetail })
      ),
      catUtxoContent: recordedReader(catCoin),
    });
    service = new Cat21RpcService(deps);
    const result = await service.mint(makeIntent(), 'popup', {
      ...coin,
      bucket: 'assets',
      assets: catDetail,
    });
    if (result.ok) throw new Error('expected the mint to be refused');
    expect(result.value.detail).toMatch(/^funding-sat-unconfirmed: .*so it is not used\.$/u);
    expect(result.value.consentFacts).toBeUndefined();
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
  });

  it('an autonomous mint on an asset coin answers asset-spend-not-permitted first: the assets named, no landing read, nothing built or signed', async () => {
    // The refuse policy stops an agent's mint at the funding coin's assets,
    // before the landing on that coin's first sat is read or confirmed: the
    // safer order. The answer names the assets through the existing facts.
    deps = landingDeps();
    service = new Cat21RpcService(deps);
    const result = await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh');
    if (result.ok) throw new Error('expected the autonomous mint to be refused');
    expect(result.value.reason).toBe('asset-spend-not-permitted');
    expect(result.value.assetSpendNotPermitted?.coin.assets?.inscriptionIds).toEqual([
      RECORDED_INSCRIPTION,
    ]);
    expect(result.value.assetSpendNotPermitted?.coin.txid).toBe(RECORDED_TXID);
    // The landing check never ran: it would have answered funding-sat-unconfirmed
    // with the request. (The SDK's coin choice reads the coin's content to skip a
    // coin that needs a box while another covers; that read is no landing step.)
    expect(result.value.detail).not.toMatch(/funding-sat-unconfirmed/u);
    expect(result.value.consentFacts).toBeUndefined();
    expect(deps.signSilently).not.toHaveBeenCalled();
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
  });

  it('an autonomous mint carrying confirmations is refused before anything is built', async () => {
    deps = landingDeps();
    service = new Cat21RpcService(deps);
    const result = await service.mint(makeIntent({ mode: 'autonomous' }), 'mcp-nmh', null, [
      { token: 'ab'.repeat(32) },
    ]);
    expect(result.ok ? '' : result.value.detail).toMatch(/^asset-consent-not-allowed/);
    expect(deps.spendableUtxos).not.toHaveBeenCalled();
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    expect(deps.signSilently).not.toHaveBeenCalled();
  });

  it('an intent naming ownAddresses is refused by the gate (INTENT_FIELDS), nothing signed', async () => {
    deps = landingDeps();
    service = new Cat21RpcService(deps);
    const intent: Cat21MintIntent = Object.assign(makeIntent(), {
      ownAddresses: [p2wpkhMainnet.address ?? ''],
    });
    const result = await service.mint(intent, 'popup', ANNOTATED_ASSET_PIN);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.value.detail).toMatch(/ownAddresses/);
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
  });
});

describe('Cat21RpcService: an agent never confirms what leaves with a coin', () => {
  // `assetConsents` is no intent field: confirming is for a person in the
  // dialog, so the gate refuses an intent that carries it.
  it.each([
    [
      'transfer',
      (s: Cat21RpcService, consents: unknown) => {
        const intent = { ...makeTransferIntent({ mode: 'autonomous' }), assetConsents: consents };
        return s.transfer(intent, 'mcp-nmh');
      },
    ],
    [
      'accept_bid',
      (s: Cat21RpcService, consents: unknown) => {
        const intent = {
          bidPsbt: 'ab'.repeat(120),
          expectedCatId: VALID_CAT_ID,
          expectedPriceSats: 1,
          expectedSellerUtxo: { txid: 'fe'.repeat(32), vout: 0 },
          expectedCatIds: [VALID_CAT_ID],
          expectedInscriptionIds: [],
          mode: 'autonomous' as const,
          assetConsents: consents,
        };
        return s.acceptBid(intent, 'mcp-nmh');
      },
    ],
    [
      'transfer, manual',
      (s: Cat21RpcService, consents: unknown) => {
        const intent = { ...makeTransferIntent({ mode: 'manual' }), assetConsents: consents };
        return s.transfer(intent, 'mcp-nmh');
      },
    ],
    [
      'accept_bid, manual',
      (s: Cat21RpcService, consents: unknown) => {
        const intent = {
          bidPsbt: 'ab'.repeat(120),
          expectedCatId: VALID_CAT_ID,
          expectedPriceSats: 1,
          expectedSellerUtxo: { txid: 'fe'.repeat(32), vout: 0 },
          expectedCatIds: [VALID_CAT_ID],
          expectedInscriptionIds: [],
          mode: 'manual' as const,
          assetConsents: consents,
        };
        return s.acceptBid(intent, 'mcp-nmh');
      },
    ],
  ])('%s: an intent carrying assetConsents is refused by the gate', async (_kind, run) => {
    const deps = makeDeps();
    const result = await run(new Cat21RpcService(deps), [{ token: 'ab'.repeat(32) }]);
    expect(result).toMatchObject({ ok: false });
    // The wallet's own field list (INTENT_FIELDS) has no assetConsents, so
    // the intent is refused before the SDK gate's own `asset-consent-not-allowed`.
    expect(result.ok ? '' : result.value.detail).toMatch(/takes only .*; not assetConsents$/);
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    expect(deps.signSilently).not.toHaveBeenCalled();
  });
});

describe('Cat21RpcService: an intent never names the wallet’s own addresses', () => {
  // `ownAddresses` turns a confirmation into information; the wallet takes
  // them from the account, so the gate refuses an intent that carries them.
  it.each([
    [
      'mint',
      (s: Cat21RpcService, own: unknown) => {
        const intent = { ...makeIntent({ mode: 'autonomous' }), ownAddresses: own };
        return s.mint(intent, 'mcp-nmh');
      },
    ],
    [
      'transfer',
      (s: Cat21RpcService, own: unknown) => {
        const intent = { ...makeTransferIntent({ mode: 'autonomous' }), ownAddresses: own };
        return s.transfer(intent, 'mcp-nmh');
      },
    ],
    [
      'accept_bid',
      (s: Cat21RpcService, own: unknown) => {
        const intent = {
          bidPsbt: 'ab'.repeat(120),
          expectedCatId: VALID_CAT_ID,
          expectedPriceSats: 1,
          expectedSellerUtxo: { txid: 'fe'.repeat(32), vout: 0 },
          expectedCatIds: [VALID_CAT_ID],
          expectedInscriptionIds: [],
          ownAddresses: own,
        };
        return s.acceptBid({ ...intent, mode: 'autonomous' }, 'mcp-nmh');
      },
    ],
  ])('%s: an intent carrying ownAddresses is refused by the gate', async (_kind, run) => {
    const deps = makeDeps();
    const result = await run(new Cat21RpcService(deps), [ACCOUNT_PAYMENT_ADDR]);
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? '' : result.value.detail).toMatch(/takes only .*; not ownAddresses$/);
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    expect(deps.signSilently).not.toHaveBeenCalled();
  });
});

describe('Cat21RpcService: an intent carries only its own action’s fields', () => {
  const ASK = {
    catId: VALID_CAT_ID,
    priceSats: 50_000,
    paymentAddress: ACCOUNT_PAYMENT_ADDR,
    expectedCatIds: [VALID_CAT_ID],
    expectedInscriptionIds: [],
  };
  const ACCEPT = {
    bidPsbt: 'ab'.repeat(120),
    expectedCatId: VALID_CAT_ID,
    expectedPriceSats: 1,
    expectedSellerUtxo: { txid: 'fe'.repeat(32), vout: 0 },
    expectedCatIds: [VALID_CAT_ID],
    expectedInscriptionIds: [],
  };

  const CASES: [string, string, (s: Cat21RpcService) => Promise<Cat21RpcResult>][] = [
    [
      'an accept below the floor that also carries bidSats',
      'bidSats',
      s => s.acceptBid({ ...ACCEPT, bidSats: 1, mode: 'autonomous' } as never, 'mcp-nmh'),
    ],
    [
      'an accept that also carries priceSats',
      'priceSats',
      s => s.acceptBid({ ...ACCEPT, priceSats: 1, mode: 'autonomous' } as never, 'mcp-nmh'),
    ],
    [
      'an ask that also carries bidPsbt',
      'bidPsbt',
      s => s.createAsk({ ...ASK, bidPsbt: 'ab', mode: 'autonomous' } as never, 'mcp-nmh'),
    ],
    [
      'a bid that also carries expectedPriceSats',
      'expectedPriceSats',
      s =>
        s.placeBid(
          { ...makeBuyIntent(), expectedPriceSats: 1, mode: 'autonomous' } as never,
          'mcp-nmh'
        ),
    ],
    [
      'a transfer that also carries priceSats',
      'priceSats',
      s =>
        s.transfer(
          { ...makeTransferIntent(), priceSats: 1, mode: 'autonomous' } as never,
          'mcp-nmh'
        ),
    ],
    [
      'a mint that also carries catId',
      'catId',
      s => s.mint({ ...makeIntent(), catId: VALID_CAT_ID, mode: 'autonomous' } as never, 'mcp-nmh'),
    ],
  ];

  it.each(CASES)('refuses %s before the policy and any signer', async (_name, stray, run) => {
    const deps = makeDeps();
    const result = await run(new Cat21RpcService(deps));
    expect(result).toEqual({
      ok: false,
      value: { reason: 'intent-shape-invalid', detail: expect.stringContaining(stray) },
    });
    expect(deps.evaluateAgentPolicy).not.toHaveBeenCalled();
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    expect(deps.signSilently).not.toHaveBeenCalled();
  });
});

describe('Cat21RpcService: a cat is named by its cat id, never by cat21-ord’s key', () => {
  const KEY = `${VALID_CAT_ID}i0`;
  const ASK = {
    catId: VALID_CAT_ID,
    priceSats: 50_000,
    paymentAddress: ACCOUNT_PAYMENT_ADDR,
    expectedCatIds: [VALID_CAT_ID],
    expectedInscriptionIds: [],
  };
  const ACCEPT = {
    bidPsbt: 'ab'.repeat(120),
    expectedCatId: VALID_CAT_ID,
    expectedPriceSats: 50_000,
    expectedSellerUtxo: { txid: 'fe'.repeat(32), vout: 0 },
    expectedCatIds: [VALID_CAT_ID],
    expectedInscriptionIds: [],
  };

  const CASES: [string, RegExp, (s: Cat21RpcService) => Promise<Cat21RpcResult>][] = [
    [
      'an ask whose catId is the key',
      /^cat-id-has-inscription-suffix/,
      s =>
        s.createAsk({ ...ASK, catId: KEY, expectedCatIds: [KEY], mode: 'autonomous' }, 'mcp-nmh'),
    ],
    [
      'an ask in the old shape: the cat only in expectedInscriptionIds',
      /^expected-cat-ids-not-an-array/,
      s =>
        s.createAsk(
          {
            catId: VALID_CAT_ID,
            priceSats: 50_000,
            paymentAddress: ACCOUNT_PAYMENT_ADDR,
            expectedInscriptionIds: [KEY],
            mode: 'autonomous',
          } as never,
          'mcp-nmh'
        ),
    ],
    [
      'an accept whose expectedCatIds names the cat by the key',
      /^expected-cat-ids-entry-has-inscription-suffix/,
      s => s.acceptBid({ ...ACCEPT, expectedCatIds: [KEY], mode: 'autonomous' }, 'mcp-nmh'),
    ],
    [
      'an accept whose expectedCatId is the key',
      /^expected-cat-id-has-inscription-suffix/,
      s => s.acceptBid({ ...ACCEPT, expectedCatId: KEY, mode: 'autonomous' }, 'mcp-nmh'),
    ],
    [
      'a bid that names no cat, the cat only as an inscription',
      /^expected-cat-ids-empty/,
      s =>
        s.placeBid(
          makeBuyIntent({ expectedCatIds: [], expectedInscriptionIds: [KEY], mode: 'autonomous' }),
          'mcp-nmh'
        ),
    ],
    [
      'a transfer whose catId is the key',
      /^cat-id-has-inscription-suffix/,
      s => s.transfer(makeTransferIntent({ catId: KEY, mode: 'autonomous' }), 'mcp-nmh'),
    ],
  ];

  it.each(CASES)(
    'refuses %s before the cat is read, the policy and any signer',
    async (_name, detail, run) => {
      const deps = makeDeps();
      const result = await run(new Cat21RpcService(deps));
      expect(result).toMatchObject({ ok: false, value: { detail: expect.stringMatching(detail) } });
      // Refused as sent, never converted: no coin is read for it.
      expect(deps.resolveCatUtxo).not.toHaveBeenCalled();
      expect(deps.catUtxoContent.inspectCatUtxo).not.toHaveBeenCalled();
      expect(deps.evaluateAgentPolicy).not.toHaveBeenCalled();
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.signSilently).not.toHaveBeenCalled();
    }
  );
});

describe('Cat21RpcService.limitRefusal', () => {
  const refusal = {
    allowed: false as const,
    reason: 'spend-above-action-cap' as const,
    detail: '546 > 200',
  };

  it.each([
    { kind: 'mint' as const, intent: makeIntent() },
    { kind: 'transfer' as const, intent: makeTransferIntent() },
    { kind: 'place_bid' as const, intent: makeBuyIntent() },
  ])('names the limit that refuses a $kind, as its execute does', async action => {
    const deps = makeDeps({ evaluateAgentPolicy: vi.fn(() => refusal) });
    const service = new Cat21RpcService(deps);
    const named = service.limitRefusal(action, 'popup');
    expect(named).toMatchObject({
      reason: 'policy-denied',
      detail: 'spend-above-action-cap: 546 > 200',
    });
    const asked = deps.evaluateAgentPolicy.mock.calls[0];

    const executed = await runFunded(service, action.kind, null);
    expect(executed).toEqual({ ok: false, value: named });
    // The caps are asked about the same action: its spend, its counterparties.
    expect(deps.evaluateAgentPolicy.mock.calls[1]).toEqual(asked);
    expect(deps.spendableUtxos).not.toHaveBeenCalled();
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
  });

  it('is null within the limits', () => {
    const service = new Cat21RpcService(makeDeps());
    expect(service.limitRefusal({ kind: 'mint', intent: makeIntent() }, 'popup')).toBeNull();
  });

  it('is null for a refusal that is no limit: an unread cat', () => {
    const service = new Cat21RpcService(
      makeDeps({
        resolveCatUtxo: vi.fn(() => {
          throw new Error('cat-data-not-loaded');
        }),
      })
    );
    expect(
      service.limitRefusal({ kind: 'transfer', intent: makeTransferIntent() }, 'popup')
    ).toBeNull();
  });
});

describe('Cat21RpcService: no answer to an agent points to a box of the window', () => {
  const modes = ['manual', 'autonomous'] as const;
  const kinds = ['transfer', 'accept_bid', 'create_ask', 'place_bid'] as const;
  const answers: Record<string, (outpoint: string) => Promise<CatUtxoContent>> = {
    'no answer': () => Promise.reject(new Error('no answer')),
    'an error status': () =>
      Promise.reject(new OrdHttpStatusError('returned 503', 503, 'http://ord.test')),
    'not indexed': outpoint => Promise.resolve({ ...catAt(outpoint), indexed: false, assets: [] }),
  };

  function run(
    service: Cat21RpcService,
    kind: (typeof kinds)[number],
    mode: (typeof modes)[number]
  ) {
    switch (kind) {
      case 'transfer':
        return service.transfer(makeTransferIntent({ mode }), 'mcp-nmh');
      case 'accept_bid':
        return service.acceptBid(
          {
            bidPsbt: buildRealBidPsbt(),
            expectedCatId: VALID_CAT_ID,
            expectedCatIds: [VALID_CAT_ID],
            expectedInscriptionIds: [],
            expectedPriceSats: 100_000,
            expectedSellerUtxo: {
              txid: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
              vout: 0,
            },
            mode,
          },
          'mcp-nmh'
        );
      case 'create_ask':
        return service.createAsk(
          {
            catId: VALID_CAT_ID,
            expectedCatIds: [VALID_CAT_ID],
            expectedInscriptionIds: [],
            priceSats: 100_000,
            paymentAddress: ACCOUNT_PAYMENT_ADDR,
            mode,
          },
          'mcp-nmh'
        );
      case 'place_bid':
        return service.placeBid(makeBuyIntent({ mode }), 'mcp-nmh');
      default: {
        const exhaustive: never = kind;
        return exhaustive;
      }
    }
  }

  it.each(
    kinds.flatMap(kind =>
      modes.flatMap(mode => Object.keys(answers).map(answer => [kind, mode, answer] as const))
    )
  )('%s, %s, %s', async (kind, mode, answer) => {
    const canBeConfirmed = kind === 'transfer' || kind === 'accept_bid';
    const catUtxoContent = { inspectCatUtxo: vi.fn(answers[answer]) };
    const deps =
      kind === 'accept_bid' ? makeAcceptDeps({ catUtxoContent }) : makeDeps({ catUtxoContent });
    const result = await run(new Cat21RpcService(deps), kind, mode);
    const send = vi.fn((_message: unknown) => Promise.resolve());
    await postCat21Result(send, 'request', result);
    const [told] = send.mock.calls[0];
    expect(told).toMatchObject({
      result: {
        ok: false,
        value: {
          reason: 'cat-utxo-refused',
          detail: expect.stringMatching(
            canBeConfirmed
              ? /could not be read just now, so nothing was signed\. .* I know that the contents of this coin could not be checked/u
              : /so it cannot be moved safely/u
          ),
          catUtxoRefused: { reason: 'content-unknown' },
        },
      },
    });
    expect(JSON.stringify(told)).not.toContain('confirm below');
  });
});

describe('Cat21RpcService: no answer to an agent points to something on a screen', () => {
  const DIRECTION = /\b(?:below|box(?:es)?|tick(?:ed)?|list)\b/iu;
  const kinds = ['mint', 'transfer', 'accept_bid', 'create_ask', 'place_bid'] as const;
  type Kind = (typeof kinds)[number];
  const calls = kinds.flatMap(kind =>
    (['manual', 'autonomous'] as const).map(mode => [kind, mode] as const)
  );
  const OTHER_COUNTERPARTY = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  const [NAMED_ID] = NAMED_DETAIL.inscriptionIds;

  interface Situation {
    /** What the indexes say about any coin; `catAt` when it is left out. */
    content?(outpoint: string): Promise<CatUtxoContent>;
    /** What the request names beside its cat, or in place of it. */
    names?: { catIds?: string[]; inscriptionIds?: string[] };
    deps?: Partial<Cat21RpcDeps>;
    /** The scan found the inscription of `NAMED_DETAIL` on the paying coin. */
    isAssetCoin?: boolean;
    /** A second output of a mint, right after the new cat's. */
    hasTip?: boolean;
    /** The new cat of a mint goes to the wallet's own address. */
    isToOwnAddress?: boolean;
  }

  function placed(id: string, offset: number) {
    return (outpoint: string): CatUtxoAsset => ({
      kind: 'inscription',
      inscriptionId: normalizeInscriptionId(id),
      number: 7,
      satpoint: `${outpoint}:${offset}`,
      sat: 5_000 + offset,
    });
  }
  function carrying(...assets: ((outpoint: string) => CatUtxoAsset)[]) {
    return (outpoint: string) =>
      Promise.resolve(catAt(outpoint, ...assets.map(asset => asset(outpoint))));
  }
  function only(...assets: ((outpoint: string) => CatUtxoAsset)[]) {
    return (outpoint: string) =>
      Promise.resolve({
        ...catAt(outpoint),
        valueSats: 50_000,
        assets: assets.map(asset => asset(outpoint)),
      });
  }
  function noAnswer(): Promise<never> {
    return Promise.reject(new Error('no answer'));
  }
  function notIndexed(outpoint: string) {
    return Promise.resolve({ ...catAt(outpoint), indexed: false, assets: [] });
  }

  const situations: Record<string, Situation> = {
    'no answer': { content: noAnswer },
    'an error status': {
      content: () => Promise.reject(new OrdHttpStatusError('returned 503', 503, 'http://ord.test')),
    },
    'not indexed': { content: notIndexed },
    'no answer about a coin with an inscription': { content: noAnswer, isAssetCoin: true },
    'not indexed, a coin with an inscription': { content: notIndexed, isAssetCoin: true },
    'no place on the coin': {
      content: outpoint =>
        Promise.resolve(catAt(outpoint, { ...inscriptionOnAnotherSat(outpoint), satpoint: null })),
    },
    'nothing on the coin': { content: only() },
    'no cat': { content: only(placed(NAMED_ID, 0)) },
    'cats on two sats': {
      content: outpoint =>
        Promise.resolve(catAt(outpoint, { ...bonusCatOn(outpoint), satpoint: `${outpoint}:300` })),
    },
    'an inscription on another sat': { content: carrying(inscriptionOnAnotherSat) },
    'an inscription on another sat, named': {
      content: carrying(inscriptionOnAnotherSat),
      names: { inscriptionIds: [OTHER_SAT_INSCRIPTION_ID] },
    },
    'twelve inscriptions on another sat': {
      content: carrying(
        ...Array.from({ length: 12 }, (_, position) =>
          placed(`${(position + 1).toString(16).padStart(64, 'e')}i0`, 330)
        )
      ),
    },
    runes: {
      content: outpoint =>
        Promise.resolve({
          ...catAt(outpoint),
          runeNames: ['UNCOMMON•GOODS'],
          runeBalances: { 'UNCOMMON•GOODS': { amount: '2500', divisibility: 0, symbol: null } },
        }),
    },
    'a rare sat': {
      content: outpoint => Promise.resolve({ ...catAt(outpoint), rareSats: [RARE_SAT] }),
    },
    'more rare sats than are listed': {
      content: outpoint =>
        Promise.resolve({ ...catAt(outpoint), rareSats: [RARE_SAT], moreRareSats: true }),
    },
    'an inscription on another sat, and runes': {
      content: outpoint =>
        Promise.resolve({
          ...catAt(outpoint, inscriptionOnAnotherSat(outpoint)),
          runeNames: ['UNCOMMON•GOODS'],
          runeBalances: { 'UNCOMMON•GOODS': { amount: '2500', divisibility: 0, symbol: null } },
        }),
    },
    'a second cat on the sat': {
      content: outpoint => Promise.resolve(catAt(outpoint, bonusCatOn(outpoint))),
    },
    'a name that is not on the coin': { names: { inscriptionIds: [OTHER_SAT_INSCRIPTION_ID] } },
    'the cat named twice': { names: { catIds: [VALID_CAT_ID, VALID_CAT_ID] } },
    'a spent coin': { content: spentCoinPort().inspectCatUtxo },
    'another value': {
      content: outpoint => Promise.resolve({ ...catAt(outpoint), valueSats: 547 }),
    },
    'no value': {
      content: outpoint => Promise.resolve({ ...catAt(outpoint), valueSats: null }),
    },
    'a paying coin with an inscription where the cat goes': {
      content: only(placed(NAMED_ID, 0)),
      isAssetCoin: true,
    },
    'a paying coin with an inscription where the cat goes, and one elsewhere': {
      content: only(placed(NAMED_ID, 0), placed(OTHER_SAT_INSCRIPTION_ID, 646)),
      isAssetCoin: true,
      hasTip: true,
    },
    'a paying coin with an inscription that stays, and one elsewhere': {
      content: only(placed(NAMED_ID, 0), placed(OTHER_SAT_INSCRIPTION_ID, 646)),
      isAssetCoin: true,
      hasTip: true,
      isToOwnAddress: true,
    },
    'a paying coin with an inscription elsewhere': {
      content: only(placed(NAMED_ID, 646)),
      isAssetCoin: true,
      hasTip: true,
    },
    'a paying coin that could not be scanned': {
      deps: { classifyOutpoint: vi.fn(() => Promise.reject(new Error('no answer'))) },
    },
    'no coin that pays': { deps: { spendableUtxos: vi.fn(() => Promise.resolve([])) } },
    'another coin than the one shown': {
      deps: { spendableUtxos: vi.fn(() => Promise.resolve([LARGE_COIN])) },
    },
    'a signature that fails': {
      deps: {
        signWithConfirmation: vi.fn(noAnswer),
        signSilently: vi.fn(noAnswer),
        signBidInputs: vi.fn(noAnswer),
      },
    },
  };

  function depsOf(kind: Kind, { content, deps, isAssetCoin }: Situation) {
    const overrides = {
      ...(content ? { catUtxoContent: { inspectCatUtxo: vi.fn(content) } } : {}),
      ...(isAssetCoin ? { classifyOutpoint: vi.fn(() => Promise.resolve(NAMED_ASSETS)) } : {}),
      ...deps,
    };
    return kind === 'accept_bid' ? makeAcceptDeps(overrides) : makeDeps(overrides);
  }

  function run(
    kind: Kind,
    mode: 'manual' | 'autonomous',
    situation: Situation,
    consents: { token: string }[]
  ) {
    const service = new Cat21RpcService(depsOf(kind, situation));
    const names = {
      expectedCatIds: situation.names?.catIds ?? [VALID_CAT_ID],
      expectedInscriptionIds: situation.names?.inscriptionIds ?? [],
    };
    const shown = situation.isAssetCoin
      ? ANNOTATED_ASSET_PIN
      : { ...FUNDING_COIN, bucket: 'clean' as const };
    const pin = mode === 'manual' ? shown : null;
    switch (kind) {
      case 'mint': {
        const tip = situation.hasTip ? { tip: { address: OTHER_COUNTERPARTY, value: 1_000 } } : {};
        const to = situation.isToOwnAddress ? { recipient: ACCOUNT_ORDINALS_ADDR } : {};
        return service.mint(makeIntent({ mode, ...tip, ...to }), 'mcp-nmh', pin, consents);
      }
      case 'transfer':
        return service.transfer(makeTransferIntent({ mode }), 'mcp-nmh', pin, consents);
      case 'accept_bid':
        return service.acceptBid(
          {
            bidPsbt: buildRealBidPsbt(),
            expectedCatId: VALID_CAT_ID,
            ...names,
            expectedPriceSats: 100_000,
            expectedSellerUtxo: { txid: defaultCatUtxo().txid, vout: 0 },
            mode,
          },
          'mcp-nmh',
          consents
        );
      case 'create_ask':
        return service.createAsk(
          {
            catId: VALID_CAT_ID,
            ...names,
            priceSats: 100_000,
            paymentAddress: ACCOUNT_PAYMENT_ADDR,
            mode,
          },
          'mcp-nmh'
        );
      case 'place_bid':
        return service.placeBid(makeBuyIntent({ mode, ...names }), 'mcp-nmh', pin);
      default: {
        const exhaustive: never = kind;
        return exhaustive;
      }
    }
  }

  /** The answer as the agent gets it, or null when the call went through. */
  async function refusalToldToAgent(result: Cat21RpcResult) {
    const send = vi.fn((message: { result: Cat21RpcResult }) => {
      void message;
      return Promise.resolve();
    });
    await postCat21Result(message => send(asAnswer(message)), 'request', result);
    const { result: told } = send.mock.calls[0][0];
    return told.ok ? null : told.value;
  }
  function asAnswer(message: unknown): { result: Cat21RpcResult } {
    if (typeof message !== 'object' || message === null || !('result' in message))
      throw new Error('expected an answer');
    return JSON.parse(JSON.stringify(message));
  }

  function takesConsent(kind: Kind, mode: string) {
    return mode === 'manual' && ['mint', 'transfer', 'accept_bid'].includes(kind);
  }

  /** Every refusal of one kind of call, with the situation it comes from. */
  async function refusalsOf(kind: Kind, mode: 'manual' | 'autonomous') {
    const refusals = [];
    for (const [name, situation] of Object.entries(situations)) {
      for (const consents of takesConsent(kind, mode) ? [[], [{ token: 'ab'.repeat(32) }]] : [[]]) {
        const told = await refusalToldToAgent(await run(kind, mode, situation, consents));
        if (told)
          refusals.push({ name: `${name}${consents.length > 0 ? ', confirmed' : ''}`, told });
      }
    }
    return refusals;
  }

  it.each(calls)('%s, %s', async (kind, mode) => {
    const refusals = await refusalsOf(kind, mode);
    expect(refusals.length).toBeGreaterThan(5);
    const pointing = refusals.filter(({ told }) => DIRECTION.test(JSON.stringify(told)));
    expect(pointing.map(({ name, told }) => [name, told.detail])).toEqual([]);
  });

  /** A refusal without its texts, which an agent reads in words of its own. */
  function withoutTexts({
    detail: _detail,
    detailCounts: _detailCounts,
    textForAgent: _textForAgent,
    catUtxoRefused,
    consentFacts,
    ...denial
  }: Cat21RpcDenied) {
    return {
      ...denial,
      catUtxoRefused: catUtxoRefused && { ...catUtxoRefused, message: null },
      consentFacts: consentFacts && {
        ...consentFacts,
        userMessage: null,
        userMessageCounts: null,
      },
    };
  }

  /** Every refusal of one kind of call as the service gives it to the window. */
  async function windowRefusalsOf(kind: Kind, mode: 'manual' | 'autonomous') {
    const refusals = [];
    for (const [name, situation] of Object.entries(situations)) {
      const result = await run(kind, mode, situation, []);
      if (!result.ok) refusals.push({ name, result, denial: result.value });
    }
    return refusals;
  }

  it.each(calls)('%s, %s: an agent gets every fact the window has', async (kind, mode) => {
    const refusals = await windowRefusalsOf(kind, mode);
    expect(refusals.length).toBeGreaterThan(5);
    for (const { name, result, denial } of refusals) {
      const told = await refusalToldToAgent(result);
      if (!told) throw new Error('expected the agent to be refused too');
      expect(withoutTexts(told), name).toEqual(JSON.parse(JSON.stringify(withoutTexts(denial))));
    }
  });

  it('has every fact in at least one refusal, so that its loss shows', async () => {
    const all: Cat21RpcDenied[] = [];
    for (const [kind, mode] of calls) {
      all.push(...(await windowRefusalsOf(kind, mode)).map(({ denial }) => denial));
    }
    // The answer is written anew for an agent only where its text is another one.
    const rewritten = all.filter(({ textForAgent }) => textForAgent !== undefined);
    const coins = rewritten.flatMap(({ catUtxoRefused }) => catUtxoRefused ?? []);
    const asked = rewritten.flatMap(({ consentFacts }) => consentFacts ?? []);
    const facts = {
      assets: coins.some(({ assets }) => assets.length > 0),
      runeNames: coins.some(({ runeNames }) => runeNames.length > 0),
      runeBalances: coins.some(({ runeBalances }) => runeBalances !== null),
      rareSats: coins.some(({ rareSats }) => rareSats.length > 0),
      moreRareSats: coins.some(({ moreRareSats }) => moreRareSats),
      catIds: coins.some(({ catIds }) => catIds.length > 0),
      inscriptionIds: coins.some(({ inscriptionIds }) => inscriptionIds.length > 0),
      unknownCause: coins.some(({ unknownCause }) => unknownCause !== null),
      requests: asked.some(({ requests }) => requests.length > 0),
      landingInfo: asked.some(({ landingInfo }) => landingInfo.length > 0),
      landingInfoDetails: asked.some(({ landingInfoDetails }) => landingInfoDetails.length > 0),
      funding: all.some(({ funding }) => funding),
      fundingSelectionChanged: all.some(denial => denial.fundingSelectionChanged),
      assetSpendNotPermitted: all.some(denial => denial.assetSpendNotPermitted),
    };
    expect(Object.entries(facts).filter(([, isThere]) => !isThere)).toEqual([]);
  });

  it('covers every reason a cat’s coin is refused for, and every code of a mint that asks', async () => {
    const all = [];
    for (const [kind, mode] of calls) all.push(...(await refusalsOf(kind, mode)));
    const reasons: Record<CatUtxoRefusalReason, true> = {
      'content-unknown': true,
      'no-cat': true,
      'multiple-cats': true,
      'additional-inscriptions': true,
      runes: true,
      'rare-sats': true,
      'duplicate-name': true,
      'nothing-on-input': true,
      'not-named': true,
      'not-on-input': true,
      'offset-not-zero': true,
      spent: true,
    };
    const seen = new Set(all.flatMap(({ told }) => told.catUtxoRefused?.reason ?? []));
    // The gate refuses a request that names a cat twice before its coin is read.
    expect([...seen, 'duplicate-name'].sort()).toEqual(Object.keys(reasons).sort());
    const mintCodes = all.flatMap(({ told }) =>
      told.catUtxoRefused ? [] : (told.consentFacts?.code ?? [])
    );
    expect([...new Set(mintCodes)].sort()).toEqual([
      'asset-consent-stale',
      'funding-assets-leave',
      'funding-sat-position-unknown',
      'funding-sat-unconfirmed',
    ]);
  });

  it.each([
    [
      'no answer about a coin with an inscription',
      'funding-sat-position-unknown',
      /^I know that this coin carries Inscription [0-9a-f]{64}i0, but not on which of its sats/u,
    ],
    [
      'a paying coin with an inscription where the cat goes',
      'funding-sat-unconfirmed',
      /^I know that Inscription [0-9a-f]{64}i0 goes to the recipient \(\w+\), together with the new cat on its sat\.$/u,
    ],
    [
      'a paying coin with an inscription elsewhere',
      'funding-assets-leave',
      /^I know that Inscription [0-9a-f]{64}i0 goes to an address that is not yours \(\w+\)\.$/u,
    ],
    [
      'a paying coin with an inscription where the cat goes, and one elsewhere',
      'funding-sat-unconfirmed',
      /^I know that Inscription [0-9a-f]{64}i0 goes to the recipient \(\w+\), together with the new cat on its sat\. .*Inscription [0-9a-f]{64}i0 goes to an address that is not yours \(\w+\)\.$/u,
    ],
  ])(
    'a mint, %s: the window points to its box, the agent reads the SDK’s text',
    async (name, code, statement) => {
      const result = await run('mint', 'manual', situations[name], []);
      if (result.ok) throw new Error('expected the mint to be refused');
      const { consentFacts, detail } = result.value;
      expect(detail).toContain(consentFacts?.userMessage);
      expect(clickRefusalView(result.value).consentRefusal?.message).toMatch(/below/u);
      const told = await refusalToldToAgent(result);
      const statements = statementsForAgent(result.value);
      expect(statements).toMatch(statement);
      expect(told?.detail).toBe(`${code}: ${ASKS_THE_OWNER}${statements}`);
      expect(told?.consentFacts).toMatchObject({
        code,
        userMessage: ASKS_THE_OWNER + statements,
      });
      expect(told?.consentFacts?.requests).toEqual(consentFacts?.requests);
      expect(told?.detailCounts).toBeUndefined();
      expect(told?.consentFacts?.userMessageCounts).toEqual([]);
    }
  );
});

describe('Cat21RpcService.mint: a paying coin with more rare sats than the scan lists', () => {
  const OUTPOINT = `${FUNDING_COIN.txid}:${FUNDING_COIN.vout}`;
  const CAT_ID = parseCatId('77'.repeat(32));
  const INSCRIPTION = normalizeInscriptionId(`${'aa'.repeat(32)}i0`);
  const LISTED = Array.from({ length: 1_000 }, (_, i) => ({
    sat: String((i + 2) * 5_000_000_000),
    offset: i + 1,
    block: i + 2,
    kind: 'uncommon' as const,
  }));
  const [{ sat, block }] = LISTED;

  function depsWith(assets: CatUtxoAsset[], over: Partial<UtxoAssetDetail> = {}) {
    const detail = {
      ...NAMED_DETAIL,
      inscriptionIds: assets.flatMap(a => (a.kind === 'inscription' ? [a.inscriptionId] : [])),
      catIds: assets.flatMap(a => (a.kind === 'cat' ? [a.catId] : [])),
      cats: assets.flatMap(a =>
        a.kind === 'cat' ? [{ catId: a.catId, number: a.number, sat: null }] : []
      ),
      rareSat: { sat, block, rarity: 'uncommon' as const },
      rareSats: LISTED,
      moreRareSats: true,
      ...over,
    };
    return makeDeps({
      classifyOutpoint: vi.fn(() =>
        Promise.resolve({ verdict: 'has-assets' as const, assets: detail })
      ),
      catUtxoContent: {
        inspectCatUtxo: vi.fn(() =>
          Promise.resolve({
            indexed: true,
            spent: false,
            assets,
            runeNames: [],
            runeBalances: null,
            rareSats: [],
            moreRareSats: false,
          })
        ),
      },
    });
  }

  const CAT_IN_THE_FEE: CatUtxoAsset = {
    kind: 'cat',
    catId: CAT_ID,
    number: 7,
    satpoint: `${OUTPOINT}:${FUNDING_COIN.value - 100}`,
    sat: null,
  };
  const INSCRIPTION_ON_FIRST_SAT: CatUtxoAsset = {
    kind: 'inscription',
    inscriptionId: INSCRIPTION,
    number: 9,
    satpoint: `${OUTPOINT}:0`,
    sat: null,
  };

  it.each<[string, CatUtxoAsset[], object, string, string[]]>([
    ['nothing else', [], {}, 'more than 1 000 rare sats', []],
    [
      'a cat that leaves',
      [CAT_IN_THE_FEE],
      {},
      'Cat #7, which leaves your wallet with this transaction, and more than 1 000 rare sats',
      [CAT_ID],
    ],
    [
      'an inscription on the sat of the new cat',
      [INSCRIPTION_ON_FIRST_SAT],
      {},
      'Inscription aaaaaaaa…aaaaaai0 on the sat the new cat goes onto, and more than 1 000 rare sats',
      [INSCRIPTION],
    ],
    ['none is listed', [], { rareSats: [], moreRareSats: false }, 'rare sats', []],
  ])(
    '%s: an agent reads the sentence of the window, nobody is asked to confirm, nothing signed',
    async (_name, assets, over, carries, ids) => {
      const deps = depsWith(assets, over);
      const { coin, sentence } = await picked(deps);

      const result = await new Cat21RpcService(deps).mint(makeIntent(), 'mcp-nmh', coin);
      const told = answerForAgent(result);
      if (told.ok) throw new Error('expected the mint to be refused');
      const { detail, detailCounts, consentFacts, anotherCoinNeeded } = told.value;
      expect(detail?.replace(/^funding-[a-z-]+: /u, '')).toBe(
        `The coin paying for this mint carries ${carries}, some of which can leave your wallet with this transaction. Pick another coin.`
      );
      expect(detail).toContain(sentence?.replaceAll(NBSP, ' '));
      expect(consentFacts).toBeUndefined();
      expect(anotherCoinNeeded?.outpoint).toBe(OUTPOINT);
      expect(anotherCoinNeeded?.items.map(({ id }) => id)).toEqual(ids);
      expect(detail).toContain(anotherCoinNeeded?.message);
      expect(result.ok ? null : clickRefusalView(result.value)).toEqual({
        error: sentence,
        consentRefusal: null,
      });
      const rareSats = detailCounts?.find(({ kind }) => kind === 'rare-sat');
      expect(rareSats).toMatchObject({ complete: false });
      expect(rareSats?.items).toHaveLength('rareSats' in over ? 0 : 1_000);
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.broadcast).not.toHaveBeenCalled();
    }
  );

  /** The coin as the dialog lists it, what the dialog says after its pick, and its real tokens. */
  async function picked(deps: Cat21RpcDeps) {
    const first = await simulateFundingPreview(makeIntent(), deps, null);
    const coin = 'picker' in first ? first.picker.candidates[0] : undefined;
    if (!coin) throw new Error(`expected a coin to pick, got ${first.status}`);
    const shown = await simulateFundingPreview(makeIntent(), deps, coin);
    const { paymentAddress, paymentPublicKey, ordinalsAddress } = defaultAccountCtx();
    if (!paymentPublicKey || !ordinalsAddress) throw new Error('the test account has no keys');
    const { simulation } = await previewMint(
      {
        walletType: KnownOrdinalWalletType.cat21wallet,
        network: Network.Mainnet,
        paymentPublicKey: hex.decode(paymentPublicKey),
        paymentAddress,
        recipientAddress: makeIntent().recipient,
        feeRatePerVbyte: makeIntent().feeRate,
        ownAddresses: [paymentAddress, ordinalsAddress],
        fundingTopology: 'separate-payment-address',
        selectedFundingUtxo: coin,
      },
      {
        utxos: { spendableUtxos: deps.spendableUtxos },
        scan: { classify: deps.classifyOutpoint },
        catUtxoContent: deps.catUtxoContent,
      }
    );
    return {
      coin,
      sentence: 'picker' in shown ? shown.mintLanding?.refusal : undefined,
      requests: simulation.assetConsentRequests,
    };
  }

  function placesNotRead() {
    return {
      ...depsWith([INSCRIPTION_ON_FIRST_SAT]),
      catUtxoContent: { inspectCatUtxo: () => Promise.reject(new Error('ord answered HTTP 503')) },
    };
  }

  it('whose places could not be read: the sentence of the window, and nothing to confirm', async () => {
    const deps = placesNotRead();
    const { coin, sentence } = await picked(deps);
    expect(sentence).toBe('This coin could not be read, so it cannot be moved safely. Try again.');
    const result = await new Cat21RpcService(deps).mint(makeIntent(), 'mcp-nmh', coin);
    const told = answerForAgent(result);
    if (told.ok || result.ok) throw new Error('expected the mint to be refused');
    expect(told.value.detail).toMatch(/^funding-[a-z-]+: This coin could not be read, so it/u);
    expect(told.value.consentFacts).toBeUndefined();
    expect(told.value.detailCounts).toBeUndefined();
    expect(told.value.anotherCoinNeeded).toMatchObject({
      outpoint: OUTPOINT,
      message: sentence,
      unchecked: { known: [{ id: INSCRIPTION }] },
    });
    expect(told.value.anotherCoinNeeded?.moreRareSats?.items).toHaveLength(1_000);
    expect(clickRefusalView(result.value)).toEqual({ error: sentence, consentRefusal: null });
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
  });

  it.each([
    ['read to the end', () => depsWith([INSCRIPTION_ON_FIRST_SAT]), /^funding-sat-unconfirmed: /u],
    ['whose places could not be read', placesNotRead, /^funding-sat-position-unknown: /u],
  ])('%s: the real token of its request does not sign it', async (_name, depsOf, refusal) => {
    const deps = depsOf();
    const { coin, sentence, requests } = await picked(deps);
    expect(requests).toHaveLength(1);
    const consents = requests.map(({ token }) => ({ token }));
    const result = await new Cat21RpcService(deps).mint(makeIntent(), 'popup', coin, consents);
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    expect(deps.broadcast).not.toHaveBeenCalled();
    if (result.ok) throw new Error('expected the mint to be refused');
    // The wallet's own check: the SDK takes the token, and would call another one stale.
    expect(result.value.detail).toMatch(refusal);
    expect(result.value.anotherCoinNeeded?.message).toBe(sentence);
    expect(result.value.consentFacts).toBeUndefined();
  });

  it('the token of another coin does not sign it', async () => {
    const deps = depsWith([INSCRIPTION_ON_FIRST_SAT], {
      rareSats: [LISTED[0]],
      moreRareSats: false,
    });
    const { coin, requests } = await picked(deps);
    const OTHER = { txid: 'ce'.repeat(32), vout: 0, value: FUNDING_COIN.value };
    const others = await picked({
      ...deps,
      spendableUtxos: () => Promise.resolve([OTHER]),
      catUtxoContent: {
        inspectCatUtxo: async () => ({
          ...(await deps.catUtxoContent.inspectCatUtxo(OUTPOINT)),
          assets: [{ ...INSCRIPTION_ON_FIRST_SAT, satpoint: `${OTHER.txid}:0:0` }],
        }),
      },
    });
    const [ofOther] = others.requests;
    expect(ofOther.token).not.toBe(requests[0].token);
    const result = await new Cat21RpcService(deps).mint(makeIntent(), 'popup', coin, [
      { token: ofOther.token },
    ]);
    if (result.ok) throw new Error('expected the mint to be refused');
    expect(result.value.detail).toMatch(/^asset-consent-stale: /u);
    // The signer books the spend before it signs, so nothing is booked either.
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    expect(deps.broadcast).not.toHaveBeenCalled();
  });

  it('a check before signing that fails refuses the mint: nothing signed', async () => {
    const deps = depsWith([INSCRIPTION_ON_FIRST_SAT], {
      rareSats: [LISTED[0]],
      moreRareSats: false,
    });
    const { coin, requests } = await picked(deps);
    const consents = requests.map(({ token }) => ({ token }));
    vi.mocked(previewMint).mockRejectedValueOnce(new Error('the check failed'));
    const refused = await new Cat21RpcService(deps).mint(makeIntent(), 'popup', coin, consents);
    if (refused.ok) throw new Error('expected the mint to be refused');
    expect(refused.value.detail).toBe('build-failed: the check failed');
    // The signer books the spend before it signs, so nothing is booked either.
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    expect(deps.broadcast).not.toHaveBeenCalled();
    // The same tokens sign once the check answers.
    const signed = await new Cat21RpcService(deps).mint(makeIntent(), 'popup', coin, consents);
    expect(signed.ok).toBe(true);
    expect(deps.signWithConfirmation).toHaveBeenCalledTimes(1);
  });

  it('whose scan answers only after the mint gave it up: refused as changed, not signed', async () => {
    const CLEAN = { txid: 'ce'.repeat(32), vout: 0, value: FUNDING_COIN.value };
    const SILENT = { txid: 'cf'.repeat(32), vout: 0, value: FUNDING_COIN.value };
    const unreadable = {
      ...placesNotRead(),
      classifyOutpoint: () => Promise.reject(new NoAnswerError('no answer')),
    };
    const { coin, requests } = await picked(unreadable);
    const consents = requests.map(({ token }) => ({ token }));

    const detail = await depsWith([INSCRIPTION_ON_FIRST_SAT]).classifyOutpoint(OUTPOINT);
    const late = Promise.withResolvers<void>();
    const deps = {
      ...makeDeps(),
      spendableUtxos: () => Promise.resolve([FUNDING_COIN, CLEAN, SILENT]),
      classifyOutpoint: async (outpoint: string) => {
        if (outpoint.startsWith(SILENT.txid)) throw new NoAnswerError('no answer');
        await late.promise;
        return outpoint === OUTPOINT ? detail : 'clean';
      },
      catUtxoContent: {
        // Asked once the scans were given up; their answers come now.
        inspectCatUtxo: () => {
          late.resolve();
          return Promise.reject(new Error('ord answered HTTP 503'));
        },
      },
    };
    vi.useFakeTimers();
    try {
      const mint = new Cat21RpcService(deps).mint(makeIntent(), 'popup', coin, consents);
      await vi.runAllTimersAsync();
      const result = await mint;
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.broadcast).not.toHaveBeenCalled();
      if (result.ok) throw new Error('expected the mint to be refused');
      expect(result.value.reason).toBe('funding-selection-changed');
      expect(result.value.fundingSelectionChanged?.droppedSelection).toMatchObject({
        txid: FUNDING_COIN.txid,
        reason: 'contents-changed',
      });
      // The check would have looked at the other coin, which needs no confirmation.
      expect(result.value.fundingSelectionChanged?.recommendation.recommended?.txid).toBe(
        CLEAN.txid
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('that turns into one the window has a box for while the mint runs: still not signed', async () => {
    const deps = depsWith([INSCRIPTION_ON_FIRST_SAT]);
    const { coin, sentence, requests } = await picked(deps);
    const consents = requests.map(({ token }) => ({ token }));
    const fewer = depsWith([INSCRIPTION_ON_FIRST_SAT], {
      rareSats: [LISTED[0]],
      moreRareSats: false,
    });
    const now = await deps.classifyOutpoint(OUTPOINT);
    const later = await fewer.classifyOutpoint(OUTPOINT);
    const classifyOutpoint = vi.fn(() => Promise.resolve(later)).mockResolvedValueOnce(now);
    const changing = { ...deps, classifyOutpoint };
    const result = await new Cat21RpcService(changing).mint(makeIntent(), 'popup', coin, consents);
    if (result.ok) throw new Error('expected the mint to be refused');
    expect(result.value.detail).toMatch(/^funding-sat-unconfirmed: /u);
    expect(result.value.anotherCoinNeeded?.message).toBe(sentence);
    expect(classifyOutpoint).toHaveBeenCalledTimes(1);
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
  });

  it('an agent on its own does not spend it, and reads the cause, the coin and its rare sats', async () => {
    const deps = depsWith([]);
    const result = await new Cat21RpcService(deps).mint(
      makeIntent({ mode: 'autonomous' }),
      'mcp-nmh'
    );
    const told = answerForAgent(result);
    if (told.ok) throw new Error('expected the mint to be refused');
    expect(told.value.funding).toMatchObject({
      cause: 'many-assets',
      recommendation: { recommended: { txid: FUNDING_COIN.txid, assets: { moreRareSats: true } } },
    });
    expect(told.value.funding?.recommendation.recommended?.assets?.rareSats).toHaveLength(1_000);
    expect(JSON.stringify(told.value)).not.toMatch(/could not be read|confirm/iu);
    expect(deps.signSilently).not.toHaveBeenCalled();
    expect(deps.broadcast).not.toHaveBeenCalled();
  });
});

describe('Cat21RpcService: a cat’s coin with an asset whose place the index does not name', () => {
  const UNPLACED = {
    inspectCatUtxo: vi.fn((outpoint: string) =>
      Promise.resolve(catAt(outpoint, { ...inscriptionOnAnotherSat(outpoint), satpoint: null }))
    ),
  };
  const anyToken = [{ token: 'ab'.repeat(32) }];

  it.each([
    [
      'a transfer',
      () => {
        const deps = makeDeps({ catUtxoContent: UNPLACED });
        return {
          deps,
          run: (consents: { token: string }[]) =>
            new Cat21RpcService(deps).transfer(makeTransferIntent(), 'popup', null, consents),
        };
      },
    ],
    [
      'an accept',
      () => {
        const deps = makeAcceptDeps({ catUtxoContent: UNPLACED });
        return {
          deps,
          run: (consents: { token: string }[]) =>
            new Cat21RpcService(deps).acceptBid(
              {
                bidPsbt: buildRealBidPsbt(),
                expectedCatId: VALID_CAT_ID,
                expectedCatIds: [VALID_CAT_ID],
                expectedInscriptionIds: [OTHER_SAT_INSCRIPTION_ID],
                expectedPriceSats: 100_000,
                expectedSellerUtxo: { txid: defaultCatUtxo().txid, vout: 0 },
              },
              'popup',
              consents
            ),
        };
      },
    ],
  ])('%s: refused, there is nothing to confirm and nothing signed', async (_name, prepare) => {
    for (const consents of [[], anyToken]) {
      const { deps, run } = prepare();
      const result = await run(consents);
      if (result.ok) throw new Error('expected a refusal');
      expect(result.value).toMatchObject({
        reason: 'cat-utxo-refused',
        catUtxoRefused: { reason: 'content-unknown', unknownCause: { kind: 'unplaced' } },
      });
      expect(result.value.consentFacts).toBeUndefined();
      expect(deps.signWithConfirmation).not.toHaveBeenCalled();
      expect(deps.broadcast).not.toHaveBeenCalled();
    }
  });
});

describe('every error and every code of the SDK has a decision here', () => {
  type Sdk = typeof sdk;
  type SdkErrorName = {
    [Name in keyof Sdk]: Sdk[Name] extends new (...args: never) => Error ? Name : never;
  }[keyof Sdk];
  type CodeOf<Name> = Name extends SdkErrorName
    ? InstanceType<Sdk[Name]> extends { code: infer Code }
      ? Code extends string
        ? string extends Code
          ? never
          : Code
        : never
      : never
    : never;
  type SdkErrorCode = CodeOf<SdkErrorName> | sdk.TxFailureCode;

  const ADD_FUNDS = 'Add funds to your wallet, then try again.';
  const GENERAL = 'This could not be completed. Refresh and try again.';
  const OUTPOINT = `${FUNDING_COIN.txid}:0`;
  const coin = { ...FUNDING_COIN, bucket: 'failed' as const };
  const recommendation = {
    status: 'expert-required' as const,
    recommended: coin,
    candidates: [coin],
  };

  const errors: Record<SdkErrorName, { error: Error; says: string }> = {
    FundingNotReadyError: {
      error: new sdk.FundingNotReadyError('insufficient-funds', 'any words'),
      says: ADD_FUNDS,
    },
    FundingBlockedError: {
      error: new sdk.FundingBlockedError(recommendation),
      says: 'A funding coin could not be checked for assets right now. Try again in a moment.',
    },
    FundingSelectionChangedError: {
      error: new sdk.FundingSelectionChangedError(
        { txid: FUNDING_COIN.txid, vout: 0, reason: 'gone' },
        recommendation
      ),
      says: 'The funding coin changed since you reviewed it. Check the details and approve again.',
    },
    AssetSpendNotPermittedError: {
      error: new sdk.AssetSpendNotPermittedError(coin, recommendation),
      says: 'The only coin that can pay for this carries assets, so it was not spent. Send plain Bitcoin to your wallet, then try again.',
    },
    CoinDetailsDifferError: {
      error: new sdk.CoinDetailsDifferError(OUTPOINT, 'any words'),
      says: 'The details of a coin for this transaction do not match the transaction it comes from, so the coin is not used and nothing was sent. Try again in a moment.',
    },
    BidValueDiffersError: {
      error: new sdk.BidValueDiffersError(OUTPOINT, 'any words'),
      says: GENERAL,
    },
    CatUtxoRefusedError: {
      error: new sdk.CatUtxoRefusedError(OUTPOINT, {
        reason: 'no-cat',
        content: null,
        unknownCause: null,
        catIds: [],
        inscriptionIds: [],
        unitSatpoint: null,
      }),
      says: 'This coin carries no cat.',
    },
    InscribeInputError: {
      error: new sdk.InscribeInputError('batch-empty', 'any words', 'Any words.'),
      says: GENERAL,
    },
    BroadcastOutcomeUnknownError: {
      error: new sdk.BroadcastOutcomeUnknownError('any words'),
      says: outcomeUnknownText.line,
    },
    // No action of this wallet ends with one of these: they belong to a wallet beside a
    // page, to a pasted transaction, to a watched key, to an inscription that cannot be
    // finished, or a port answers them before.
    AmountBackError: { error: new sdk.AmountBackError('Any words.', 'any words'), says: GENERAL },
    BroadcastNotSentError: { error: new sdk.BroadcastNotSentError(null), says: GENERAL },
    CoinSpentUnsureError: {
      error: new sdk.CoinSpentUnsureError('mint', 'any words'),
      says: GENERAL,
    },
    FundingPreviewStaleError: { error: new sdk.FundingPreviewStaleError(null), says: GENERAL },
    InscribeRevealPendingError: {
      error: new sdk.InscribeRevealPendingError({
        commitTxId: 'aa',
        revealTxId: 'bb',
        commitAddress: '',
        commitHex: '',
        revealHex: '',
        reason: 'any words',
        kept: false,
      }),
      says: GENERAL,
    },
    NoAnswerError: { error: new sdk.NoAnswerError('any words'), says: GENERAL },
    NotReplacedInputError: {
      error: new sdk.NotReplacedInputError(OUTPOINT, 'aa', null, null),
      says: GENERAL,
    },
    OrdHttpStatusError: { error: new sdk.OrdHttpStatusError('any words', 503, ''), says: GENERAL },
    SignedPsbtError: {
      error: new sdk.SignedPsbtError({ code: 'signed-psbt-invalid', sentence: 'Any words.' }),
      says: GENERAL,
    },
    WalletConnectError: { error: new sdk.WalletConnectError('any words'), says: GENERAL },
    WalletLeftError: { error: new sdk.WalletLeftError('sent'), says: GENERAL },
    WalletNotConnectedError: { error: new sdk.WalletNotConnectedError(), says: GENERAL },
    WalletRequestError: {
      error: new sdk.WalletRequestError('any words', { code: null, walletMessage: null }),
      says: GENERAL,
    },
    WatchOnlyDeriveError: {
      error: new sdk.WatchOnlyDeriveError('invalid-key', 'any words'),
      says: GENERAL,
    },
  };

  async function saidAfter(error: Error) {
    vi.mocked(sdk.executeMint).mockRejectedValueOnce(error);
    const deps = makeDeps();
    const result = await new Cat21RpcService(deps).mint(makeIntent(), 'popup');
    if (result.ok) throw new Error('expected the mint to be refused');
    expect(deps.signWithConfirmation).not.toHaveBeenCalled();
    const { error: said, consentRefusal } = clickRefusalView(result.value);
    return said ?? consentRefusal?.message;
  }

  it('names every error the SDK exports', () => {
    const exported = Object.entries(sdk)
      .filter(([, value]) => typeof value === 'function' && value.prototype instanceof Error)
      .map(([name]) => name);
    expect(Object.keys(errors).sort()).toEqual(exported.sort());
  });

  it.each(Object.entries(errors))('%s', async (_name, { error, says }) => {
    expect(await saidAfter(error)).toBe(says);
  });

  it('coins that are still being checked: a sentence of its own, behind a code of its own', async () => {
    const sentence = 'Still checking what the funding coins hold. Try again in a moment.';
    const error = new sdk.FundingNotReadyError('funding-scanning', sentence);
    vi.mocked(sdk.executeMint).mockRejectedValueOnce(error);
    expect(await new Cat21RpcService(makeDeps()).mint(makeIntent(), 'popup')).toEqual({
      ok: false,
      value: { reason: 'intent-invariant-violated', detail: `funding-scanning: ${sentence}` },
    });
    expect(await saidAfter(error)).toBe(sentence);
    expect(await saidAfter(new sdk.FundingNotReadyError('funding-scanning', 'any words'))).toBe(
      sentence
    );
  });

  const codes: Record<SdkErrorCode, 'add funds' | 'not a lack of funds'> = {
    'insufficient-funds': 'add funds',
    'invalid-inscription-id': 'not a lack of funds',
    'duplicate-gallery-item': 'not a lack of funds',
    'duplicate-trait': 'not a lack of funds',
    'invalid-trait-value': 'not a lack of funds',
    'invalid-json-metadata': 'not a lack of funds',
    'properties-conflict': 'not a lack of funds',
    'body-or-delegate-required': 'not a lack of funds',
    'output-below-dust': 'not a lack of funds',
    'envelope-field-not-allowed': 'not a lack of funds',
    'sat-offset-outside-utxo': 'not a lack of funds',
    'sat-offset-needs-padding': 'not a lack of funds',
    'padding-not-needed': 'not a lack of funds',
    'sat-utxo-must-be-taproot': 'not a lack of funds',
    'sat-utxo-key-mismatch': 'not a lack of funds',
    'no-padding-coin-available': 'not a lack of funds',
    'parent-not-found': 'not a lack of funds',
    'parent-not-owned': 'not a lack of funds',
    'parent-must-be-taproot': 'not a lack of funds',
    'action-input-carries-assets': 'not a lack of funds',
    'action-input-unchecked': 'not a lack of funds',
    'funding-sat-unconfirmed': 'not a lack of funds',
    'funding-assets-leave': 'not a lack of funds',
    'funding-sat-position-unknown': 'not a lack of funds',
    'funding-inscription-not-found': 'not a lack of funds',
    'asset-consent-stale': 'not a lack of funds',
    'outpoint-spent': 'not a lack of funds',
    'reveal-too-heavy': 'not a lack of funds',
    'properties-too-large': 'not a lack of funds',
    'property-compression-ratio': 'not a lack of funds',
    'brotli-wasm-missing': 'not a lack of funds',
    'sat-utxo-must-be-selected': 'not a lack of funds',
    'batch-empty': 'not a lack of funds',
    'batch-destination-not-allowed': 'not a lack of funds',
    'batch-satpoint-required': 'not a lack of funds',
    'batch-satpoint-not-allowed': 'not a lack of funds',
    'batch-duplicate-satpoint': 'not a lack of funds',
    'batch-postage-not-allowed': 'not a lack of funds',
    'batch-sat-offset-not-allowed': 'not a lack of funds',
    'unsupported-payment-address': 'not a lack of funds',
    'package-check-unavailable': 'not a lack of funds',
    'package-rejected': 'not a lack of funds',
    'pair-not-saved': 'not a lack of funds',
    'export-not-saved': 'not a lack of funds',
    'package-not-accepted': 'not a lack of funds',
    'commit-outcome-unknown': 'not a lack of funds',
    'reveal-pending': 'not a lack of funds',
    'fee-below-relay-minimum': 'not a lack of funds',
    'replacement-fee-too-low': 'not a lack of funds',
    'inputs-missing-or-spent': 'not a lack of funds',
    'already-sent': 'not a lack of funds',
    'mint-coin-spent': 'not a lack of funds',
    'transfer-coin-spent': 'not a lack of funds',
    'accept-coin-spent': 'not a lack of funds',
    'unconfirmed-chain-too-long': 'not a lack of funds',
    'fee-above-node-maximum': 'not a lack of funds',
    'not-standard': 'not a lack of funds',
    'not-accepted-yet': 'not a lack of funds',
    'signature-or-script-refused': 'not a lack of funds',
    'wallet-declined': 'not a lack of funds',
    'wallet-left': 'not a lack of funds',
    'wallet-left-unpublished': 'not a lack of funds',
    'wallet-not-connected': 'not a lack of funds',
    'wallet-changed-transaction': 'not a lack of funds',
    'wallet-changed-transaction-unpublished': 'not a lack of funds',
    'wallet-signed-partly': 'not a lack of funds',
    'wallet-signed-partly-unpublished': 'not a lack of funds',
    'coin-details-differ': 'not a lack of funds',
    'bid-value-differs': 'not a lack of funds',
    'network-unreachable': 'not a lack of funds',
    'broadcast-busy': 'not a lack of funds',
    'broadcast-outcome-unknown': 'not a lack of funds',
    unknown: 'not a lack of funds',
    'coins-unavailable': 'not a lack of funds',
    'preview-failed': 'not a lack of funds',
    'bid-unreadable': 'not a lack of funds',
    'preview-stale': 'not a lack of funds',
    'cat-utxo-refused': 'not a lack of funds',
    'signed-psbt-unreadable': 'not a lack of funds',
    'signed-psbt-unsigned': 'not a lack of funds',
    'signed-psbt-different': 'not a lack of funds',
    'signed-psbt-invalid': 'not a lack of funds',
    'funding-scanning': 'not a lack of funds',
    'funding-blocked': 'not a lack of funds',
    'funding-selection-changed': 'not a lack of funds',
    'funding-preview-stale': 'not a lack of funds',
    'asset-spend-not-permitted': 'not a lack of funds',
    'not-replaced-input': 'not a lack of funds',
    'repeat-not-confirmed': 'not a lack of funds',
    'invalid-key': 'not a lack of funds',
    'unrecognised-prefix': 'not a lack of funds',
    'network-mismatch': 'not a lack of funds',
    'script-type-conflict': 'not a lack of funds',
    'script-type-ambiguous': 'not a lack of funds',
    'invalid-args': 'not a lack of funds',
    'derivation-failed': 'not a lack of funds',
  };

  it.each(Object.entries(codes))('%s: %s', (code, decision) => {
    const said = [
      humanizeCat21Error(code, 'any words'),
      humanizeCat21Error('intent-invariant-violated', `${code}: any words`),
    ];
    expect(said.map(sentence => sentence === ADD_FUNDS)).toEqual(
      said.map(() => decision === 'add funds')
    );
  });
});

describe('Cat21RpcService: an amount in a refusal, in the unit of its reader', () => {
  /** A mint that the SDK refuses with a sentence about `sats`, for the window and for the agent. */
  async function refusedOver(sats: number) {
    const refusal = new sdk.InscribeInputError('batch-empty', 'any words', [
      'This needs ',
      { sats },
      ' more.',
    ]);
    const service = new Cat21RpcService(
      makeDeps({ spendableUtxos: vi.fn(() => Promise.reject(refusal)) })
    );
    const result = await service.mint(makeIntent(), 'mcp-nmh');
    const send = vi.fn((_message: unknown) => Promise.resolve());
    await postCat21Result(send, 'request', result);
    return { window: result, agent: send.mock.calls[0][0] };
  }

  it.each([
    [999_999, '999\u00a0999\u00a0sats', '999 999 sats'],
    [1_000_000, '0.01000000\u00a0BTC', '1 000 000 sats'],
  ])(
    '%i sats: the size decides for a person, an agent reads sats',
    async (sats, shown, counted) => {
      const { window, agent } = await refusedOver(sats);
      expect(window).toMatchObject({
        ok: false,
        value: { detail: `batch-empty: This needs\u00a0${shown} more.` },
      });
      expect(agent).toEqual({
        source: 'cat21-result-bus',
        requestId: 'request',
        result: {
          ok: false,
          value: {
            reason: 'intent-invariant-violated',
            detail: `batch-empty: This needs ${counted} more.`,
          },
        },
      });
    }
  );
});
