import { describe, expect, it, vi } from 'vitest';

import type { Cat21AcceptBidIntent } from '../types';
import { Cat21BidValidation, validateAcceptBid } from './accept-bid-validator';

interface SdkArgs {
  psbt: Uint8Array;
  expectedSellerUtxo: { txid: string; vout: number };
  floorPriceSats: number;
  expectedSellerPaymentAddress: string;
  network: 'mainnet' | 'testnet' | 'regtest';
}
type SdkDelegate = (sdkArgs: SdkArgs) => Cat21BidValidation;

const VALID_TXID = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const VALID_CAT_ID = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
// The buyer the SDK validator names on a valid bid (`buyerAddresses`).
const BID_BUYER = 'bid-buyer-address';

function brandIntent(overrides: Partial<Cat21AcceptBidIntent> = {}): Cat21AcceptBidIntent {
  return {
    bidPsbt: 'dummy-not-decoded-here',
    expectedCatId: VALID_CAT_ID,
    expectedCatIds: [VALID_CAT_ID],
    expectedInscriptionIds: [],
    expectedPriceSats: 100_000,
    expectedSellerUtxo: { txid: VALID_TXID, vout: 0 },
    ...overrides,
  };
}

describe('validateAcceptBid', () => {
  it('delegates to the SDK callback with the correct ValidateCat21BidArgs shape', () => {
    const delegate = vi.fn<SdkDelegate>(() => ({
      ok: true,
      pricePaidSats: 100_000,
      postageSats: 546,
      sellerInputValueSats: 546,
      buyerAddresses: [BID_BUYER],
    }));
    const psbt = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff]);
    validateAcceptBid(
      {
        intent: brandIntent(),
        psbtBytes: psbt,
        expectedSellerPaymentAddress: 'bc1qfoo',
        network: 'mainnet',
      },
      delegate
    );
    expect(delegate).toHaveBeenCalledWith({
      psbt,
      expectedSellerUtxo: { txid: VALID_TXID, vout: 0 },
      floorPriceSats: 100_000,
      expectedSellerPaymentAddress: 'bc1qfoo',
      network: 'mainnet',
    });
  });

  it('passes intent.expectedPriceSats as floorPriceSats (intent pins floor)', () => {
    const delegate = vi.fn<SdkDelegate>(() => ({
      ok: true,
      pricePaidSats: 75_000,
      postageSats: 546,
      sellerInputValueSats: 546,
      buyerAddresses: [BID_BUYER],
    }));
    validateAcceptBid(
      {
        intent: brandIntent({ expectedPriceSats: 75_000 }),
        psbtBytes: new Uint8Array(),
        expectedSellerPaymentAddress: 'bc1qfoo',
        network: 'mainnet',
      },
      delegate
    );
    expect(delegate.mock.calls[0][0].floorPriceSats).toBe(75_000);
  });

  it('returns the SDK ok-success verbatim when SDK accepts AND pricePaidSats equals expected', () => {
    function delegate(): Cat21BidValidation {
      return {
        ok: true,
        pricePaidSats: 100_000,
        postageSats: 546,
        sellerInputValueSats: 546,
        buyerAddresses: [BID_BUYER],
      };
    }
    const result = validateAcceptBid(
      {
        intent: brandIntent(),
        psbtBytes: new Uint8Array(),
        expectedSellerPaymentAddress: 'bc1qfoo',
        network: 'mainnet',
      },
      delegate
    );
    expect(result).toEqual({
      ok: true,
      pricePaidSats: 100_000,
      postageSats: 546,
      sellerInputValueSats: 546,
      buyerAddresses: [BID_BUYER],
    });
  });

  it('accepts overpay: SDK ok with pricePaidSats > expectedPriceSats is a tip, not a mismatch', () => {
    // Overpay is benign: the buyer's SIGHASH_ALL signature commits to
    // every byte, so the seller's signature can't be diverted; a higher
    // priceSats output just sends the seller more BTC.
    function delegate(): Cat21BidValidation {
      return {
        ok: true,
        pricePaidSats: 110_000,
        postageSats: 546,
        sellerInputValueSats: 546,
        buyerAddresses: [BID_BUYER],
      };
    }
    const result = validateAcceptBid(
      {
        intent: brandIntent(),
        psbtBytes: new Uint8Array(),
        expectedSellerPaymentAddress: 'bc1qfoo',
        network: 'mainnet',
      },
      delegate
    );
    expect(result).toEqual({
      ok: true,
      pricePaidSats: 110_000,
      postageSats: 546,
      sellerInputValueSats: 546,
      buyerAddresses: [BID_BUYER],
    });
  });

  it('rejects underpay with wrong-price when SDK accepts but pricePaidSats < expected', () => {
    // Underpay defeats the seller's intent. The SDK may have accepted it
    // (the wallet passed expectedPriceSats as floorPriceSats so SDK should
    // also catch this, but defence-in-depth here).
    function delegate(): Cat21BidValidation {
      return {
        ok: true,
        pricePaidSats: 90_000,
        postageSats: 546,
        sellerInputValueSats: 546,
        buyerAddresses: [BID_BUYER],
      };
    }
    const result = validateAcceptBid(
      {
        intent: brandIntent(),
        psbtBytes: new Uint8Array(),
        expectedSellerPaymentAddress: 'bc1qfoo',
        network: 'mainnet',
      },
      delegate
    );
    expect(result).toEqual({
      ok: false,
      reason: 'wrong-price',
      detail: 'intent.expectedPriceSats=100000, psbt pays 90000',
    });
  });

  it('returns the SDK ValidationFailure verbatim when SDK rejects', () => {
    function delegate(): Cat21BidValidation {
      return {
        ok: false,
        reason: 'payment-output-wrong-address',
        detail: 'expected bc1qfoo, got bc1qbar',
      };
    }
    const result = validateAcceptBid(
      {
        intent: brandIntent(),
        psbtBytes: new Uint8Array(),
        expectedSellerPaymentAddress: 'bc1qfoo',
        network: 'mainnet',
      },
      delegate
    );
    expect(result).toEqual({
      ok: false,
      reason: 'payment-output-wrong-address',
      detail: 'expected bc1qfoo, got bc1qbar',
    });
  });

  it('passes expectedSellerPaymentAddress + network through to the SDK', () => {
    const delegate = vi.fn<SdkDelegate>(() => ({
      ok: true,
      pricePaidSats: 100_000,
      postageSats: 546,
      sellerInputValueSats: 546,
      buyerAddresses: [BID_BUYER],
    }));
    validateAcceptBid(
      {
        intent: brandIntent(),
        psbtBytes: new Uint8Array(),
        expectedSellerPaymentAddress: 'tb1q-testnet-addr',
        network: 'testnet',
      },
      delegate
    );
    expect(delegate.mock.calls[0][0].expectedSellerPaymentAddress).toBe('tb1q-testnet-addr');
    expect(delegate.mock.calls[0][0].network).toBe('testnet');
  });
});
