import argon2, { ArgonType } from 'argon2-browser';

const context = self as unknown as Worker;

interface GenerateEncryptionKeyArgs {
  password: string;
  salt: string;
}

// HACK -- Cat21: see `stretchKeyPostMessageHandler`.
export interface KeyRequest extends GenerateEncryptionKeyArgs {
  /** Comes back with the answer. */
  id: number;
}
export type KeyAnswer = { id: number; key: string } | { id: number; error: string };

async function generateEncryptionKey({ password, salt }: GenerateEncryptionKeyArgs) {
  const x = performance.now();
  const argonHash = await argon2.hash({
    pass: password,
    salt,
    hashLen: 48,
    time: 44,
    mem: 1024 * 32,
    type: ArgonType.Argon2id,
  });
  const y = performance.now();
  // eslint-disable-next-line no-console
  console.log('Key stretch duration', (y - x) / 1000 + ' seconds');
  return argonHash.hashHex;
}

/** What argon2-browser throws is an object with a message, or no error object at all. */
function messageOf(error: unknown) {
  const isObject = typeof error === 'object' && error !== null;
  return String(isObject && 'message' in error ? error.message : error);
}

/* HACK -- Cat21: the answer names its request, and so does an error. Upstream:
async function stretchKeyPostMessageHandler(e: MessageEvent<GenerateEncryptionKeyArgs>) {
  const hex = await generateEncryptionKey(e.data);
  context.postMessage(hex);
}
*/
async function stretchKeyPostMessageHandler({ data }: MessageEvent<KeyRequest>) {
  function answer(message: KeyAnswer) {
    context.postMessage(message);
  }
  try {
    answer({ id: data.id, key: await generateEncryptionKey(data) });
  } catch (error) {
    answer({ id: data.id, error: messageOf(error) });
  }
}

context.addEventListener('message', stretchKeyPostMessageHandler);
// HACK -- Cat21: a request that cannot be read has no id, so the error goes to the page as one without.
context.addEventListener('messageerror', () => {
  throw new Error('The worker for passwords could not read a request');
});
