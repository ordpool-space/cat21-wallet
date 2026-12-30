import { describe, expect, it } from 'vitest';

import { resolveWalletFundingTopology } from './cat21-rpc.service';

/**
 * `resolveWalletFundingTopology` decides what separates an asset-notice from a
 * hard block on an asset-bearing funding coin: the wallet's address layout.
 * Whether an asset coin may then be SPENT is the separate `assetSpend` policy. The SDK core reads it as `fundingTopology` and, on a
 * `separate-payment-address` wallet, downgrades an asset-only funding situation
 * to `asset-notice` (proceed, but name what the coin carries) instead of the
 * one-address `expert-required` block. cat21-wallet keeps a native-segwit
 * payment address apart from its taproot ordinals address, so the real answer is
 * always `separate-payment-address`; these pin that, plus the edges: a missing
 * or empty ordinals address fails closed to the blocking layout.
 *
 * Uses the SDK's real `isOneAddressWallet` (not a stub), so a change in what the
 * SDK counts as one-address is caught here.
 */
describe('resolveWalletFundingTopology', () => {
  it('is separate-payment-address when payment and ordinals addresses differ (the wallet’s real shape)', () => {
    expect(
      resolveWalletFundingTopology(
        'bc1qpaymentnativesegwitaddressxxxxxxxxxxxxx',
        'bc1ptaprootordinalsaddressyyyyyyyyyyyyyyyyyyyyyyyyyy'
      )
    ).toBe('separate-payment-address');
  });

  it('is one-address-for-everything when both addresses are the same lane', () => {
    const same = 'bc1qsingleaddresswalletxxxxxxxxxxxxxxxxxxxx';
    expect(resolveWalletFundingTopology(same, same)).toBe('one-address-for-everything');
  });

  // No ordinals address to compare: the blocking answer, never the permissive
  // separate-address one. The popup passes '' when there is no Taproot payer.
  it('is one-address-for-everything when there is no ordinals address (undefined)', () => {
    expect(resolveWalletFundingTopology('bc1qpaymentonlyxxxxxxxxxxxxxxxxxxxxxxxx', undefined)).toBe(
      'one-address-for-everything'
    );
  });

  it('is one-address-for-everything when the ordinals address is empty', () => {
    expect(resolveWalletFundingTopology('bc1qpaymentonlyxxxxxxxxxxxxxxxxxxxxxxxx', '')).toBe(
      'one-address-for-everything'
    );
  });
});
