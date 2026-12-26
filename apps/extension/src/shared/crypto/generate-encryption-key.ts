// HACK -- Cat21: see `deriveEncryptionKey`.
import { WorkerScript, createWorker } from '../workers';
import type { KeyAnswer, KeyRequest } from '../workers/decryption-worker';

/* HACK -- Cat21: a worker can be replaced, see `startWorker`. Upstream:
const worker = createWorker(WorkerScript.DecryptionWorker);
*/
let worker: PasswordWorker | null = startWorker();
let lastId = 0;

/**
 * How long a worker may say nothing while a request waits. One derivation takes seconds, and
 * the worker does one after the other, so every answer of it starts the time anew.
 */
const longestSilenceMs = 60_000;

interface PasswordWorker {
  port: Worker;
  /** Requests that have no answer yet. */
  waiting: number;
}

/**
 * HACK -- Cat21: an error that names no request can mean the worker is gone (its script
 * did not load), and it would answer nothing any more. So the next request starts another.
 */
function startWorker() {
  const started: PasswordWorker = { port: createWorker(WorkerScript.DecryptionWorker), waiting: 0 };
  function drop() {
    started.port.terminate();
    if (worker === started) worker = null;
  }
  started.port.addEventListener('error', drop);
  return started;
}

/**
 * HACK -- Cat21: argon2-browser keeps its module, and also that the module could not be loaded.
 * So after a failed request the next one starts another worker; what waits here may end here.
 */
function retire(failed: PasswordWorker) {
  if (worker === failed) worker = null;
  if (failed.waiting === 0) failed.port.terminate();
}

interface DeriveEncryptionKeyArgs {
  password: string;
  salt: string;
}
/* HACK -- Cat21: one worker answers every request, so each request has an id and takes
   only the answer with it. An error the worker names a request for ends that one, and so
   does the time limit; any other ends all that wait. Upstream:
export async function deriveEncryptionKey(args: DeriveEncryptionKeyArgs): Promise<string> {
  return new Promise(resolve => {
    function handler(e: MessageEvent<string>) {
      return resolve(e.data);
    }
    worker.addEventListener('message', handler);
    worker.postMessage(args);
  });
}
*/
export async function deriveEncryptionKey({
  password,
  salt,
}: DeriveEncryptionKeyArgs): Promise<string> {
  return new Promise((resolve, reject) => {
    worker ??= startWorker();
    const asked = worker;
    const { port } = asked;
    lastId += 1;
    const request: KeyRequest = { id: lastId, password, salt };
    const listening = new AbortController();
    const { signal } = listening;
    let timer = startTimer();

    function startTimer() {
      return setTimeout(
        () => fail('The worker for passwords gave no answer in time'),
        longestSilenceMs
      );
    }
    function stopWaiting() {
      clearTimeout(timer);
      listening.abort();
      asked.waiting -= 1;
    }
    function fail(message: string) {
      stopWaiting();
      retire(asked);
      reject(new Error(message));
    }
    function onAnswer({ data }: MessageEvent<KeyAnswer>) {
      if (data.id !== request.id) {
        clearTimeout(timer);
        timer = startTimer();
        return;
      }
      if ('error' in data) return fail(data.error);
      stopWaiting();
      // A worker no new request goes to is not needed after its last answer.
      if (worker !== asked) retire(asked);
      resolve(data.key);
    }
    function onWorkerError() {
      fail('The worker for passwords ended without an answer');
    }
    port.addEventListener('message', onAnswer, { signal });
    port.addEventListener('error', onWorkerError, { signal });
    port.addEventListener('messageerror', onWorkerError, { signal });
    asked.waiting += 1;
    port.postMessage(request);
  });
}
