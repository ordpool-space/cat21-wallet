/**
 * Wire format between the CAT-21 wallet NMH (this binary) and:
 *   - Chrome extension (over stdin/stdout, length-prefixed JSON)
 *   - MCP client (over stdin/stdout, MCP JSON-RPC framing)
 *
 * Per Phase 6, the NMH does two jobs at once:
 *   1. Speak NMH to Chrome: 4-byte little-endian length prefix + JSON body.
 *   2. Speak MCP JSON-RPC to clients: per the MCP spec.
 *
 * The MCP tool surface is split into read-only probes and mutating cat21_*
 * actions. The mutating actions translate into NMH messages that the
 * extension's background page dispatches to `Cat21RpcService`. The agent-
 * mode policy gate fires in the extension, not here — the host is just a
 * typed-tool front door.
 *
 *   - `wallet_status`    : connection, lock, network, agent mode, addresses, spendable sats, limits.
 *   - `list_cats`        : the active account's cats (id, number, outpoint, value).
 *   - `fee_rates`        : the wallet's fast, normal and slow fee rates.
 *   - `bazaar_listings`  : a page of the Bazaar's open listings.
 *   - `bazaar_bids`      : the open bids on the account's own cats, paged.
 *   - `cat21_ord_status` : forward the /status response from cat21-ord.
 *   - `cat21_mint`         : mint a new cat with `nLockTime=21`.
 *   - `cat21_transfer`     : transfer an owned cat to a recipient address.
 *   - `cat21_create_offer` : publish a structured sell-listing.
 *   - `cat21_accept_offer` : sign + broadcast an inbound buy-offer PSBT.
 *   - `cat21_accept_bid`   : accept an open Bazaar bid on an own cat.
 *   - `cat21_buy`          : bid on a listed cat (build + sign a buy-offer, post it).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

// HACK -- Cat21: removed `export` keyword (MCP protocol type pre-wired
// for iter 10 wire-up; used internally so no @ts-expect-error needed).
// HARD RULE #5 — restore on wire-up.
interface NmhMessage<T = unknown> {
  id: string;
  type: string;
  payload?: T;
}

/**
 * NMH framing: 4-byte little-endian length prefix, then UTF-8 JSON body.
 * Chrome enforces a 1 MB message ceiling host-side.
 */
export const NMH_MAX_MESSAGE_BYTES = 1_000_000;

/**
 * The MCP revision this host speaks: the `initialize` handshake of
 * 2025-11-25 `basic/lifecycle.md`, `ping` of `basic/utilities/ping.md`.
 */
export const MCP_PROTOCOL_VERSION = '2025-11-25';

/**
 * Version of our own wire contract between the extension and the host
 * (`hello`, probes, mutating envelopes). The extension sends it in `hello` as
 * `CAT21_NMH_PROTOCOL_VERSION`; a different value is refused, so a host and an
 * extension from different releases never talk past each other.
 */
export const NMH_PROTOCOL_VERSION = 1;

/** The Bitcoin networks a `hello` may name (`bitcoinNetworks` in `@leather.io/models`). */
export const HELLO_NETWORKS = ['mainnet', 'testnet3', 'testnet4', 'regtest', 'signet'] as const;
export type HelloNetwork = (typeof HELLO_NETWORKS)[number];

/** The probe tools the extension answers inline, without a popup. */
export const CAT21_PROBE_TOOLS = [
  'wallet_status',
  'list_cats',
  'fee_rates',
  'bazaar_listings',
  'bazaar_bids',
  'cat21_ord_status',
] as const;
export type Cat21ProbeTool = (typeof CAT21_PROBE_TOOLS)[number];

export function encodeNmhMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  if (body.byteLength > NMH_MAX_MESSAGE_BYTES) {
    throw new Error(
      `NMH message exceeds Chrome limit: ${body.byteLength} > ${NMH_MAX_MESSAGE_BYTES}`
    );
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.byteLength, 0);
  return Buffer.concat([header, body]);
}

/**
 * Streaming decoder. Call `feed(chunk)` repeatedly; it returns zero or more
 * complete messages. State carries between calls so partial frames don't
 * drop data.
 */
export class NmhMessageDecoder {
  private buffer = Buffer.alloc(0);
  /** Bytes of an oversized frame's body still to drop as they arrive. */
  private skip = 0;

