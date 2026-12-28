import { type SatsOfCoin, assertCommonSatsOnly } from '@tests/specs/cat21-chain/common-sats';

/**
 * The check a chain helper makes on an ordinary cat coin before a test gets it
 * (`mintCatViaRawTx`). The chain lane never sees it refuse, so the refusals are
 * proven here.
 */
const outpoint = `${'ab'.repeat(32)}:0`;

function coin(overrides: Partial<SatsOfCoin> = {}): SatsOfCoin {
  return {
    outpoint,
    indexed: true,
    rarityChecked: true,
    rareSats: [],
    moreRareSats: false,
    ...overrides,
  };
}

/** The first sat of block 203 on regtest: the rewards of the blocks before it are 882500000000 sats. */
const blockStart = { sat: '882500000000', offset: 0, block: 203, kind: 'uncommon' } as const;

describe('assertCommonSatsOnly', () => {
  it('lets a coin of common sats through', () => {
    expect(assertCommonSatsOnly(coin())).toBeUndefined();
  });

  it('refuses a coin on a block’s first sat and names the sat', () => {
    expect(() => assertCommonSatsOnly(coin({ rareSats: [blockStart] }))).toThrow(
      `The test coin ${outpoint} has to hold common sats only, but carries: uncommon sat 882500000000 from block 203 at offset 0.`
    );
  });

  it('refuses a rare sat behind the first one of the coin', () => {
    expect(() =>
      assertCommonSatsOnly(coin({ rareSats: [{ ...blockStart, offset: 4000 }] }))
    ).toThrow('from block 203 at offset 4000.');
  });

  it('refuses a coin with more rare sats than the scan lists', () => {
    expect(() => assertCommonSatsOnly(coin({ moreRareSats: true }))).toThrow(
      'but carries: more than the scan lists.'
    );
  });

  it.each([{ indexed: false }, { rarityChecked: false }])(
    'refuses a coin whose sats were not read: %o',
    unread => {
      expect(() => assertCommonSatsOnly(coin(unread))).toThrow(
        `The indexes did not read the sats of the test coin ${outpoint}.`
      );
    }
  );
});
