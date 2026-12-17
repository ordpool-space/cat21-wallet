import { describe, expect, it } from 'vitest';

import type { Cat21CreateAskIntent } from '../types';
import { BuildAskArgs, buildAsk } from './ask-builder';

const VALID_CAT_ID = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const MAINNET_ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

function validatedIntent(overrides: Partial<Cat21CreateAskIntent> = {}): Cat21CreateAskIntent {
  return {
    catId: VALID_CAT_ID,
    expectedCatIds: [VALID_CAT_ID],
    expectedInscriptionIds: [],
    priceSats: 100_000,
    paymentAddress: MAINNET_ADDR,
    ...overrides,
  };
}

function makeArgs(overrides: Partial<BuildAskArgs> = {}): BuildAskArgs {
  return {
    intent: validatedIntent(),
    sellerUtxo: {
      txid: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
      vout: 0,
    },
    ...overrides,
  };
}

describe('buildAsk', () => {
  it('emits an ask with all four fields', () => {
    const ask = buildAsk(makeArgs());
    expect(ask).toMatchObject({
      catId: expect.any(String),
      sellerUtxo: { txid: expect.any(String), vout: expect.any(Number) },
      priceSats: expect.any(Number),
      paymentAddress: expect.any(String),
    });
  });

  it('preserves the catId verbatim from the validated intent', () => {
    const ask = buildAsk(makeArgs());
    expect(ask.catId).toBe(VALID_CAT_ID);
  });

  it('preserves the sellerUtxo verbatim from the caller-supplied lookup', () => {
    const args = makeArgs();
    const ask = buildAsk(args);
    expect(ask.sellerUtxo.txid).toBe(args.sellerUtxo.txid);
    expect(ask.sellerUtxo.vout).toBe(args.sellerUtxo.vout);
  });

  it('preserves priceSats verbatim from the validated intent', () => {
    const ask = buildAsk(makeArgs({ intent: validatedIntent({ priceSats: 21_000_000 }) }));
    expect(ask.priceSats).toBe(21_000_000);
  });

  it('preserves paymentAddress verbatim from the validated intent', () => {
    const ask = buildAsk(makeArgs());
    expect(ask.paymentAddress).toBe(MAINNET_ADDR);
  });

  it('returns a fresh sellerUtxo object (no shared reference with the input)', () => {
    const args = makeArgs();
    const ask = buildAsk(args);
    expect(ask.sellerUtxo).not.toBe(args.sellerUtxo);
  });
});
