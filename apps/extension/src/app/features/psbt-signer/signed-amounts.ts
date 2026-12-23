import type { PsbtSigningPlan, SigningTarget, WalletAddresses } from './psbt-signing.types';
import { isEveryAmountFixed, isOutputFixed } from './signature-scope';
import type { CoinContents } from './what-can-change';

/** An output of a request with its address in the form of the request's network. */
export interface RequestOutput {
  address: string | null;
  amount: bigint;
}

/** What leaves an address (above zero) or arrives at it (below zero). */
export interface AddressAmount {
  address: string;
  amount: bigint;
}

/** What the person can lose through the signatures of one card, and what they bring back for sure. */
export interface AmountGroup {
  /** Positions of the inputs whose signatures the card is about. */
  positions: number[];
  /** Positions of the other coins of ours the card counts. */
  spentWith: number[];
  amounts: AddressAmount[];
  /** The addresses of the coins of ours whose amount is not known, so that `amounts` lacks it. */
  missing: string[];
  /** The one output the signature fixes, or `null` when it fixes every one. */
  protectedOutput: RequestOutput | null;
}

/** A coin the wallet signs for that is not spent by our key alone. */
interface OwnRulesCoin {
  position: number;
  address: string;
  amount: bigint;
}

/** A coin of ours the transaction spends and this request does not have the wallet sign. */
export interface UnsignedCoin extends Omit<OwnRulesCoin, 'amount'> {
  outpoint: string;
  /** `null` when only the request says how much it is. */
  amount: bigint | null;
  spentBy: SigningTarget['spentBy'];
  carries: CoinContents;
}

export interface SignedAmounts {
  groups: AmountGroup[];
  ownRules: OwnRulesCoin[];
  unsigned: UnsignedCoin[];
  /** What leaves the wallet with this very transaction, whatever its signatures fix. */
  sent: bigint;
}

interface CoinsOfOursArgs {
  plan: PsbtSigningPlan;
  wallet: WalletAddresses;
  addressOf(script: Uint8Array): string | null;
}

/** Positions of the coins only our keys can spend, of every account, whoever signs them here. */
function coinsOfOurs({ plan, wallet, addressOf }: CoinsOfOursArgs): number[] {
  return plan.coins.flatMap(({ script }, position) => {
    const address = addressOf(script);
    const isSignedByOurKey = plan.targets.some(
      target => target.position === position && target.spentBy === 'our-key'
    );
    return isSignedByOurKey || (address !== null && wallet.own.has(address)) ? [position] : [];
  });
}

/** Positions of the coins of ours, or that our key signs for, which the request leaves unsigned. */
export function unsignedPositions(args: CoinsOfOursArgs): number[] {
  const { ownRules, targets } = args.plan;
  const signed = targets.map(({ position }) => position);
  return [...new Set([...coinsOfOurs(args), ...ownRules])]
    .filter(position => !signed.includes(position))
    .sort((a, b) => a - b);
}

interface SignedAmountsArgs extends CoinsOfOursArgs {
  outputs: RequestOutput[];
  carriedBy(outpoint: string): CoinContents;
  /** Whether the amount of this input is known from the network or from its parent transaction. */
  isAmountKnown(position: number): boolean;
}

/**
 * Whether the amount of a coin is certain for whoever uses these signatures: it
 * is known, or each of them is invalid with another one.
 */
function isAmountCertain(
  position: number,
  signed: SigningTarget[],
  isAmountKnown: SignedAmountsArgs['isAmountKnown']
): boolean {
  return (
    isAmountKnown(position) ||
    (signed.length > 0 && signed.every(target => isEveryAmountFixed(target)))
  );
}

/**
 * What the person gives and what comes back for sure. Each signature stands for
 * itself: a card counts every coin of ours that can be spent with it, signed
 * here or not, and only the outputs its own type fixes. The signatures that fix
 * every output share a card; one that fixes a single output has its own. So the
 * cards count a coin more than once and are not to be added up.
 */
export function signedAmounts(args: SignedAmountsArgs): SignedAmounts {
  const { plan, outputs, wallet, addressOf, carriedBy, isAmountKnown } = args;
  const { coins, ownRules, targets } = plan;
  const ours = coinsOfOurs(args);
  const unsigned = unsignedPositions(args);

  function placeOf(position: number): OwnRulesCoin {
    const { amount, script } = coins[position];
    return { position, address: addressOf(script) ?? 'a script without an address', amount };
  }
  function amountsOf(spent: number[], paid: RequestOutput[]): AddressAmount[] {
    const amounts = new Map<string, bigint>();
    function add(address: string, amount: bigint) {
      amounts.set(address, (amounts.get(address) ?? 0n) + amount);
    }
    spent.map(placeOf).forEach(({ address, amount }) => add(address, amount));
    paid.forEach(({ address, amount }) => {
      if (address !== null && wallet.home.includes(address)) add(address, -amount);
    });
    return [...amounts].flatMap(([address, amount]) =>
      amount === 0n ? [] : [{ address, amount }]
    );
  }
  function certainAmounts(spent: number[], signed: SigningTarget[], paid: RequestOutput[]) {
    // A signature commits to the amount of its own input; for a legacy one the plan asks for the
    // parent transaction.
    const certain = spent.filter(
      position =>
        signed.some(target => target.position === position) ||
        isAmountCertain(position, signed, isAmountKnown)
    );
    return {
      amounts: amountsOf(certain, paid),
      missing: spent
        .filter(position => !certain.includes(position))
        .map(position => placeOf(position).address),
    };
  }
  function groupOf(group: SigningTarget[]): AmountGroup {
    const [first] = group;
    const positions = group.map(({ position }) => position);
    const isSingle = first.scope.outputs !== 'every';
    // Such a signature can be used in a transaction with no other coin of ours.
    const isAlone = isSingle && first.scope.inputs === 'own';
    const spent = isAlone ? ours.filter(position => positions.includes(position)) : ours;
    return {
      positions,
      spentWith: spent.filter(position => !positions.includes(position)),
      ...certainAmounts(
        spent,
        group,
        outputs.filter((_, vout) => isOutputFixed(first, vout))
      ),
      protectedOutput: isSingle ? outputs[first.position] : null,
    };
  }

  const whole = targets.filter(({ scope }) => scope.outputs === 'every');
  const single = targets.filter(({ scope }) => scope.outputs !== 'every');
  const groups = [whole, ...single.map(target => [target])]
    .filter(group => group.length > 0)
    .map(groupOf);
  const counted = new Set(
    groups.flatMap(({ positions, spentWith }) => [...positions, ...spentWith])
  );
  const uncounted = ours.filter(position => !counted.has(position));
  if (uncounted.length > 0) {
    groups.unshift({
      positions: [],
      spentWith: uncounted,
      ...certainAmounts(uncounted, [], []),
      protectedOutput: null,
    });
  }

  return {
    sent: [...amountsOf(ours, outputs)].reduce((sum, { amount }) => sum + amount, 0n),
    groups,
    ownRules: targets.flatMap(({ position, spentBy }) =>
      spentBy === 'own-rules' ? [placeOf(position)] : []
    ),
    unsigned: unsigned.map(position => ({
      ...placeOf(position),
      amount: isAmountCertain(position, targets, isAmountKnown) ? coins[position].amount : null,
      outpoint: coins[position].outpoint,
      spentBy: ownRules.includes(position) ? 'own-rules' : 'our-key',
      carries: carriedBy(coins[position].outpoint),
    })),
  };
}
