// What `wallet_status` tells an agent about the payment address's sats:
//
//   spendableSats    the `available` bucket alone
//   protectedSats    held back although checked: a cat sits on the coin
//   uncheckedSats    held back because the cat probe could not check the coin
//   uncheckedCauses  why, each cause once
//
// Every coin counts in one number at most. A coin a pending transaction
// already spends, or below the dust threshold, counts in none.

describe('coinSats', () => {
  it.todo('spendableSats counts neither a cat coin nor an unchecked coin');
  it.todo('an unchecked coin counts as unchecked, not as protected too');
  it.todo('names each cause once');
  it.todo('a held-back coin that is already leaving, or is dust, counts nowhere');
  it.todo('no coin counts twice: the three numbers add up to the coins themselves');
});
