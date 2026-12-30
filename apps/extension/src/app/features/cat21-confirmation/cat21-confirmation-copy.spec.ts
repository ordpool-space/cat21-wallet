import { COST_LINE_LABELS } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import type { Cat21Intent } from '@background/cat21/types';

import { makeCat21ConfirmationCopy } from './cat21-confirmation-copy';

/** Cat ids are mint txids. */
const CAT_ID = '0a'.repeat(32);
const SOLD_CAT_ID = '5e11'.repeat(16);

describe('makeCat21ConfirmationCopy', () => {
  describe('mint', () => {
    it('produces the mint title + goes-to + fee-rate rows', () => {
      const copy = makeCat21ConfirmationCopy(
        {
          recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
          feeRate: 5,
          mode: 'manual',
        },
        null
      );
      expect(copy.title).toBe('Mint a cat');
      expect(copy.approveButtonLabel).toBe('Mint cat');
      expect(copy.rows).toEqual([
        {
          label: 'Goes to',
          value: 'bc1q w508 d6qe jxtd g4y5 r3za rvar y0c5 xw7k v8f3 t4',
          verify: true,
        },
        { label: 'Fee rate', value: '5\u00A0sat/vB' },
      ]);
    });

    it('gives a tip no paragraph of its own: it is a part of the cost line', () => {
      // The tip is named "Tip" in the cost line's details, with its address
      // (cat21-cost-line.model.spec.ts); the dialog's text stays about the cat.
      const copy = makeCat21ConfirmationCopy(
        {
          recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
          feeRate: 5,
          mode: 'manual',
          tip: { address: 'bc1qrecipientttippp', value: 21 },
        },
        null
      );
      expect(copy.paragraphs).toEqual([
        'You create a new cat that belongs to the address below once the transaction confirms.',
      ]);
    });

    it('has no tip paragraph for a zero tip either', () => {
      const copy = makeCat21ConfirmationCopy(
        {
          recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
          feeRate: 5,
          mode: 'manual',
          tip: { address: 'bc1qabc', value: 0 },
        },
        null
      );
      expect(copy.paragraphs.length).toBe(1);
      expect(copy.paragraphs[0]).not.toMatch(/tip/);
    });
  });

  describe('transfer', () => {
    it('emits the send-cat copy with cat id, goes-to, fee-rate', () => {
      const copy = makeCat21ConfirmationCopy(
        {
          catId: '98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892',
          recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
          feeRate: 5,
          mode: 'manual',
        },
        null
      );
      expect(copy.title).toBe('Send your cat');
      expect(copy.approveButtonLabel).toBe('Send cat');
      // Shortened on screen, the full id on hover.
      expect(copy.rows[0]).toEqual({
        label: 'Cat',
        value: '98316dcb…4ac03892',
        title: '98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892',
        identifier: true,
      });
      expect(copy.rows[1]).toEqual({
        label: 'Goes to',
        value: 'bc1q w508 d6qe jxtd g4y5 r3za rvar y0c5 xw7k v8f3 t4',
        verify: true,
      });
      expect(copy.rows[2]).toEqual({ label: 'Fee rate', value: '5\u00A0sat/vB' });
    });
  });

  describe('fee rate row', () => {
    it.each([
      [0.30000000000000004, '0.3\u00A0sat/vB'],
      [2.5, '2.5\u00A0sat/vB'],
      [0.1, '0.1\u00A0sat/vB'],
      [5, '5\u00A0sat/vB'],
      // At most two decimals, rounded half up (SDK `roundFeeRate`).
      [0.373, '0.37\u00A0sat/vB'],
      [2.795, '2.8\u00A0sat/vB'],
      [1.005, '1.01\u00A0sat/vB'],
    ])('shows %s as %s', (feeRate, text) => {
      const copy = makeCat21ConfirmationCopy(
        {
          catId: '98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892',
          recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
          feeRate,
          mode: 'manual',
        },
        null
      );
      expect(copy.rows.find(r => r.label === 'Fee rate')?.value).toBe(text);
    });
  });

  describe('create-ask', () => {
    it('emits the list-cat copy with cat id, price, paid-to', () => {
      const copy = makeCat21ConfirmationCopy(
        {
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          priceSats: 21_000,
          paymentAddress: 'bc1qpaymenttoseller',
          mode: 'manual',
        },
        null
      );
      expect(copy.title).toBe('List your cat for sale');
      expect(copy.approveButtonLabel).toBe('List cat');
      expect(copy.rows[0]).toEqual({
        label: 'Cat',
        value: '0a0a0a0a…0a0a0a0a',
        title: CAT_ID,
        identifier: true,
      });
      expect(copy.rows[1]).toEqual({ label: 'Price', value: '21\u00A0000\u00A0sats' });
      expect(copy.rows[2]).toEqual({
        label: 'Paid to',
        value: 'bc1q paym entt osel ler',
        verify: true,
      });
    });

    it('emphasises that nothing moves on-chain yet', () => {
      const copy = makeCat21ConfirmationCopy(
        {
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          priceSats: 21_000,
          paymentAddress: 'bc1qpayment',
          mode: 'manual',
        },
        null
      );
      expect(copy.paragraphs[0]).toMatch(/[Nn]othing moves on-chain yet/);
    });
  });

  describe('accept-bid', () => {
    it('emits the sell-cat copy with cat id + the amount the seller gets', () => {
      const copy = makeCat21ConfirmationCopy(
        {
          bidPsbt: 'abcdef'.repeat(50),
          expectedCatId: SOLD_CAT_ID,
          expectedCatIds: [SOLD_CAT_ID],
          expectedInscriptionIds: [],
          expectedPriceSats: 21_000,
          expectedSellerUtxo: { txid: 'a'.repeat(64), vout: 0 },
          mode: 'manual',
        },
        null
      );
      expect(copy.title).toBe('Accept a bid');
      expect(copy.approveButtonLabel).toBe('Accept bid');
      expect(copy.rejectButtonLabel).toBe('Reject bid');
      // The user's decision input is the money they receive, not a byte count.
      expect(copy.rows).toEqual([
        { label: 'Cat', value: '5e115e11…5e115e11', title: SOLD_CAT_ID, identifier: true },
        { label: 'Price', value: '21\u00A0000\u00A0sats' },
      ]);
    });
  });

  describe('buy', () => {
    it('emits the bid copy with cat number, amount paid, seller address, fee-rate', () => {
      const copy = makeCat21ConfirmationCopy(
        {
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          catNumber: 42,
          bidSats: 50_000,
          sellerPaymentAddress: 'bc1qsellerpaymentaddr',
          feeRate: 5,
          mode: 'manual',
        },
        null
      );
      expect(copy.title).toBe('Bid on Cat\u00A0#42');
      expect(copy.approveButtonLabel).toBe('Place bid');
      expect(copy.rows).toEqual([
        { label: 'Cat', value: '#42' },
        { label: 'Price', value: '50\u00A0000\u00A0sats' },
        // Seller payout arrived from the bid: truncated by default, full
        // grouped form on demand (the person has nothing to compare it to).
        {
          label: "Seller's address",
          value: 'bc1qsell…mentaddr',
          reveal: 'bc1q sell erpa ymen tadd r',
        },
        { label: 'Fee rate', value: '5\u00A0sat/vB' },
      ]);
    });
  });

  it('puts one sentence under every title (the rest sits behind "Why?")', () => {
    const ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
    const CAT = CAT_ID;
    const all = [
      makeCat21ConfirmationCopy({ recipient: ADDR, feeRate: 5, mode: 'manual' }, null),
      makeCat21ConfirmationCopy({ catId: CAT, recipient: ADDR, feeRate: 5, mode: 'manual' }, null),
      makeCat21ConfirmationCopy(
        {
          catId: CAT,
          expectedCatIds: [CAT],
          expectedInscriptionIds: [],
          priceSats: 21_000,
          paymentAddress: ADDR,
          mode: 'manual',
        },
        null
      ),
      makeCat21ConfirmationCopy(
        {
          bidPsbt: 'aabbcc',
          expectedCatId: CAT,
          expectedCatIds: [CAT],
          expectedInscriptionIds: [],
          expectedPriceSats: 21_000,
          expectedSellerUtxo: { txid: 'a'.repeat(64), vout: 0 },
          mode: 'manual',
        },
        null
      ),
      makeCat21ConfirmationCopy(
        {
          catId: CAT,
          expectedCatIds: [CAT],
          expectedInscriptionIds: [],
          catNumber: 7,
          bidSats: 50_000,
          sellerPaymentAddress: ADDR,
          feeRate: 5,
          mode: 'manual',
        },
        null
      ),
    ];
    for (const copy of all) {
      const first = copy.paragraphs[0] ?? '';
      // One sentence: it ends with its only full stop.
      expect(first.endsWith('.')).toBe(true);
      expect(first.slice(0, -1)).not.toMatch(/[.!?] /u);
    }
  });

  it('marks a cat id as an identifier, a cat number and amounts not', () => {
    // The dialog sets an identifier (inscription id, address) in the code
    // face and an amount in the body face with tabular figures, so which row
    // is which is part of the copy (FORM-CONCEPT "Identifiers").
    const ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
    const CAT = CAT_ID;
    const all = {
      transfer: makeCat21ConfirmationCopy(
        {
          catId: CAT,
          recipient: ADDR,
          feeRate: 5,
          mode: 'manual',
        },
        null
      ),
      list: makeCat21ConfirmationCopy(
        {
          catId: CAT,
          expectedCatIds: [CAT],
          expectedInscriptionIds: [],
          priceSats: 21_000,
          paymentAddress: ADDR,
          mode: 'manual',
        },
        null
      ),
      accept: makeCat21ConfirmationCopy(
        {
          bidPsbt: 'aabbcc',
          expectedCatId: CAT,
          expectedCatIds: [CAT],
          expectedInscriptionIds: [],
          expectedPriceSats: 21_000,
          expectedSellerUtxo: { txid: 'a'.repeat(64), vout: 0 },
          mode: 'manual',
        },
        null
      ),
      bid: makeCat21ConfirmationCopy(
        {
          catId: CAT,
          expectedCatIds: [CAT],
          expectedInscriptionIds: [],
          catNumber: 7,
          bidSats: 50_000,
          sellerPaymentAddress: ADDR,
          feeRate: 5,
          mode: 'manual',
        },
        null
      ),
    };
    const kinds = Object.fromEntries(
      Object.entries(all).map(([action, copy]) => [
        action,
        copy.rows.map(r => `${r.label}:${r.identifier === true ? 'identifier' : 'other'}`),
      ])
    );
    expect(kinds).toEqual({
      transfer: ['Cat:identifier', 'Goes to:other', 'Fee rate:other'],
      list: ['Cat:identifier', 'Price:other', 'Paid to:other'],
      accept: ['Cat:identifier', 'Price:other'],
      // A cat number is a name, not compared character by character.
      bid: ['Cat:other', 'Price:other', "Seller's address:other", 'Fee rate:other'],
    });
  });

  describe('money direction is correct where money moves', () => {
    // The one class of copy bug that costs a user money rather than merely
    // confusing them: telling a buyer "You receive: 50,000" (income) when they are
    // in fact paying, or a seller "You pay" when they are being paid. Pin the
    // direction on both money-moving dialogs.
    const buy = makeCat21ConfirmationCopy(
      {
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        catNumber: 7,
        bidSats: 50_000,
        sellerPaymentAddress: 'bc1qsellerpaymentaddr',
        feeRate: 5,
        mode: 'manual',
      },
      null
    );
    const sell = makeCat21ConfirmationCopy(
      {
        bidPsbt: 'aabbcc',
        expectedCatId: SOLD_CAT_ID,
        expectedCatIds: [SOLD_CAT_ID],
        expectedInscriptionIds: [],
        expectedPriceSats: 21_000,
        expectedSellerUtxo: { txid: 'a'.repeat(64), vout: 0 },
        mode: 'manual',
      },
      null
    );

    it('buy: the bid is the "Price" the buyer pays (money leaves), never "You receive"', () => {
      // The total the buyer pays is the cost line's "You pay"; the row names the bid.
      expect(buy.rows.find(r => r.label === 'Price')?.value).toBe('50\u00A0000\u00A0sats');
      expect(buy.rows.some(r => r.label === COST_LINE_LABELS.receive)).toBe(false);
      expect(buy.paragraphs.join(' ')).toMatch(/you pay/i);
      // The bid's commitment is read before the click, not behind "Why?".
      expect(buy.paragraphs[0]).toMatch(/without being asked again/);
    });

    it('sell/accept: the price the seller is paid, never "You pay"', () => {
      // What the bid pays is the line's "You receive"; the row names the price asked.
      expect(sell.rows.find(r => r.label === 'Price')?.value).toBe('21\u00A0000\u00A0sats');
      expect(sell.rows.some(r => r.label === COST_LINE_LABELS.pay)).toBe(false);
      // One "You receive" only, the line's: a row saying it too would contradict
      // it whenever the bid pays more than the price asked.
      expect(sell.rows.some(r => r.label === COST_LINE_LABELS.receive)).toBe(false);
      expect(sell.paragraphs.join(' ')).toMatch(/you are paid|you get/i);
    });
  });

  describe('sats amounts are locale-independent', () => {
    // A bare `.toLocaleString()` groups by the browser locale: "1,234,567"
    // in en-US, "1.234.567" in de-DE. On a spending prompt "21.000" reads as
    // twenty-one. Amounts group with a space regardless of locale, through the
    // SDK's `formatSatAmount`; a row formatted with `n.toLocaleString()` makes
    // this red on any runner: en-US emits commas, de-DE emits dots.
    it('groups thousands with a space, never a locale comma or dot', () => {
      const copy = makeCat21ConfirmationCopy(
        {
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          catNumber: 7,
          bidSats: 234_567,
          sellerPaymentAddress: 'bc1qseller',
          feeRate: 5,
          mode: 'manual',
        },
        null
      );
      const amount = copy.rows.find(r => r.label === 'Price')?.value;
      expect(amount).toBe('234\u00A0567\u00A0sats');
      expect(amount).not.toContain(',');
      expect(amount).not.toContain('.');
    });

    it.each([
      [999_999, '999\u00A0999\u00A0sats'],
      [1_000_000, '0.01000000\u00A0BTC'],
      [1_234_567, '0.01234567\u00A0BTC'],
    ])('shows a price of %i sats in the unit of its size', (bidSats, price) => {
      const copy = makeCat21ConfirmationCopy(
        {
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          catNumber: 7,
          bidSats,
          sellerPaymentAddress: 'bc1qseller',
          feeRate: 5,
          mode: 'manual',
        },
        null
      );
      expect(copy.rows.find(r => r.label === 'Price')?.value).toBe(price);
    });
  });

  describe('no protocol or engineering vocabulary reaches the user (§7.6)', () => {
    // Every string a user reads on an approval dialog. A banned word here
    // is a real regression: mutating any copy string back to the old
    // jargon ("nLockTime=21", "PSBT bytes", "first sat of the first
    // output") turns exactly this test red.
    const banned = [
      'nlocktime',
      'psbt',
      'first sat of the first output',
      'regtest',
      'verified',
      'coverage',
      'e2e',
      'leather fork',
      'sighash',
    ];
    const samples: Cat21Intent[] = [
      { recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', feeRate: 5, mode: 'manual' },
      {
        recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
        feeRate: 5,
        mode: 'manual',
        tip: { address: 'bc1qtipaddress', value: 21 },
      },
      { catId: CAT_ID, recipient: 'bc1qrcp', feeRate: 5, mode: 'manual' },
      {
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        priceSats: 21_000,
        paymentAddress: 'bc1qpay',
        mode: 'manual',
      },
      {
        bidPsbt: 'aabbcc',
        expectedCatId: SOLD_CAT_ID,
        expectedCatIds: [SOLD_CAT_ID],
        expectedInscriptionIds: [],
        expectedPriceSats: 21_000,
        expectedSellerUtxo: { txid: 'a'.repeat(64), vout: 0 },
        mode: 'manual',
      },
      {
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        catNumber: 42,
        bidSats: 50_000,
        sellerPaymentAddress: 'bc1qseller',
        feeRate: 5,
        mode: 'manual',
      },
    ];

    it('no banned word appears in any title, paragraph, row, or button', () => {
      for (const intent of samples) {
        const copy = makeCat21ConfirmationCopy(intent, null);
        const surface = [
          copy.title,
          ...copy.paragraphs,
          ...copy.rows.flatMap(r => [r.label, r.value, r.reveal ?? '']),
          copy.approveButtonLabel,
          copy.rejectButtonLabel,
        ]
          .join(' ')
          .toLowerCase();
        for (const word of banned) {
          expect(surface).not.toContain(word);
        }
      }
    });
  });

  describe('destination-address verification (§7.14)', () => {
    // The security property: a destination address the person commits value
    // to is rendered in FULL, never head…tail-truncated. Address poisoning
    // forges a lookalike that matches only the head and tail, so truncation
    // hides the swapped middle. Reverting `verifyAddressRow` to truncate
    // (the pre-§7.14 behaviour) makes the "no character is lost" assertions
    // below red on every verify row.
    const FULL = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

    it('marks the destination row as a verify row', () => {
      const copy = makeCat21ConfirmationCopy(
        {
          recipient: FULL,
          feeRate: 5,
          mode: 'manual',
        },
        null
      );
      const dest = copy.rows.find(r => r.label === 'Goes to');
      expect(dest?.verify).toBe(true);
    });

    it('comparable destinations (mint / transfer / create-ask) render the FULL address as a verify row', () => {
      // These are addresses the person chose or that are their own, so the
      // full grouped form is on screen with no action needed. Reverting
      // `verifyAddressRow` to truncate makes the strip-restores assertion red.
      const intents: Cat21Intent[] = [
        { recipient: FULL, feeRate: 5, mode: 'manual' },
        { catId: CAT_ID, recipient: FULL, feeRate: 5, mode: 'manual' },
        {
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          priceSats: 21_000,
          paymentAddress: FULL,
          mode: 'manual',
        },
      ];
      for (const intent of intents) {
        const copy = makeCat21ConfirmationCopy(intent, null);
        const verifyRows = copy.rows.filter(r => r.verify);
        expect(verifyRows.length).toBe(1);
        expect(verifyRows[0].reveal).toBeUndefined();
        // Full address present, byte-for-byte, once the display grouping is removed.
        expect(verifyRows[0].value.replace(/ /gu, '')).toBe(FULL);
      }
    });

    it("buy's seller address is a reveal row: truncated by default, FULL grouped form still byte-complete", () => {
      // The seller payout arrived from the bid; the person has nothing to
      // compare it against, so it is truncated by default. The full grouped
      // form must still be present and byte-complete in `reveal`, never a
      // second truncation. Dropping the full form (e.g. reveal === value)
      // makes the strip-restores assertion red.
      const copy = makeCat21ConfirmationCopy(
        {
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          catNumber: 42,
          bidSats: 50_000,
          sellerPaymentAddress: FULL,
          feeRate: 5,
          mode: 'manual',
        },
        null
      );
      const seller = copy.rows.find(r => r.label === "Seller's address");
      expect(seller?.verify).toBeUndefined();
      // Default display is truncated head…tail (that's the whole point of reveal).
      expect(seller?.value).toBe('bc1qw508…7kv8f3t4');
      // The revealed form is the full address, byte-for-byte, once grouping is stripped.
      expect(seller?.reveal?.replace(/ /gu, '')).toBe(FULL);
    });

    it('groups the address in four-character chunks so a mid-string swap is visible', () => {
      const copy = makeCat21ConfirmationCopy(
        {
          recipient: FULL,
          feeRate: 5,
          mode: 'manual',
        },
        null
      );
      const dest = copy.rows.find(r => r.label === 'Goes to');
      const value = dest?.value ?? '';
      expect(value).toBe('bc1q w508 d6qe jxtd g4y5 r3za rvar y0c5 xw7k v8f3 t4');
      // No chunk longer than four characters.
      for (const chunk of value.split(' ')) {
        expect(chunk.length).toBeLessThanOrEqual(4);
      }
    });

    it('does not turn the optional tip address into a destination row', () => {
      // The tip is a part of the cost line (its address on hover there), not a
      // destination the person verifies like the recipient.
      const copy = makeCat21ConfirmationCopy(
        {
          recipient: FULL,
          feeRate: 5,
          mode: 'manual',
          tip: { address: 'bc1qrecipientttippp', value: 21 },
        },
        null
      );
      expect(copy.rows.filter(r => r.verify).map(r => r.value)).toEqual([
        copy.rows.find(r => r.label === 'Goes to')?.value,
      ]);
      expect(copy.rows.some(r => r.value.includes('bc1qrecipientttippp'))).toBe(false);
    });

    it('formats a cat id (its mint txid) as `<8 chars>…<8 chars>` (compact, not a verify row)', () => {
      const copy = makeCat21ConfirmationCopy(
        {
          catId: `abcdef01${'0'.repeat(48)}89abcdef`,
          recipient: 'bc1qrcp',
          feeRate: 5,
          mode: 'manual',
        },
        null
      );
      expect(copy.rows[0].value).toBe('abcdef01…89abcdef');
      expect(copy.rows[0].verify).toBeUndefined();
    });
  });
});

describe('the Cat row names the cat by its number, as everywhere in the family', () => {
  const CAT = 'ab'.repeat(32);
  const ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  const intents: Cat21Intent[] = [
    { catId: CAT, recipient: ADDR, feeRate: 5, mode: 'manual' },
    {
      catId: CAT,
      expectedCatIds: [CAT],
      expectedInscriptionIds: [],
      priceSats: 21_000,
      paymentAddress: ADDR,
      mode: 'manual',
    },
    {
      bidPsbt: 'aabbcc',
      expectedCatId: CAT,
      expectedCatIds: [CAT],
      expectedInscriptionIds: [],
      expectedPriceSats: 21_000,
      expectedSellerUtxo: { txid: 'a'.repeat(64), vout: 0 },
      mode: 'manual',
    },
  ];

  it('shows "#N" with the cat id in the title once cat21-ord gave the number', () => {
    for (const intent of intents) {
      expect(makeCat21ConfirmationCopy(intent, 0).rows.find(r => r.label === 'Cat')).toEqual({
        label: 'Cat',
        value: '#0',
        title: CAT,
      });
    }
  });

  it('shows the shortened id while the number is not known', () => {
    for (const intent of intents) {
      expect(
        makeCat21ConfirmationCopy(intent, null).rows.find(r => r.label === 'Cat')
      ).toMatchObject({
        title: CAT,
        identifier: true,
      });
    }
  });
});
