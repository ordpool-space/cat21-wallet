import { type SpentCoins, sentAmounts } from './sent-amounts';

const home: SpentCoins = 'home';
const known = { isFeeKnown: true, coins: home };

describe('the amounts the page after sending can name', () => {
  it('take the fee out of what leaves, when every coin is ours', () => {
    expect(sentAmounts({ ...known, sent: 5_500n, fee: 500n })).toEqual({
      total: 5_500n,
      parts: { sending: 5_000n, fee: 500n },
    });
  });

  it('are the total alone, when others spend coins too', () => {
    expect(sentAmounts({ ...known, coins: 'with-others', sent: 5_500n, fee: 500n })).toEqual({
      total: 5_500n,
      parts: null,
    });
  });

  it.each([0n, -4_000n])('are not there when %s sats leave', sent => {
    expect(sentAmounts({ ...known, coins: 'with-others', sent, fee: 500n })).toBeNull();
  });

  it('are not there when a coin of ours is spent that is not at home', () => {
    expect(sentAmounts({ ...known, coins: 'elsewhere', sent: 5_500n, fee: 500n })).toBeNull();
  });

  it('are not there when a value is not known', () => {
    expect(sentAmounts({ ...known, isFeeKnown: false, sent: 5_500n, fee: 500n })).toBeNull();
  });
});
