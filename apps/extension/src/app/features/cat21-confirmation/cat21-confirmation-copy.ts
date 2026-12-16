import { NBSP, formatSatAmount, roundFeeRate } from 'ordpool-sdk/core';

import type {
  Cat21AcceptOfferIntent,
  Cat21BuyIntent,
  Cat21CreateOfferIntent,
  Cat21Intent,
  Cat21MintIntent,
  Cat21TransferIntent,
} from '@background/cat21/types';

/**
 * The human-readable copy a Cat21 confirmation dialog shows the user.
 *
 * Every approval answers three things and nothing else: what happens,
 * what it costs, and who gets what. No protocol vocabulary (no
 * "nLockTime", no "PSBT", no "first sat of the first output") and no
 * engineering-confidence claims reach the user. Binding rule: §7.6 of
 * `ordpool-sdk/docs/wallet-ux-round2.md`.
 *
 * Why split this out from the React component:
 *   - the logic is the testable risk surface (wrong title, wrong cap
 *     number, wrong recipient address), easy to unit-test without
 *     mounting a tree
 *   - the five dialog variants (mint / transfer / create-offer /
 *     accept-offer / buy) collapse to a single switch over the intent's
 *     shape (the union has no discriminator field; structural detection
 *     mirrors `cat21IntentToAgentContext`)
 *   - the React layer becomes a thin presentational shell that just
 *     renders the title / paragraphs / rows / buttons from this struct
 */
export interface Cat21ConfirmationCopy {
  /** Dialog title shown at the top, e.g. "Mint a cat". */
  title: string;
  /**
   * The first is the one sentence under the title (FORM-CONCEPT), and it
   * carries every fact a person needs before the click; any others sit
   * behind the dialog's "Why?". Each is short so the dialog stays one
   * screen.
   */
  paragraphs: string[];
  /**
   * Up to four summary rows ("Goes to: bc1q…", "Fee rate: 5 sat/vB").
   * Renders as a definition list at body size (`cat21ConfirmationRows`): an
   * `identifier` (a cat's inscription id, and every address) in the code
   * face, an amount with its unit or a cat number in the body face with
   * tabular figures. Compact rows (amounts, fee, cat id) stay on one line.
   *
   * Addresses split by COMPARABILITY, which is what actually defends against
   * poisoning (§7.14 / §7.19):
   *   - `verify`: a destination the person CHOSE or that is their OWN
   *     (mint / transfer recipient, offer payout). They can compare it to
   *     what they intended, so it renders in FULL, space-grouped, never
   *     truncated, so a forgery that matches only the head and tail is then
   *     visible. `value` is the full grouped address.
   *   - `reveal`: a counterparty address that arrived from an offer
   *     (buy's seller payout). The person has nothing to compare it
   *     against, and the bytes are sighash-committed, so full display buys
   *     little; it renders truncated with `value`, and `reveal` holds the
   *     full grouped form shown on demand.
   */
  rows: {
    label: string;
    value: string;
    /**
     * A cat's inscription id, compared character by character: set in the
     * identifier face like an address. A cat number ("#42") is a name and
     * keeps the body face, as in the title and the intro sentence.
     */
    identifier?: boolean;
    verify?: boolean;
    reveal?: string;
    title?: string;
  }[];
  /** Label on the "yes, do it" button. */
  approveButtonLabel: string;
  /** Label on the "no, cancel" button. */
  rejectButtonLabel: string;
}

/**
 * Produce the confirmation copy for a Cat21 intent. The intent's
 * variant is detected structurally (same pattern as
 * `cat21IntentToAgentContext`): `bidSats` → buy, `priceSats` →
 * create-offer, `offerPsbt` → accept-offer, `catId` → transfer,
 * else mint. `bidSats` is checked first because the buy intent also
 * carries `catId`.
 *
 * The five variants say, in the user's words:
 *   - mint: you get a brand-new cat
 *   - transfer: you send a cat to an address
 *   - create-offer: you list a cat for sale; nothing moves yet
 *   - accept-offer: a buyer offered; you sell and get paid
 *   - buy: you bid on a cat; the seller must accept
 */
export function makeCat21ConfirmationCopy(
  intent: Cat21Intent,
  /**
   * The cat's number from cat21-ord for a transfer, listing or accept, or null
   * while it is not known; a buy carries its own (`catNumber`), a mint none.
   */
  catNumber: number | null
): Cat21ConfirmationCopy {
  if ('bidSats' in intent) return buyCopy(intent);
  if ('priceSats' in intent) return createOfferCopy(intent, catNumber);
  if ('offerPsbt' in intent) return acceptOfferCopy(intent, catNumber);
  if ('catId' in intent) return transferCopy(intent, catNumber);
  return mintCopy(intent);
}

/**
 * The Cat row: the cat by its number ("#N"), as the family names cats, with
 * its inscription id in the title. While cat21-ord has not given the number,
 * the shortened id stands in.
 */
function catRow(catId: string, catNumber: number | null): Cat21ConfirmationCopy['rows'][number] {
  if (catNumber === null) {
    return { label: 'Cat', value: formatCatId(catId), title: catId, identifier: true };
  }
  return { label: 'Cat', value: `#${catNumber}`, title: catId };
}

function mintCopy(intent: Cat21MintIntent): Cat21ConfirmationCopy {
  // A tip has no paragraph of its own: it is one part of what the person
  // pays, named in the cost line's details with where it goes.
  const paragraphs = [
    'You create a new cat that belongs to the address below once the transaction confirms.',
  ];
  return {
    title: 'Mint a cat',
    paragraphs,
    rows: [
      verifyAddressRow('Goes to', intent.recipient),
      { label: 'Fee rate', value: `${formatFeeRate(intent.feeRate)}${NBSP}sat/vB` },
    ],
    approveButtonLabel: 'Mint cat',
    rejectButtonLabel: 'Cancel',
  };
}

