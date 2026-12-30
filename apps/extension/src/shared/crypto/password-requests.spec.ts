import { encryptMnemonic as encryptWith } from '@stacks/encryption';
import {
  answerAtOnce,
  derivationAt,
  keyFor,
  loadPasswordWorker,
} from '@tests/unit/password-worker';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * @test-kind integration
 * Real:   the page's side, the worker's side, the encryption of the Secret Key
 * Faked:  argon2-browser, so that a test says when a derivation ends; the browser's `Worker`
 * Proves: each request gets its own answer, and what is stored opens with its password
 */

// A published test vector of BIP39: no wallet anyone uses.
const secretKey = `${'abandon '.repeat(11)}about`;
const password = 'a pässword 21';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function outcomes(...calls: Promise<unknown>[]) {
  return (await Promise.allSettled(calls)).map(call =>
    call.status === 'fulfilled' ? call.value : `ended: ${call.reason.message}`
  );
}

describe('a request for the key of a password', () => {
  it.each([
    ['in their order', [0, 1]],
    ['the other way round', [1, 0]],
  ])('gets its own answer when two overlap and end %s', async (_, order) => {
    const { deriveEncryptionKey } = await loadPasswordWorker();
    const both = outcomes(
      deriveEncryptionKey({ password, salt: 'one' }),
      deriveEncryptionKey({ password, salt: 'two' })
    );
    await derivationAt(1);
    for (const position of order) {
      (await derivationAt(position)).end();
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(await both).toEqual([keyFor(password, 'one'), keyFor(password, 'two')]);
  });

  it.each([
    ['first', 0],
    ['second', 1],
  ])('ends with the error of its own derivation: the %s of two', async (_, failing) => {
    const { deriveEncryptionKey } = await loadPasswordWorker();
    const salts = ['one', 'two'];
    const both = outcomes(...salts.map(salt => deriveEncryptionKey({ password, salt })));
    await derivationAt(1);
    (await derivationAt(failing)).fail({ message: 'Memory allocation error', code: -22 });
    await new Promise(resolve => setImmediate(resolve));
    (await derivationAt(1 - failing)).end();
    expect(await both).toEqual(
      salts.map((salt, position) =>
        position === failing ? 'ended: Memory allocation error' : keyFor(password, salt)
      )
    );
  });

  it.each(['error', 'messageerror'])(
    'ends with every other one when an %s of the worker names none, and the next is answered',
    async type => {
      const { deriveEncryptionKey, workers } = await loadPasswordWorker();
      const both = outcomes(
        deriveEncryptionKey({ password, salt: 'one' }),
        deriveEncryptionKey({ password, salt: 'two' })
      );
      await derivationAt(1);
      workers[0].dispatchEvent(new Event(type));
      const ended = 'ended: The worker for passwords ended without an answer';
      expect(await both).toEqual([ended, ended]);
      expect(workers[0].isTerminated).toBe(true);

      const next = deriveEncryptionKey({ password, salt: 'three' });
      (await derivationAt(2)).end();
      expect(await next).toBe(keyFor(password, 'three'));
      expect(workers).toHaveLength(2);
    }
  );

  it('is answered by another worker when the first one did not load', async () => {
    const { deriveEncryptionKey, workers } = await loadPasswordWorker();
    workers[0].dispatchEvent(new Event('error'));
    answerAtOnce();
    expect(await deriveEncryptionKey({ password, salt: 'one' })).toBe(keyFor(password, 'one'));
    expect(workers).toHaveLength(2);
  });

  it('leaves no listener, whether it got a key, an error or neither', async () => {
    const { deriveEncryptionKey, workers } = await loadPasswordWorker();
    const [worker] = workers;
    const before = worker.listenerCounts();
    const [answered, failed] = ['one', 'two'].map(salt =>
      outcomes(deriveEncryptionKey({ password, salt }))
    );
    expect(worker.listenerCounts()).toEqual(before.map(count => count + 2));
    (await derivationAt(0)).end();
    await answered;
    expect(worker.listenerCounts()).toEqual(before.map(count => count + 1));
    (await derivationAt(1)).fail('no memory');
    expect(await failed).toEqual(['ended: no memory']);
    expect(worker.listenerCounts()).toEqual(before);
    const left = outcomes(deriveEncryptionKey({ password, salt: 'three' }));
    const next = workers[1];
    next.dispatchEvent(new Event('error'));
    await left;
    expect(next.listenerCounts()).toEqual(before);
  });

  it('leaves no listener either when memory is cleaned up while it waits', async () => {
    const { deriveEncryptionKey, workers } = await loadPasswordWorker();
    const before = workers[0].listenerCounts();
    const both = outcomes(...['one', 'two'].map(salt => deriveEncryptionKey({ password, salt })));
    await derivationAt(1);
    setFlagsFromString('--expose-gc');
    runInNewContext('gc()');
    answerAtOnce();
    expect(await both).toEqual(['one', 'two'].map(salt => keyFor(password, salt)));
    expect(workers[0].listenerCounts()).toEqual(before);
  });

  it('goes to another worker after a failed one, and what waits at the first still ends', async () => {
    const { deriveEncryptionKey, workers } = await loadPasswordWorker();
    const [failed, waiting] = ['one', 'two'].map(salt =>
      outcomes(deriveEncryptionKey({ password, salt }))
    );
    await derivationAt(1);
    (await derivationAt(0)).fail(new Error('no memory'));
    expect(await failed).toEqual(['ended: no memory']);

    const next = outcomes(deriveEncryptionKey({ password, salt: 'three' }));
    expect(workers.map(worker => worker.isTerminated)).toEqual([false, false]);
    (await derivationAt(2)).end();
    expect(await next).toEqual([keyFor(password, 'three')]);
    (await derivationAt(1)).end();
    expect(await waiting).toEqual([keyFor(password, 'two')]);
    expect(workers.map(worker => worker.isTerminated)).toEqual([true, false]);
  });

  it('stays with the worker in use when the one before fails a second time', async () => {
    const { deriveEncryptionKey, workers } = await loadPasswordWorker();
    const [first, second] = ['one', 'two'].map(salt =>
      outcomes(deriveEncryptionKey({ password, salt }))
    );
    await derivationAt(1);
    (await derivationAt(0)).fail('no memory');
    await first;
    const third = outcomes(deriveEncryptionKey({ password, salt: 'three' }));
    (await derivationAt(1)).fail('no memory');
    expect(await second).toEqual(['ended: no memory']);
    answerAtOnce();
    expect(await outcomes(deriveEncryptionKey({ password, salt: 'four' }))).toEqual([
      keyFor(password, 'four'),
    ]);
    expect(await third).toEqual([keyFor(password, 'three')]);
    expect(workers).toHaveLength(2);
  });

  it('is answered by the worker in use when one that was dropped has another error', async () => {
    const { deriveEncryptionKey, workers } = await loadPasswordWorker();
    const dropped = outcomes(deriveEncryptionKey({ password, salt: 'one' }));
    workers[0].dispatchEvent(new Event('error'));
    await dropped;
    answerAtOnce();
    await deriveEncryptionKey({ password, salt: 'two' });
    workers[0].dispatchEvent(new Event('error'));
    expect(await deriveEncryptionKey({ password, salt: 'three' })).toBe(keyFor(password, 'three'));
    expect(workers).toHaveLength(2);
  });

  it('ends when the worker cannot read it, and the next is answered', async () => {
    const { deriveEncryptionKey, workers } = await loadPasswordWorker();
    const unread = outcomes(deriveEncryptionKey({ password, salt: 'one' }));
    workers[0].postUnreadable();
    expect(await unread).toEqual(['ended: The worker for passwords ended without an answer']);
    answerAtOnce();
    expect(await deriveEncryptionKey({ password, salt: 'two' })).toBe(keyFor(password, 'two'));
  });
});

describe('a worker that says nothing', () => {
  const inTime = 59_000;
  async function begin() {
    const page = await loadPasswordWorker();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    return page;
  }

  it('ends the request after a minute, and the next one goes to another worker', async () => {
    const { deriveEncryptionKey, workers } = await begin();
    const ended = vi.fn();
    const silent = outcomes(deriveEncryptionKey({ password, salt: 'one' })).then(ended);
    await vi.advanceTimersByTimeAsync(inTime);
    expect(ended.mock.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    await silent;
    expect(ended.mock.calls).toEqual([
      [['ended: The worker for passwords gave no answer in time']],
    ]);
    expect(workers[0].isTerminated).toBe(true);

    answerAtOnce();
    expect(await deriveEncryptionKey({ password, salt: 'two' })).toBe(keyFor(password, 'two'));
    expect(workers).toHaveLength(2);
  });

  it('is one that answers no other request either: each answer starts the minute anew', async () => {
    const { deriveEncryptionKey, workers } = await begin();
    const all = outcomes(
      ...['one', 'two', 'three'].map(salt => deriveEncryptionKey({ password, salt }))
    );
    for (const position of [0, 1, 2]) {
      const derivation = await derivationAt(position);
      await vi.advanceTimersByTimeAsync(50_000);
      derivation.end();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(await all).toEqual(['one', 'two', 'three'].map(salt => keyFor(password, salt)));
    expect(workers).toHaveLength(1);
  });

  it('leaves no timer behind once the key is there', async () => {
    const { deriveEncryptionKey } = await begin();
    answerAtOnce();
    await deriveEncryptionKey({ password, salt: 'one' });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('an encrypted Secret Key', () => {
  it('opens with its password when two are made at the same time', async () => {
    const { decryptMnemonic, encryptMnemonic } = await loadPasswordWorker();
    const both = Promise.all([1, 2].map(() => encryptMnemonic({ secretKey, password })));
    // The later one first.
    await derivationAt(1);
    (await derivationAt(1)).end();
    answerAtOnce();
    const made = await both;
    expect(new Set(made.map(({ salt }) => salt)).size).toBe(2);
    for (const { salt, encryptedSecretKey, encryptionKey } of made) {
      expect(await decryptMnemonic({ password, salt, encryptedSecretKey })).toMatchObject({
        secretKey,
        encryptionKey,
      });
    }
  });

  it.each([
    ['first', 0],
    ['second', 1],
  ])('is given out only if it opens again: another key at the %s derivation', async (_, at) => {
    const { encryptMnemonic } = await loadPasswordWorker();
    const call = outcomes(encryptMnemonic({ secretKey, password }));
    for (const position of [0, 1]) {
      const derivation = await derivationAt(position);
      derivation.end(position === at ? keyFor(password, 'another salt') : undefined);
    }
    expect(await call).toEqual(['ended: The encrypted Secret Key did not open again']);
    const [first, second] = [await derivationAt(0), await derivationAt(1)];
    expect(second).toMatchObject({ password, salt: first.salt });
  });
});

describe('a stored Secret Key of a length the wallet writes', () => {
  // The test vectors of BIP39 with an entropy of zeros: no wallets anyone uses.
  it.each([
    [12, 'about', 80],
    [15, 'address', 80],
    [18, 'agent', 80],
    [21, 'admit', 80],
    [24, 'art', 96],
  ])('opens with %i words', async (words, last, bytes) => {
    const { decryptMnemonic, encryptMnemonic } = await loadPasswordWorker();
    answerAtOnce();
    const phrase = `${'abandon '.repeat(words - 1)}${last}`;
    const { salt, encryptedSecretKey } = await encryptMnemonic({ secretKey: phrase, password });
    expect(encryptedSecretKey).toHaveLength(bytes * 2);
    expect(await decryptMnemonic({ password, salt, encryptedSecretKey })).toMatchObject({
      secretKey: phrase,
    });
  });
});

describe('a stored Secret Key without a salt', () => {
  async function storedWithoutSalt() {
    return Buffer.from(await encryptWith(secretKey, password)).toString('hex');
  }

  it('is encrypted anew, and that opens with the same password', async () => {
    const { decryptMnemonic } = await loadPasswordWorker();
    answerAtOnce();
    const { salt, encryptedSecretKey } = await decryptMnemonic({
      password,
      encryptedSecretKey: await storedWithoutSalt(),
    });
    expect(salt).toMatch(/^[0-9a-f]{32}$/u);
    expect(await decryptMnemonic({ password, salt, encryptedSecretKey })).toMatchObject({
      secretKey,
      encryptionKey: keyFor(password, salt),
    });
  });

  it('is not given out anew when that does not open again', async () => {
    const { decryptMnemonic } = await loadPasswordWorker();
    const call = outcomes(
      decryptMnemonic({ password, encryptedSecretKey: await storedWithoutSalt() })
    );
    (await derivationAt(0)).end(keyFor(password, 'another salt'));
    (await derivationAt(1)).end();
    expect(await call).toEqual(['ended: The encrypted Secret Key did not open again']);
  });
});
