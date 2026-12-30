import type { TransactionInput } from '@scure/btc-signer/psbt';

import { type OutputsFixed, outputsFixedBySignatures } from './carried-signatures';
import { inputFormOf } from './input-form';
import type { PsbtSigningPlan, SigningTarget, WalletAddresses } from './psbt-signing.types';
import type { SpentCoins } from './sent-amounts';
import { isOutputFixed } from './signature-scope';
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
  /** The one output the signature fixes, or `null` when it fixes every one. */
  protectedOutput: RequestOutput | null;
}

/** A coin the wallet signs for that is not spent by our key alone. */
interface OwnRulesCoin {
  position: number;
  outpoint: string;
  address: string;
  amount: bigint;
}

/** A coin of ours the transaction spends and this request does not have the wallet sign. */
export interface UnsignedCoin extends OwnRulesCoin {
  spentBy: SigningTarget['spentBy'];
  /**
   * What the signatures the request already carries for it fix of the outputs, or
   * `null` when it carries none.
   */
  signedFor: OutputsFixed | null;
  carries: CoinContents;
}

export interface SignedAmounts {
  groups: AmountGroup[];
  ownRules: OwnRulesCoin[];
  unsigned: UnsignedCoin[];
  /**
   * What leaves the payment and ordinals address of the account with this very transaction,
   * whatever its signatures fix. What another account of ours gets has left them too.
   */
  sent: bigint;
}

interface CoinsOfOursArgs {
  plan: PsbtSigningPlan;
  inputs: TransactionInput[];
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

/** Positions of the coins a key of any account can sign for next to others. */
function coinsWithOwnRules({ plan, inputs, wallet }: CoinsOfOursArgs): number[] {
  return plan.coins.flatMap(({ script }, position) =>
    plan.ownRules.includes(position) ||
    wallet.keys.some(key => inputFormOf(inputs[position], script, key)?.spentBy === 'own-rules')
      ? [position]
      : []
  );
}

interface WhoseCoinsArgs extends CoinsOfOursArgs {
  /** The inputs the policy of the request locks; `undefined` without a policy. */
  policyInputs: number[] | undefined;
}

/**
 * Whose coins the transaction spends; `home` is the policy of the request, and without one the
 * payment and ordinals address of the account.
 */
export function whoseCoins({ policyInputs, ...args }: WhoseCoinsArgs): SpentCoins {
  const { plan, wallet, addressOf } = args;
  const elsewhere = plan.coins.flatMap(({ script }, position) => {
    const address = addressOf(script);
    const isAtHome = policyInputs
      ? policyInputs.includes(position)
      : address !== null && wallet.home.includes(address);
    return isAtHome ? [] : [position];
  });
  const withOurKey = [...coinsOfOurs(args), ...coinsWithOwnRules(args)];
  if (elsewhere.some(position => withOurKey.includes(position))) return 'elsewhere';
  return elsewhere.length > 0 ? 'with-others' : 'home';
}

/** Positions of the coins of ours, or that a key of ours signs for, which the request leaves unsigned. */
export function unsignedPositions(args: CoinsOfOursArgs): number[] {
  const signed = args.plan.targets.map(({ position }) => position);
  return [...new Set([...coinsOfOurs(args), ...coinsWithOwnRules(args)])]
    .filter(position => !signed.includes(position))
    .sort((a, b) => a - b);
}

/** What the older signatures of an unsigned coin fix, by the keys of every account. */
function signedForAt(args: CoinsOfOursArgs, position: number, outputsLength: number) {
  return outputsFixedBySignatures(args.inputs[position], args.wallet.keys, {
    isOurKeyAlone: coinsOfOurs(args).includes(position),
    position,
    outputsLength,
  });
}

/**
 * Whether nothing we signed is valid for any other coin, so that no coin has to
 * be proven: the new signatures, as the plan says, and no older one, which may
 * be of any kind. The plan knows the keys of this account only, so the older
 * ones of every account are looked for here.
 */
export function areCoinsFixedFor(args: CoinsOfOursArgs, outputsLength: number): boolean {
  return (
    args.plan.areCoinsFixed &&
    unsignedPositions(args).every(position => signedForAt(args, position, outputsLength) === null)
  );
}

interface SignedAmountsArgs extends CoinsOfOursArgs {
  outputs: RequestOutput[];
  carriedBy(outpoint: string): CoinContents;
}

/**
 * What the person gives and what comes back for sure. Each signature stands for
 * itself: a card counts every coin of ours that can be spent with it, signed
 * here or not, and only the outputs its own type fixes. The signatures that fix
 * every output share a card; one that fixes a single output has its own. So the
 * cards count a coin more than once and are not to be added up. The coins are
 * as the request gives them, which is refused unless they are certain.
 */
export function signedAmounts(args: SignedAmountsArgs): SignedAmounts {
  const { plan, outputs, wallet, addressOf, carriedBy } = args;
  const { coins, targets } = plan;
  const ours = coinsOfOurs(args);

  function placeOf(position: number): OwnRulesCoin {
    const { amount, outpoint, script } = coins[position];
    const address = addressOf(script) ?? 'a script without an address';
    return { position, outpoint, address, amount };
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
      amounts: amountsOf(
        spent,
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
      amounts: amountsOf(uncounted, []),
      protectedOutput: null,
    });
  }

  return {
    sent: [...amountsOf(ours, outputs)].reduce((sum, { amount }) => sum + amount, 0n),
    groups,
    ownRules: targets.flatMap(({ position, spentBy }) =>
      spentBy === 'own-rules' ? [placeOf(position)] : []
    ),
    unsigned: unsignedPositions(args).map(position => ({
      ...placeOf(position),
      spentBy: ours.includes(position) ? 'our-key' : 'own-rules',
      signedFor: signedForAt(args, position, outputs.length),
      carries: carriedBy(coins[position].outpoint),
    })),
  };
}
