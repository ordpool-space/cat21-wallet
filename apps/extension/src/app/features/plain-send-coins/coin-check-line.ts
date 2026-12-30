import { NoAnswerError } from 'ordpool-sdk/core';

interface CoinCheckLineOptions {
  /** How many checks may run at the same time; the others wait in order. */
  atOnce: number;
  /** How long one check may take, from its start; waiting in line does not count. */
  checkMs: number;
  /** After a silence of `checkMs`, how long the next checks have to show an answer. */
  lastTryMs: number;
}

function givenUp() {
  return new Error('The coin check was given up.');
}
/** The SDK's own error for a silent index: a list of checks ends early with it. */
function noAnswer() {
  return new NoAnswerError('The content index did not answer in time.');
}

/** How many coins without an answer keep their place at the end; the oldest go first. */
const rememberedCoins = 1_000;

/** Whether a check without an answer had all its time, or ended with the last try. */
type Unanswered = 'ran out' | 'cut short';

interface CoinCheck {
  coin: string;
  /** Its number, counted from the first check of the line. */
  joined: number;
  /** How often the order had been forgotten when it joined. */
  generation: number;
  start(): void;
  end(reason: Error): void;
}

/**
 * One line for the coin checks of a window or the service worker, however many
 * coins there are and whoever asks: `atOnce` run, the others follow in order.
 *
 * A place is free as soon as its caller has an answer, also when the request
 * underneath never ends.
 *
 * When a check runs out of its time and none was finished since it started, the
 * index may be silent, or only these coins hang. So the next ones take the free
 * places, and when none is finished in `lastTryMs`, every check that was in line at
 * the beginning of the last try ends without an answer. Each would wait for the
 * same silence. One that joined later goes on: it is a try of its own. So with a
 * silent index a check ends at the latest `checkMs` and twice `lastTryMs` after it
 * joined.
 *
 * A caller can hand its list over a few coins at a time, the next one as soon as one has
 * ended (the SDK's coin selection does). A check that joins in the very turn in which
 * another one ended in a silence is such a next one, so it takes part in the last try and
 * keeps no place after it.
 *
 * A slow index that answers ends nothing as long as no coin hangs. When one hangs and
 * an answer takes longer than `lastTryMs`, the others can end with it, and have their
 * answers at the next try.
 *
 * A finished check is one that ended by itself, with an answer, a refusal of the index
 * or a failed connection. One that its caller gave up is neither finished nor a silence.
 *
 * A coin that was asked about and had no answer is checked after all others the
 * next time, also after those that join later, so coins that hang do not
 * keep the others from their check. Those that were cut short come before those
 * that had all their time, and the one that waits longest before the others.
 * Only this order is kept, in memory, until the coin has an answer: its next check
 * is a full one.
 */
export function createCoinCheckLine({ atOnce, checkMs, lastTryMs }: CoinCheckLineOptions) {
  const waiting: CoinCheck[] = [];
  const running = new Set<CoinCheck>();
  /** The coins without an answer, the oldest first. */
  const unanswered = new Map<string, Unanswered>();
  let joined = 0;
  let generation = 0;
  let finished = 0;
  let silences = 0;
  /** The last try that runs: what was finished when it began, and the last check that takes part. */
  let lastTry: { finished: number; joined: number } | null = null;
  /** In the turn in which a check ended in a silence: the next one of its list takes part in the try. */
  let isNextOfList = false;

  function nextOf(kind: Unanswered) {
    for (const [coin, how] of unanswered) {
      const check = how === kind && waiting.find(other => other.coin === coin);
      if (check) return check;
    }
    return undefined;
  }

  function startNext() {
    while (running.size < atOnce) {
      const next =
        waiting.find(({ coin }) => !unanswered.has(coin)) ??
        nextOf('cut short') ??
        nextOf('ran out');
      if (!next) return;
      waiting.splice(waiting.indexOf(next), 1);
      running.add(next);
      next.start();
    }
  }

  function endWithoutAnswer(check: CoinCheck, how: Unanswered) {
    // Asked anew, so it is the youngest.
    if (check.generation === generation) {
      unanswered.delete(check.coin);
      unanswered.set(check.coin, how);
      const [oldest] = unanswered.keys();
      if (unanswered.size > rememberedCoins) unanswered.delete(oldest);
    }
    check.end(noAnswer());
  }

  function beginLastTry() {
    const before = { finished, joined };
    lastTry = before;
    setTimeout(() => {
      lastTry = null;
      if (finished !== before.finished) return;
      silences += 1;
      for (const check of [...running])
        if (check.joined <= before.joined) endWithoutAnswer(check, 'cut short');
      for (const check of [...waiting]) if (check.joined <= before.joined) check.end(noAnswer());
    }, lastTryMs);
  }

  function runOut(check: CoinCheck, atStart: { finished: number; silences: number }) {
    endWithoutAnswer(check, 'ran out');
    // One that started before the last silence says nothing about the tries after it.
    const isSilent = finished === atStart.finished && silences === atStart.silences;
    if (!isSilent) return;
    if (!lastTry && waiting.length > 0) beginLastTry();
    isNextOfList = true;
    // The timer comes after everything the ended check set off.
    setTimeout(() => (isNextOfList = false), 0);
  }

  function checkInTurn<T>(
    coin: string,
    check: (signal: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (callerSignal?.aborted) {
        reject(givenUp());
        return;
      }
      const request = new AbortController();
      let hasLeft = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      function leave(answer: () => void) {
        hasLeft = true;
        if (!running.delete(entry)) waiting.splice(waiting.indexOf(entry), 1);
        clearTimeout(timer);
        callerSignal?.removeEventListener('abort', giveUp);
        answer();
        // Not at once: a caller that gives up several checks takes all of them
        // out before the next one starts.
        queueMicrotask(startNext);
      }
      function end(reason: Error) {
        leave(() => reject(reason));
        request.abort(reason);
      }
      function giveUp() {
        end(givenUp());
      }
      function start() {
        const atStart = { finished, silences };
        timer = setTimeout(() => runOut(entry, atStart), checkMs);
        const answer = check(request.signal);
        answer.then(settle, settle);
        function settle() {
          if (hasLeft) return;
          finished += 1;
          unanswered.delete(coin);
          // The caller's promise takes over the answer or the rejection as it is.
          leave(() => resolve(answer));
        }
      }

      joined += 1;
      const entry: CoinCheck = { coin, joined, generation, start, end };
      callerSignal?.addEventListener('abort', giveUp);
      waiting.push(entry);
      if (isNextOfList) {
        if (lastTry) lastTry.joined = joined;
        else beginLastTry();
      }
      // Not at once: a caller that asks for several coins has all of them in line first.
      queueMicrotask(startNext);
    });
  }

  return {
    checkInTurn,
    /** Every coin is back in its place, also one whose check still runs. */
    forgetOrder() {
      generation += 1;
      unanswered.clear();
    },
  };
}
