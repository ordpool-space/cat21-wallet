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

/** A transaction others can make of the request. */
export interface PossibleTransaction {
  /** What it takes for the fee; below zero when others have to add coins. */
  fee: bigint;
  /** The fee is another one than in the request, because our signatures do not fix every output. */
  areOutputsOpen: boolean;
  vsize: Vsize;
}

/** A fee, and a size no transaction with that fee is below. */
export interface FeeAtSize {
  fee: number;
  vsize: number;
}

export interface PossibleTransactions {
  /** Of each kind of transaction our signatures fit, the one with the highest fee. */
  highest: PossibleTransaction[];
  /**
   * Of the kinds with a choice of coins, how the fee and the least size grow. Between
   * two neighbours both grow evenly, and every transaction of that kind is as large as
   * the line at its fee, or larger.
   */
  growing: FeeAtSize[][];
  /** The request as it is, with the coins of others too. */
  request: PossibleTransaction;
}

/** One of our coins whose signature fits a transaction with other inputs. */
interface LooseCoin extends SignedCoin {
  isNew: boolean;
  /** What the transaction gains and grows by with it. */
  net: bigint;
  vsize: number;
}

function fixedBy({ scope }: ScopedInput): OutputsFixed {
  return scope.outputs === 'every' ? 'every' : 'one';
}
function sumOf(amounts: bigint[]): bigint {
  return amounts.reduce((sum, amount) => sum + amount, 0n);
}
function mostOf(coins: LooseCoin[]): LooseCoin {
  return coins.reduce((most, coin) => (coin.net > most.net ? coin : most));
}

/**
 * The transactions others can make with the signatures of a request, each reduced
 * to what these fix, in inputs and in outputs alike (BIP 143 and BIP 341, by
 * sighash type). What one of them does not fix can be left out by whoever
 * completes the transaction, and then it is neither value nor size:
 *
 * - One without ANYONECANPAY fixes every input, so all of ours are needed with it,
 *   each with its own signature, and together they fix what any of them does.
 * - One with ANYONECANPAY fixes its own input. It can stand alone or with any others
 *   of that kind, as long as one we sign now is among them.
 * - SINGLE fixes the output at its position; the others can be dropped. Then only
 *   our own coins count for the fee: what others put in is not ours to lose. A coin
 *   that does not show whose it is counts as ours.
 *
 * A signature the request already carries can be of either kind, so it counts in both.
 *
 * With many coins the choices are not gone through one by one. The highest fee of a
 * kind takes every coin that adds to it. For the highest rate `growing` takes the
 * coins by what they add for each vbyte.
 */
export function possibleTransactions({
  tx,
  inputAmounts,
  outputAmounts,
  signed,
  others,
  isProven,
}: PossibleTransactionsArgs): PossibleTransactions {
  const meter = transactionMeter(tx, isProven);
  const every = { inputs: [...inputAmounts.keys()], outputs: [...outputAmounts.keys()] };
  const ours = new Set([...signed, ...others].map(({ position }) => position));

  function feeOf(inputs: number[], outputs: number[]): bigint {
    const spent = sumOf(inputs.map(position => inputAmounts[position]));
    return spent - sumOf(outputs.map(vout => outputAmounts[vout]));
  }
  const request: PossibleTransaction = {
    fee: feeOf(every.inputs, every.outputs),
    areOutputsOpen: false,
    vsize: meter.sizeOf(every.inputs, every.outputs),
  };
  function mayBeOurs(position: number): boolean {
    return ours.has(position) || hidesItsScript(tx.getInput(position));
  }
  function transactionOf(inputs: number[], coins: SignedCoin[]): PossibleTransaction {
    const isEveryOutputFixed = coins.some(({ outputs }) => outputs === 'every');
    const outputs = isEveryOutputFixed
      ? every.outputs
      : coins.flatMap(({ outputs, position }) => (outputs === 'one' ? [position] : []));
    const fee = feeOf(isEveryOutputFixed ? inputs : inputs.filter(mayBeOurs), outputs);
    return {
      fee,
      areOutputsOpen: !isEveryOutputFixed && fee !== request.fee,
      vsize: meter.sizeOf(inputs, outputs),
    };
  }

  const signedBefore = others.flatMap(({ position, outputs }) =>
    outputs === null ? [] : [{ position, outputs }]
  );
  const news = signed.map(input => ({ position: input.position, outputs: fixedBy(input) }));
  const whole = signed.some(({ scope }) => scope.inputs === 'every')
    ? [transactionOf(every.inputs, [...news, ...signedBefore])]
    : [];

  function looseCoins(areOutputsPaid: boolean): LooseCoin[] {
    function looseCoin(coin: SignedCoin, isNew: boolean): LooseCoin {
      const { position, outputs } = coin;
      const isPaying = !areOutputsPaid && outputs === 'one';
      return {
        ...coin,
        isNew,
        net: inputAmounts[position] - (isPaying ? outputAmounts[position] : 0n),
        vsize: meter.leastWithInput(position) + (isPaying ? meter.withOutput(position) : 0),
      };
    }
    return [
      ...signed.flatMap(({ scope }, at) =>
        scope.inputs === 'own' ? [looseCoin(news[at], true)] : []
      ),
      ...signedBefore.map(coin => looseCoin(coin, false)),
    ];
  }
  function highestWith(coins: LooseCoin[]): PossibleTransaction {
    const adding = coins.filter(({ net }) => net > 0n);
    const chosen = adding.some(({ isNew }) => isNew)
      ? adding
      : [...adding, mostOf(coins.filter(({ isNew }) => isNew))];
    return transactionOf(
      chosen.map(({ position }) => position),
      chosen
    );
  }
  /**
   * Which coins a transaction cannot do without is left aside, because that can only
   * make it smaller. Only what one we sign now takes from the fee at least stays in.
   */
  function growthWith(coins: LooseCoin[], outputs: number[]): FeeAtSize[] {
    const news = coins.filter(({ isNew }) => isNew);
    const { net } = mostOf(news);
    const smallest = news.reduce((least, coin) => (coin.vsize < least.vsize ? coin : least));
    let fee = net < 0n ? Number(net) : 0;
    let vsize = meter.empty + (net < 0n ? smallest.vsize : 0);
    for (const vout of outputs) {
      fee -= Number(outputAmounts[vout]);
      vsize += meter.withOutput(vout);
    }
    const adding = coins
      .filter(({ net }) => net > 0n)
      .sort((a, b) => Number(b.net) / b.vsize - Number(a.net) / a.vsize);
    return [
      { fee, vsize },
      ...adding.map(coin => {
        fee += Number(coin.net);
        vsize += coin.vsize;
        return { fee, vsize };
      }),
    ];
  }

  const toEveryOutput = looseCoins(true);
  const toOwnOutputs = looseCoins(false).filter(({ outputs }) => outputs !== 'every');
  const kinds = [
    {
      coins: toEveryOutput.some(({ outputs }) => outputs === 'every') ? toEveryOutput : [],
      outputs: every.outputs,
    },
    { coins: toOwnOutputs, outputs: [] },
  ].filter(({ coins }) => coins.some(({ isNew }) => isNew));
  return {
    highest: [...whole, ...kinds.map(({ coins }) => highestWith(coins))],
    // One coin alone leaves no choice, so its own transaction says it all.
    growing: kinds.flatMap(({ coins, outputs }) =>
      coins.length > 1 ? [growthWith(coins, outputs)] : []
    ),
    request,
  };
}