  /**
   * Decodes every complete frame in what has arrived. A frame whose body is
   * not JSON, and an oversized frame (whose body is dropped as it arrives, so
   * the framing stays in step), go to `onError`, and the frames around them
   * still come back. Without `onError` the first such error is thrown, with
   * the broken frame already consumed; frames decoded before it in the same
   * feed are lost then, and later ones come out on the next feed.
   */
  public feed(chunk: Buffer, onError: (error: Error) => void = rethrow): unknown[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];
    for (;;) {
      if (this.skip > 0) {
        const dropped = Math.min(this.skip, this.buffer.byteLength);
        this.buffer = this.buffer.subarray(dropped);
        this.skip -= dropped;
        if (this.skip > 0) break;
      }
      if (this.buffer.byteLength < 4) break;
      const length = this.buffer.readUInt32LE(0);
      if (length > NMH_MAX_MESSAGE_BYTES) {
        this.buffer = this.buffer.subarray(4);
        this.skip = length;
        onError(new Error(`NMH frame size ${length} exceeds limit`));
        continue;
      }
      if (this.buffer.byteLength < 4 + length) break;
      const body = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      try {
        messages.push(JSON.parse(body.toString('utf8')));
      } catch (error) {
        onError(error instanceof Error ? error : new Error(String(error)));
      }
    }
    return messages;
  }
}

function rethrow(error: Error): never {
  throw error;
}

/**
 * MCP JSON-RPC subset we support. Full MCP transport spec is broader; this
 * is enough for `tools/list` and `tools/call`.
 */
export interface McpJsonRpcRequest {
  jsonrpc: '2.0';
  id: number | string;
  method: string;
  params?: any;
}

export interface McpJsonRpcResponse {
  jsonrpc: '2.0';
  id: number | string;
  result?: any;
  error?: { code: number; message: string };
}

/**
 * Said on every mutating tool: the text an agent receives is the wallet's
 * whole `Cat21RpcResult`, not only its `value`.
 */
const RESULT_SHAPE_NOTE =
  ' The answer text is the JSON of the whole result: { ok: true, value } on success, ' +
  'or { ok: false, value: { reason, detail?, ... } } on a denial.';

/**
 * Said on every mutating tool: when the host stops waiting the request is
 * still in the wallet, whose popup can sign and broadcast it later.
 */
const RESULT_UNKNOWN_NOTE =
  ' If the answer has reason result-unknown, the wallet may still carry the request out: ' +
  "check the wallet's transactions before calling again, or it may happen twice." +
  ' If a broadcast-failed answer has broadcastNotSent, nothing reached the node: calling again ' +
  'after its retryAfterSeconds is safe.';

/**
 * The names an offer tool takes, ord's repeatable `offer accept --inscription`:
 * the seller's coin goes to the buyer with everything on it, so every cat and
 * ord inscription on it is named, the tool's own cat included.
 */
const EXPECTED_INSCRIPTION_IDS_PROPERTY = {
  type: 'array',
  items: { type: 'string' },
  description:
    "Every cat and ord inscription on the cat's coin, <txid>i<index> each, the tool's own " +
    'cat included, each once. Your own cats on one coin share an outpoint in list_cats. A ' +
    'coin that carries more than you named, or less, is refused with reason ' +
    'cat-utxo-refused: its catUtxoRefused lists every asset on the coin (assets) and the ' +
    'ids the refusal is about (inscriptionIds).',
} as const;

