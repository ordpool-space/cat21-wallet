import { createHash } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { vi } from 'vitest';

/**
 * The page's side and the worker's side of the password worker in one process: the real
 * `decryption-worker.ts` behind a `Worker` that hands messages over as a browser does, in
 * order and as copies. A test says when and how each derivation ends, or takes the real
 * argon2-browser.
 */

/** 48 bytes in hex, another one for each password and salt. */
export function keyFor(password: string, salt: string) {
  return createHash('sha384').update(`${password}|${salt}`).digest('hex');
}

interface Derivation {
  password: string;
  salt: string;
  /** Ends it with this key; without one with the right key. */
  end(key?: string): void;
  fail(error: unknown): void;
}
let derivations: Derivation[] = [];
let isHeld = true;

const heldArgon2 = {
  ArgonType: { Argon2id: 2 },
  default: {
    hash: ({ pass, salt }: { pass: string; salt: string }) =>
      new Promise<{ hashHex: string }>((resolve, reject) => {
        const derivation: Derivation = {
          password: pass,
          salt,
          end: (key = keyFor(pass, salt)) => resolve({ hashHex: key }),
          fail: reject,
        };
        derivations.push(derivation);
        if (!isHeld) derivation.end();
      }),
  },
};

/** The derivation at this position, once the worker has begun it. */
export function derivationAt(position: number) {
  function begun() {
    const derivation = derivations.at(position);
    if (!derivation || position >= derivations.length) throw new Error('not begun yet');
    return derivation;
  }
  // More than the second it has by default, for a machine that runs many tests at once.
  return vi.waitFor(begun, { timeout: 30_000 });
}

/** From here on every derivation ends at once with the right key. */
export function answerAtOnce() {
  isHeld = false;
  derivations.forEach(derivation => derivation.end());
}

/**
 * The worker's global scope. An error a listener throws reaches the page's side as an `error`
 * without the request, as in a browser.
 */
class WorkerScope extends EventTarget {
  private readonly askedBy = new Map<number, PageWorker>();
  private receiver: PageWorker | undefined;

  override addEventListener(type: string, listener: (event: Event) => void) {
    super.addEventListener(type, event => {
      try {
        listener(event);
      } catch {
        this.receiver?.dispatchEvent(new Event('error'));
      }
    });
  }
  receive(from: PageWorker, event: Event) {
    this.receiver = from;
    if (event instanceof MessageEvent) this.askedBy.set(event.data.id, from);
    this.dispatchEvent(event);
  }
  postMessage(message: { id: number }) {
    const data = structuredClone(message);
    setImmediate(() => {
      const worker = this.askedBy.get(data.id);
      if (worker && !worker.isTerminated)
        worker.dispatchEvent(new MessageEvent('message', { data }));
    });
  }
}

export class PageWorker extends EventTarget {
  isTerminated = false;
  constructor(private readonly scope: WorkerScope) {
    super();
  }
  /**
   * Node 22 keeps only the last listener with a signal for each target. A garbage collection
   * takes the others out of its sight, and they stay when the signal is aborted. A browser
   * removes every one, so this does too.
   */
  override addEventListener(
    type: string,
    listener: EventListener,
    options?: AddEventListenerOptions
  ) {
    super.addEventListener(type, listener, options);
    options?.signal?.addEventListener('abort', () => this.removeEventListener(type, listener));
  }
  postMessage(message: unknown) {
    const data = structuredClone(message);
    setImmediate(() => {
      if (!this.isTerminated) this.scope.receive(this, new MessageEvent('message', { data }));
    });
  }
  /** What the worker's side gets for a message it cannot read. */
  postUnreadable() {
    this.scope.receive(this, new Event('messageerror'));
  }
  terminate() {
    this.isTerminated = true;
  }
  listenerCounts() {
    return ['message', 'error', 'messageerror'].map(type => getEventListeners(this, type).length);
  }
}

/** Every worker the page starts from here on, the first one started with the page's module. */
export async function loadPasswordWorker(argon2: 'held' | 'real' = 'held') {
  derivations = [];
  isHeld = true;
  vi.resetModules();
  if (argon2 === 'held') vi.doMock('argon2-browser', () => heldArgon2);
  else vi.doUnmock('argon2-browser');
  // argon2-browser looks at the global scope when it is loaded, so it comes first.
  await import('argon2-browser');
  const workers: PageWorker[] = [];
  const scope = new WorkerScope();
  const { self } = globalThis;
  vi.stubGlobal('self', scope);
  await import('@shared/workers/decryption-worker');
  // Only this one: another window that is open keeps its storage meanwhile.
  vi.stubGlobal('self', self);
  // Without `fetch` argon2-browser reads its wasm file from the disk, as Node needs it.
  if (argon2 === 'real') vi.stubGlobal('fetch', undefined);
  function startWorker() {
    const worker = new PageWorker(scope);
    workers.push(worker);
    return worker;
  }
  vi.stubGlobal('Worker', function Worker() {
    return startWorker();
  });
  return {
    workers,
    ...(await import('@shared/crypto/generate-encryption-key')),
    ...(await import('@shared/crypto/mnemonic-encryption')),
  };
}
