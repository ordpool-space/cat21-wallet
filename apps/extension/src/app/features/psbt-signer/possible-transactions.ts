import type { Transaction } from '@scure/btc-signer';

import type { OutputsFixed } from './carried-signatures';
import { hidesItsScript } from './input-form';
import type { ScopedInput } from './signature-scope';
import { type Vsize, transactionMeter } from './transaction-size';

/** A coin of ours with what a signature on it fixes of the outputs. */
interface SignedCoin {
  position: number;
  outputs: OutputsFixed;
}
/** A coin of ours the wallet does not sign now; `null` when the request carries no signature for it. */
interface OtherCoin {
  position: number;
  outputs: OutputsFixed | null;
}

interface PossibleTransactionsArgs {
  tx: Transaction;
  /** The amounts of every input and output, in the order of the transaction. */
  inputAmounts: bigint[];
  outputAmounts: bigint[];
  /** The inputs the wallet signs, with what each signature fixes. */
  signed: ScopedInput[];
  others: OtherCoin[];
  /** Whether the coin at that position has the script the transaction gives it. */
  isProven(position: number): boolean;
}

/** A transaction made of what our signatures fix and nothing else. */
export interface PossibleTransaction {
  /** What it takes for the fee; below zero when others have to add coins. */
  fee: bigint;
  /** The fee is another one than in the request, because our signatures do not fix every output. */
  areOutputsOpen: boolean;
  vsize: Vsize;
}

/** One of our coins whose signature fits a transaction with other inputs. */
interface LooseCoin extends SignedCoin {
  isNew: boolean;
  /** What the transaction gains with it for each vbyte. */
  gain: number;
}

function fixedBy({ scope }: ScopedInput): OutputsFixed {
  return scope.outputs === 'every' ? 'every' : 'one';
}

/**
 * The transactions others can make with the signatures of a request, each reduced
 * to what these fix, in inputs and in outputs alike (BIP 143 and BIP 341, by
 * sighash type). What one of them does not fix can be left out by whoever
 * completes the transaction, and then it is neither value nor size:
 *
 * - One without ANYONECANPAY fixes every input, so all of ours are needed with it,
 *   each with its own signature, and together they fix what any of them does.
 * - One with ANYONECANPAY fixes its own input. It can stand alone or with others
 *   of that kind, so the ones that leave the most for their size come first and
 *   each further one makes another transaction.
 * - SINGLE fixes the output at its position; the others can be dropped. Then only
 *   our own coins count for the fee: what others put in is not ours to lose. A coin
 *   that does not show whose it is counts as ours.
 *
 * A signature the request already carries can be of either kind, so it counts in both.
 */
export function possibleTransactions({
  tx,
  inputAmounts,
  outputAmounts,
  signed,
  others,
  isProven,
}: PossibleTransactionsArgs): PossibleTransaction[] {
  const vsizeWith = transactionMeter(tx, isProven);
  const every = { inputs: [...inputAmounts.keys()], outputs: [...outputAmounts.keys()] };
  const ours = [...signed, ...others].map(({ position }) => position);

  function feeOf(inputs: number[], outputs: number[]): bigint {
    const spent = inputs.reduce((sum, position) => sum + inputAmounts[position], 0n);
    return spent - outputs.reduce((sum, vout) => sum + outputAmounts[vout], 0n);
  }
  function mayBeOurs(position: number): boolean {
    return ours.includes(position) || hidesItsScript(tx.getInput(position));
  }
  function transactionOf(inputs: number[], coins: SignedCoin[]): PossibleTransaction {
    const isEveryOutputFixed = coins.some(({ outputs }) => outputs === 'every');
    const outputs = isEveryOutputFixed
      ? every.outputs
      : coins.flatMap(({ outputs, position }) => (outputs === 'one' ? [position] : []));
    const fee = feeOf(isEveryOutputFixed ? inputs : inputs.filter(mayBeOurs), outputs);
    return {
      fee,
      areOutputsOpen: !isEveryOutputFixed && fee !== feeOf(every.inputs, every.outputs),
      vsize: vsizeWith(inputs, outputs),
    };
  }

  const signedBefore = others.flatMap(({ position, outputs }) =>
    outputs === null ? [] : [{ position, outputs }]
  );
  const news = signed.map(input => ({ position: input.position, outputs: fixedBy(input) }));
  const whole = signed.some(({ scope }) => scope.inputs === 'every')
    ? [transactionOf(every.inputs, [...news, ...signedBefore])]
    : [];

  function looseCoin(coin: SignedCoin, isNew: boolean, areOutputsPaid: boolean): LooseCoin {
    const { position, outputs } = coin;
    const paid = !areOutputsPaid && outputs === 'one' ? outputAmounts[position] : 0n;
    const { least } = vsizeWith([position], []);
    return { ...coin, isNew, gain: Number(inputAmounts[position] - paid) / least };
  }
  /** The transactions of these coins, which need one we sign now and all of `needed`. */
  function growing(coins: LooseCoin[], needed: LooseCoin[]): PossibleTransaction[] {
    const [first] = needed.some(({ isNew }) => isNew) ? [] : coins.filter(({ isNew }) => isNew);
    const start = first ? [first, ...needed] : needed;
    const rest = coins.filter(coin => !start.includes(coin));
    return [...Array(rest.length + 1).keys()].map(count => {
      const chosen = [...start, ...rest.slice(0, count)];
      return transactionOf(
        chosen.map(({ position }) => position),
        chosen
      );
    });
  }
  const loose = signed.flatMap(({ scope }, at) => (scope.inputs === 'own' ? [news[at]] : []));
  if (loose.length === 0) return whole;
  function looseCoins(areOutputsPaid: boolean): LooseCoin[] {
    return [
      ...loose.map(coin => looseCoin(coin, true, areOutputsPaid)),
      ...signedBefore.map(coin => looseCoin(coin, false, areOutputsPaid)),
    ].sort((a, b) => b.gain - a.gain);
  }
  const toEveryOutput = looseCoins(true);
  const fixing = toEveryOutput.filter(({ outputs }) => outputs === 'every');
  // One we sign now is needed anyway, so it comes before one that is there already.
  const [fixesEvery] = [...fixing.filter(({ isNew }) => isNew), ...fixing];
  const toOwnOutputs = looseCoins(false).filter(({ outputs }) => outputs !== 'every');
  return [
    ...whole,
    ...(fixesEvery ? growing(toEveryOutput, [fixesEvery]) : []),
    ...(toOwnOutputs.some(({ isNew }) => isNew) ? growing(toOwnOutputs, []) : []),
  ];
}