export const CAT21_MCP_TOOLS = [
  {
    name: 'wallet_status',
    description:
      'Call this first. Answers connected, unlocked, network, agentMode (active or off), ' +
      'paymentAddress, ordinalsAddress, spendableSats, limits { perActionSats, ' +
      'remainingTodaySats } and next: one sentence saying what to do next.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_cats',
    description:
      "The wallet's cats: [{ catId, catNumber, outpoint { txid, vout }, valueSats }]. " +
      'Use a catId with cat21_transfer or cat21_create_offer; cats sharing an outpoint share ' +
      'a coin, and an offer names them all (expectedInscriptionIds). An answer { error } names ' +
      'the fix.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'fee_rates',
    description:
      "The wallet's fee rates in sat/vB: { fastSatPerVb, normalSatPerVb, slowSatPerVb }. " +
      'Pass one as feeRate to a cat21_* tool.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'bazaar_listings',
    description:
      'Cats for sale on the Bazaar: { items: [{ catId, catNumber, priceSats, ' +
      'sellerPaymentAddress }], nextPage }. To buy one, call cat21_buy with its catId, ' +
      'catNumber, sellerPaymentAddress, a bidSats and expectedInscriptionIds; a refusal ' +
      'naming more on the coin lists them. nextPage null means the last page.',
    inputSchema: {
      type: 'object',
      properties: { page: { type: 'number', description: 'Page from 1; 1 when omitted.' } },
    },
  },
  {
    name: 'bazaar_bids',
    description:
      "Open bids on the wallet's own cats, 10 cats per page: { items: [{ bidId, catId, " +
      'bidSats, buyerOrdinalsAddress }], nextPage }. nextPage null means the last page. ' +
      'The cat list is read again per page: after a transfer or an accept, start at page 1.',
    inputSchema: {
      type: 'object',
      properties: { page: { type: 'number', description: 'Page from 1; 1 when omitted.' } },
    },
  },
  {
    name: 'cat21_ord_status',
    description:
      'Forward the GET /status response from the configured cat21-ord instance ' +
      '(default https://ord.cat21.space).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'cat21_mint',
    description:
      'Mint a new cat. The wallet builds and signs a CAT-21 mint transaction ' +
      "(nLockTime=21). On success value is { kind: 'broadcast', txid, channel }." +
      RESULT_SHAPE_NOTE +
      RESULT_UNKNOWN_NOTE,
    inputSchema: {
      type: 'object',
      required: ['recipient', 'feeRate'],
      properties: {
        recipient: { type: 'string', description: 'Address where the cat lands.' },
        feeRate: { type: 'number', description: 'Sat/vB.' },
        tip: {
          type: 'object',
          properties: {
            address: { type: 'string' },
            value: { type: 'number' },
          },
        },
        mode: { type: 'string', enum: ['manual', 'autonomous'] },
      },
    },
  },
  {
    name: 'cat21_transfer',
    description:
      'Transfer an owned cat to a recipient. The wallet builds a transfer tx ' +
      'that preserves the cat on output 0. On success value is ' +
      "{ kind: 'broadcast', txid, channel, catUtxoAssets }." +
      RESULT_SHAPE_NOTE +
      RESULT_UNKNOWN_NOTE,
    inputSchema: {
      type: 'object',
      required: ['catId', 'recipient', 'feeRate'],
      properties: {
        catId: { type: 'string', description: 'Cat id in <txid>i<index> form.' },
        recipient: { type: 'string' },
        feeRate: { type: 'number' },
        mode: { type: 'string', enum: ['manual', 'autonomous'] },
      },
    },
  },
  {
    name: 'cat21_create_offer',
    description:
      'List an owned cat for sale on the CAT-21 Bazaar. The wallet publishes the ' +
      'listing itself; no tx is broadcast. On success value is { kind: ' +
      "'listing', listing: { catId, sellerUtxo, priceSats, paymentAddress } }, " +
      'already published.' +
      RESULT_SHAPE_NOTE +
      RESULT_UNKNOWN_NOTE,
    inputSchema: {
      type: 'object',
      required: ['catId', 'priceSats', 'paymentAddress', 'expectedInscriptionIds'],
      properties: {
        catId: { type: 'string' },
        expectedInscriptionIds: EXPECTED_INSCRIPTION_IDS_PROPERTY,
        priceSats: { type: 'number' },
        paymentAddress: {
          type: 'string',
          description:
            "The wallet's own payment address (wallet_status paymentAddress); any other is refused.",
        },
        mode: { type: 'string', enum: ['manual', 'autonomous'] },
      },
    },
  },
  {
    name: 'cat21_accept_offer',
    description:
      'Sign + broadcast an inbound buy-offer PSBT. The wallet validates the ' +
      'PSBT against expectedCatId / expectedPriceSats / expectedSellerUtxo, ' +
      'signs only input 0, and broadcasts. On success value is ' +
      "{ kind: 'broadcast', txid, channel, catUtxoAssets }." +
      RESULT_SHAPE_NOTE +
      RESULT_UNKNOWN_NOTE,
    inputSchema: {
      type: 'object',
      required: [
        'offerPsbt',
        'expectedCatId',
        'expectedPriceSats',
        'expectedSellerUtxo',
        'expectedInscriptionIds',
      ],
      properties: {
        offerPsbt: { type: 'string', description: 'Hex or base64 PSBT bytes.' },
        expectedCatId: { type: 'string' },
        expectedInscriptionIds: EXPECTED_INSCRIPTION_IDS_PROPERTY,
        expectedPriceSats: { type: 'number' },
        expectedSellerUtxo: {
          type: 'object',
          required: ['txid', 'vout'],
          properties: {
            txid: { type: 'string' },
            vout: { type: 'number' },
          },
        },
        mode: { type: 'string', enum: ['manual', 'autonomous'] },
      },
    },
  },
  {
    name: 'cat21_accept_bid',
    description:
      'Accept an open Bazaar bid on one of your cats (SELLER side). Name the cat and ' +
      'the amount from bazaar_bids; the wallet finds that bid itself (the earliest ' +
      'when several buyers bid the same), checks the buyer PSBT as cat21_accept_offer ' +
      "does, signs only your cat's input and broadcasts. The cat goes to the buyer, " +
      'the price to your own payment address, the buyer pays the fee. On success ' +
      "value is { kind: 'broadcast', txid, channel, catUtxoAssets }." +
      RESULT_SHAPE_NOTE +
      RESULT_UNKNOWN_NOTE,
    inputSchema: {
      type: 'object',
      required: ['catId', 'bidSats', 'expectedInscriptionIds'],
      properties: {
        catId: { type: 'string', description: 'Your cat, <txid>i<index>, from bazaar_bids.' },
        bidSats: { type: 'number', description: 'The bid amount in sats, from bazaar_bids.' },
        expectedInscriptionIds: EXPECTED_INSCRIPTION_IDS_PROPERTY,
        bidId: {
          type: 'string',
          description: 'The bid id from bazaar_bids; left out, the earliest bid of bidSats.',
        },
        mode: { type: 'string', enum: ['manual', 'autonomous'] },
      },
    },
  },
  {
    name: 'cat21_buy',
    description:
      'Bid on a listed cat (BUYER side of the Bazaar). The wallet builds a ' +
      'buy-offer PSBT, funds it from the buyer wallet, signs only the buyer ' +
      'inputs (1..N), and POSTs the half-signed PSBT to the Bazaar as a bid. ' +
      'Does NOT broadcast: the seller accepts + broadcasts. On success value is ' +
      "{ kind: 'bid', catNumber, bidSats, catTxid, catVout, psbtBase64, catUtxoAssets }." +
      RESULT_SHAPE_NOTE +
      RESULT_UNKNOWN_NOTE,
    inputSchema: {
      type: 'object',
      required: [
        'catId',
        'catNumber',
        'bidSats',
        'sellerPaymentAddress',
        'feeRate',
        'expectedInscriptionIds',
      ],
      properties: {
        catId: { type: 'string', description: 'Cat id in <txid>i<index> form.' },
        expectedInscriptionIds: EXPECTED_INSCRIPTION_IDS_PROPERTY,
        catNumber: { type: 'number', description: 'Headline cat number.' },
        bidSats: { type: 'number', description: 'Net sats offered to the seller.' },
        sellerPaymentAddress: {
          type: 'string',
          description: "Seller's payout address, from the listing / ask link.",
        },
        feeRate: { type: 'number', description: 'Sat/vB.' },
        mode: { type: 'string', enum: ['manual', 'autonomous'] },
      },
    },
  },
] as const;

/**
 * Tool names the host dispatches to the extension's Cat21RpcService.
 * Read-only probes (list_cats, wallet_status, cat21_ord_status) stay
 * out of this list — they have local responses or query simpler state.
 */
export const CAT21_MUTATING_TOOLS = [
  'cat21_mint',
  'cat21_transfer',
  'cat21_create_offer',
  'cat21_accept_offer',
  'cat21_accept_bid',
  'cat21_buy',
] as const;

export type Cat21MutatingTool = (typeof CAT21_MUTATING_TOOLS)[number];