function transferCopy(
  intent: Cat21TransferIntent,
  catNumber: number | null
): Cat21ConfirmationCopy {
  return {
    title: 'Send your cat',
    paragraphs: [
      'You send this cat to the address below and pay only the network fee.',
      'The cat travels intact, on the same sats.',
    ],
    rows: [
      catRow(intent.catId, catNumber),
      verifyAddressRow('Goes to', intent.recipient),
      { label: 'Fee rate', value: `${formatFeeRate(intent.feeRate)}${NBSP}sat/vB` },
    ],
    approveButtonLabel: 'Send cat',
    rejectButtonLabel: 'Cancel',
  };
}

function createOfferCopy(
  intent: Cat21CreateOfferIntent,
  catNumber: number | null
): Cat21ConfirmationCopy {
  return {
    title: 'List your cat for sale',
    paragraphs: [
      'You list this cat for sale at the price below; nothing moves on-chain yet.',
      'A buyer has to accept your price before the cat changes hands. You sign once to prove the cat is yours, then it appears on the marketplace; you can re-list at a new price or take it down any time.',
    ],
    rows: [
      catRow(intent.catId, catNumber),
      { label: 'Price', value: formatSatAmount(intent.priceSats) },
      verifyAddressRow('Paid to', intent.paymentAddress),
    ],
    approveButtonLabel: 'List cat',
    rejectButtonLabel: 'Cancel',
  };
}

function acceptOfferCopy(
  intent: Cat21AcceptOfferIntent,
  catNumber: number | null
): Cat21ConfirmationCopy {
  return {
    title: 'Sell your cat',
    paragraphs: [
      'A buyer offers the amount below for this cat; when you approve, the cat goes to them and you are paid.',
      'It goes through right away, in one transaction.',
    ],
    rows: [
      catRow(intent.expectedCatId, catNumber),
      // The price the listing asked. What the offer pays (it may pay more) is
      // the line's "You receive" under these rows.
      { label: 'Price', value: formatSatAmount(intent.expectedPriceSats) },
    ],
    approveButtonLabel: 'Sell cat',
    rejectButtonLabel: 'Reject offer',
  };
}

function buyCopy(intent: Cat21BuyIntent): Cat21ConfirmationCopy {
  return {
    title: `Bid on Cat${NBSP}#${intent.catNumber}`,
    paragraphs: [
      `You bid the amount below for Cat${NBSP}#${intent.catNumber}; if the seller accepts, you pay them without being asked again and the cat lands in your wallet.`,
      'Your funds are committed to this bid now. Nothing moves until the seller accepts, and another buyer could outbid you first.',
    ],
    rows: [
      { label: 'Cat', value: `#${intent.catNumber}` },
      // The bid. What the buyer pays in all (bid, the cat's sats, the fee) is
      // the cost line's "You pay" under these rows.
      { label: 'Price', value: formatSatAmount(intent.bidSats) },
      revealAddressRow("Seller's address", intent.sellerPaymentAddress),
      { label: 'Fee rate', value: `${formatFeeRate(intent.feeRate)}${NBSP}sat/vB` },
    ],
    approveButtonLabel: 'Place bid',
    rejectButtonLabel: 'Cancel',
  };
}

/**
 * A destination-address row the person must be able to VERIFY: the full
 * address (never truncated), space-grouped in fours. Address poisoning
 * forges a lookalike whose head and tail match the real one, so a
 * head…tail rendering hides the attack; the full grouped string is what
 * makes a middle mismatch visible. §7.14.
 */
function verifyAddressRow(
  label: string,
  address: string
): {
  label: string;
  value: string;
  verify: true;
} {
  return { label, value: groupAddress(address), verify: true };
}

/**
 * A counterparty address that arrived from an offer (buy's seller payout).
 * The person never chose it and has nothing to compare it against, so it
 * shows truncated by default with the full grouped form (`reveal`) available
 * on demand. `reveal` still carries the full, byte-complete address so the
 * revealed form remains verifiable, never a second truncation.
 */
function revealAddressRow(
  label: string,
  address: string
): {
  label: string;
  value: string;
  reveal: string;
} {
  return { label, value: formatAddress(address), reveal: groupAddress(address) };
}

/** Space-group a string in fours: "bc1qw508…" -> "bc1q w508 …". */
function groupAddress(addr: string): string {
  return addr.replace(/(.{4})/gu, '$1 ').trim();
}

/**
 * A fee rate as the person reads it: at most two decimals, rounded half up
 * (SDK `roundFeeRate`, the rule every ordpool-family page shows fee rates by),
 * so a computed rate such as 0.30000000000000004 reads 0.3.
 */
function formatFeeRate(rate: number): string {
  return String(roundFeeRate(rate));
}

function formatAddress(addr: string): string {
  if (addr.length <= 16) return addr;
  return `${addr.slice(0, 8)}…${addr.slice(-8)}`;
}

function formatCatId(catId: string): string {
  // `{txid}i{index}`: show first 8 chars of txid + index suffix.
  const iIdx = catId.lastIndexOf('i');
  if (iIdx <= 0 || iIdx === catId.length - 1) return formatAddress(catId);
  const txid = catId.slice(0, iIdx);
  const suffix = catId.slice(iIdx);
  return `${txid.slice(0, 8)}…${suffix}`;
}
