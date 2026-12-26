/**
 * Import this first in a jsdom spec that signs. The jsdom environment has a
 * `Uint8Array` of its own, and Node's `Buffer` extends another one, so a
 * library that checks `instanceof Uint8Array` refuses Node's bytes. Both are
 * Node's from here on.
 */
const nodeUint8Array: unknown = Reflect.get(Object.getPrototypeOf(Buffer.prototype), 'constructor');
Reflect.set(globalThis, 'Uint8Array', nodeUint8Array);

export {};
