interface CoinCheckLineOptions {
  /** How many checks run at the same time. */
  atOnce: number;
  /** How long one check may take from its start; the wait before it does not count. */
  checkMs: number;
}

/**
 * A line for coin checks: `atOnce` of them run, the others wait and start in
 * the order they came. Every check runs once and its answer or its rejection
 * goes to its own caller. A check without an answer after `checkMs` is
 * rejected. A caller that gives up (`callerSignal`) takes its check out of the
 * line, or ends it when it runs.
 *
 * A place is free as soon as its caller has an answer, also when the request
 * underneath never ends.
 */
export function createCoinCheckLine({ atOnce, checkMs }: CoinCheckLineOptions) {
  const waiting: (() => void)[] = [];
  let running = 0;

  function startNext() {
    while (running < atOnce) {
      const start = waiting.shift();
      if (!start) return;
      running += 1;
      start();
    }
  }

  return function checkInTurn<T>(
    check: (signal: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (callerSignal?.aborted) {
        reject(givenUp());
        return;
      }
      const request = new AbortController();
      let place: 'waiting' | 'running' | 'left' = 'waiting';
      let timer: ReturnType<typeof setTimeout> | undefined;

      function leave(answer: () => void) {
        if (place === 'left') return;
        if (place === 'waiting') waiting.splice(waiting.indexOf(start), 1);
        else running -= 1;
        place = 'left';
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
        place = 'running';
        timer = setTimeout(
          () => end(new Error('The content index did not answer in time.')),
          checkMs
        );
        const answer = check(request.signal);
        answer.then(settle, settle);
        function settle() {
          // The caller's promise takes over the answer or the rejection as it is.
          leave(() => resolve(answer));
        }
      }

      callerSignal?.addEventListener('abort', giveUp);
      waiting.push(start);
      startNext();
    });
  };
}

function givenUp() {
  return new Error('The coin check was given up.');
}
