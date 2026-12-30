/**
 * @test-kind unit
 * Real:   the logger with the pino of the browser, logger-storage.ts, log-entry.ts, the errors
 *         of axios, zod and ordpool-sdk
 * Faked:  the browser's storage and lock manager
 * Proves: a stored line says why something failed, and nothing that leads to the person
 */
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedLines } from '@tests/unit/stored-log';
import { AxiosError, AxiosHeaders } from 'axios';
import { readFileSync, readdirSync } from 'fs';
import { BroadcastNotSentError, BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { SendRefusedError } from './cat21/send-refusals';
import { logger } from './logger';
import { removeLinesOfAnotherForm } from './logger-storage';
import { ServerRefusedError } from './server-guard';
import { StoredWalletError } from './storage/wallet-of-window';

vi.mock('pino', async () => (await import('@tests/unit/stored-log')).pinoOfTheBrowser());

const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const amount = 51_000;
const txid = 'ab'.repeat(32);
/** Twelve words of the list a Secret Key is made of. */
const phrase = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const psbt = '70736274ff0100520200000001';
const publicKey = '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
/** None of it may stand in the stored log, in whatever a call passes. */
const secrets = [address, String(amount), txid, psbt, publicKey, ...phrase.split(' ')];

let browser: ReturnType<typeof browserStorage>;

function openStorage(logs: unknown[] = []) {
  browser = browserStorage({ local: { logs } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
}

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  openStorage();
});
afterEach(() => vi.unstubAllGlobals());

/** What the storage holds of one call of the logger, without its time. */
async function stored(...args: unknown[]) {
  const before = browser.local.writes.length;
  logger.error('A step failed', ...args);
  await vi.waitFor(() => expect(browser.local.writes.length).toBe(before + 1), {
    interval: 1,
  });
  const [line = []] = storedLines(browser.local.all().logs);
  expect(line.slice(0, 2)).toEqual(['error', 'A step failed']);
  expect(line).toHaveLength(3);
  return line[2];
}

/** `error` with the frames a browser puts under its text. */
function thrownInTheWallet(error: Error) {
  error.stack = [
    `${error.name}: ${error.message}`,
    '    at send (chrome-extension://nbooeiaddbkoiekkahgekialhahgpboe/popup.1a2b.js:12:3456)',
    `    at async https://evil.example/${address}.js:1:1`,
    '    at chrome-extension://nbooeiaddbkoiekkahgekialhahgpboe/chunks/common.js:7:89',
  ].join('\n');
  return error;
}
const ownFrames = ['popup.1a2b.js:12:3456', 'chunks/common.js:7:89'];

/** As some calls pass an error. */
function asText(error: unknown) {
  return String(error);
}

/** The answer `status` to a question about the address. */
function answered(status: number, url = `https://api.ordpool.space/api/address/${address}/utxo`) {
  const config = { url, headers: new AxiosHeaders({ 'X-Asked': address }) };
  return new AxiosError(`Request failed for ${address}`, 'ERR_BAD_REQUEST', config, null, {
    status,
    statusText: '',
    data: { address, value: amount },
    headers: {},
    config,
  });
}
function wrongAnswer() {
  const { error } = z
    .record(z.string(), z.array(z.string()))
    .safeParse({ [address]: amount, [txid]: [amount] });
  return error;
}
const said = `${address} got ${amount} in ${txid}, ${psbt}, ${publicKey}, ${phrase}`;

describe('a line of the stored log', () => {
  it.each<[string, unknown[], object]>([
    [
      'a send whose outcome is unknown',
      [thrownInTheWallet(new BroadcastOutcomeUnknownError(`broadcast HTTP 502: ${said}`))],
      { error: 'BroadcastOutcomeUnknownError', status: 502, stack: ownFrames },
    ],
    [
      'a send that did not go out',
      [new BroadcastNotSentError(30)],
      { error: 'BroadcastNotSentError' },
    ],
    [
      'a transaction the node refused, with the code of ordpool-sdk',
      [
        new Error(`broadcast HTTP 400: min relay fee not met, ${said}`),
        { kind: 'fee-below-relay-minimum' },
      ],
      { error: 'Error', status: 400, kind: 'fee-below-relay-minimum' },
    ],
    [
      'a refusal of the wallet itself',
      [new SendRefusedError('coin-already-spent')],
      { error: 'SendRefusedError', reason: 'coin-already-spent' },
    ],
    [
      'the answer of a server',
      [answered(429)],
      { error: 'AxiosError', status: 429, server: 'https://api.ordpool.space' },
    ],
    [
      'the answer of a server that is not on the list',
      [answered(429, `https://${address}.example/${txid}`)],
      { error: 'AxiosError', status: 429, server: 'other' },
    ],
    [
      'a server the wallet may not ask',
      [new ServerRefusedError(`https://evil.example/${address}`)],
      { error: 'ServerRefusedError', server: 'other' },
    ],
    ...[':', '):', ',', '.', '', '/api/x.', '?q=1'].map((after): [string, unknown[], object] => [
      `a server with "${after}" behind it in the text`,
      [new Error(`Bitcoin API (https://api.ordpool.space${after} HTTP 502`)],
      { error: 'Error', server: 'https://api.ordpool.space', status: 502 },
    ]),
    [
      'a server whose name only begins like ours',
      [new Error('Asked https://api.ordpool.space.evil.example/x: HTTP 502')],
      { error: 'Error', server: 'other', status: 502 },
    ],
    [
      'the text of axios',
      [{ error: 'AxiosError: Request failed with status code 503' }],
      { error: 'AxiosError', status: 503 },
    ],
    [
      'an error with fields that have our names',
      [Object.assign(new Error(said), { outputs: amount, count: 2, kind: 'word', step: 'word' })],
      { error: 'Error' },
    ],
    [
      'a server in the text of an error',
      [new Error(`No transaction counts in https://ord.cat21.space/address/${address}`)],
      { error: 'Error', server: 'https://ord.cat21.space' },
    ],
    [
      'an error as text',
      [{ error: asText(new TypeError(`${said}, HTTP 500`)) }],
      { error: 'TypeError', status: 500 },
    ],
    ...[new StoredWalletError('changed'), { error: asText(new StoredWalletError('changed')) }].map(
      (error): [string, unknown[], object] => [
        `a stored wallet that is another one, as ${error instanceof Error ? 'an error' : 'text'}`,
        [error],
        { error: 'StoredWalletError', reason: 'changed' },
      ]
    ),
    ['the text of an error alone', [said], {}],
    ['an answer in a shape the wallet does not know', [wrongAnswer()], { error: 'ZodError' }],
    [
      'an object of a library with fields of its own',
      [Object.assign(new Error(said), { name: 'TransportStatusError', paidTo: address, amount })],
      { error: 'TransportStatusError' },
    ],
    [
      'the name of a kind that names an address',
      [Object.assign(new Error(said), { name: `${address}Error` })],
      { error: 'Error' },
    ],
    [
      'a socket',
      [`wss://api.ordpool.space/api/v1/ws?track=${address}`, { type: 'error', target: said }],
      { server: 'wss://api.ordpool.space' },
    ],
    ['the words of a server', [{ 'track-addresses-error': said }], {}],
    ['a list', [[address, amount]], {}],
    ['a descriptor of the wallet', [`wpkh([deadbeef/84h/0h/0h]${publicKey}/0/*)`], {}],
    ['a kind as a word', ['RootStateUnreadableError'], { error: 'RootStateUnreadableError' }],
    ['something thrown that is no error', [undefined, null, amount], {}],
    [
      'counts, and not the amounts beside them',
      [{ inputs: 2, outputs: 1, count: 3, fee: amount, addresses: [address] }],
      { inputs: 2, outputs: 1, count: 3 },
    ],
    [
      'the number of an account, and not whose it is',
      [{ fingerprint: 'deadbeef', accountIndex: 4, recursiveActivityIndex: 6 }],
      { accountIndex: 4, recursiveActivityIndex: 6 },
    ],
    [
      'a query',
      [{ query: 'http-cat21-ord-address-cat21s', hash: said, issues: ['invalid_type', 'too_big'] }],
      { query: 'http-cat21-ord-address-cat21s', issues: ['invalid_type', 'too_big'] },
    ],
    [
      'a step',
      [{ step: 'local storage', error: 'QuotaExceededError' }],
      { step: 'local storage', error: 'QuotaExceededError' },
    ],
  ])('keeps of %s only what is named', async (_, args, kept) => {
    const details = await stored(...args);
    expect(details).toMatchObject(kept);
    // The frames of an error thrown here are files of the tests, so none of them is ours.
    expect(Object.keys(details ?? {}).sort()).toEqual(Object.keys(kept).sort());
    const text = JSON.stringify(browser.local.all());
    expect(secrets.filter(secret => text.includes(secret))).toEqual([]);
  });

  const texts = {
    'an address': address,
    'an amount': String(amount),
    'a transaction': txid,
    'a Secret Key': phrase,
    'a Secret Key with hyphens': phrase.replaceAll(' ', '-'),
    'a Secret Key with underscores': phrase.replaceAll(' ', '_'),
    'a Secret Key in one word': phrase.replaceAll(' ', ''),
  };
  const fields = [
    ...['error', 'status', 'server', 'stack', 'step', 'reason', 'kind', 'query', 'issues'],
    ...['method', 'inputs', 'outputs', 'count', 'accountIndex', 'recursiveActivityIndex'],
  ];
  it.each(Object.entries(texts))(
    'has no room for %s, in no field and in no error',
    async (_, text) => {
      const list = text.split(' ');
      for (const field of fields) {
        const kept = { ...(field === 'method' ? { method: 'other' } : {}) };
        expect([field, await stored({ [field]: text })]).toEqual([field, kept]);
        expect([field, await stored({ [field]: list })]).toEqual([field, kept]);
        // The same field on an error.
        const error = Object.assign(new Error(text), { [field]: text });
        expect(await stored(error)).toEqual({ error: 'Error' });
      }
      expect(await stored(text)).toEqual({});
      expect(await stored(...list)).toEqual({});
      const written = JSON.stringify(browser.local.all());
      expect(secrets.filter(secret => written.includes(secret))).toEqual([]);
    }
  );

  it('keeps the names of the queries that are written with a hyphen', async () => {
    const root = join(__dirname, '../../../..');
    function namesIn(folder: string, named: RegExp) {
      return readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
        .filter(file => /\.tsx?$/u.test(file) && !file.includes('.spec.'))
        .flatMap(file =>
          Array.from(readFileSync(join(root, folder, file), 'utf8').matchAll(named), m => m[1])
        );
    }
    const services = namesIn('packages/queries/src', /'([a-z0-9-]+-service--[a-z0-9-]+)'/gu);
    const pages = namesIn(
      'apps/extension/src/app',
      /(?:queryKey: \[\s*|Query = \[?|QueryKeyHead = |replacementDescendantsKey = )'([^']+-[^']+)'/gu
    );
    const cached = namesIn(
      'packages/services/src/infrastructure/cache',
      /^ {2}\| '((?:mempool-api|bitcoin-api|cat21-ord)-[^']+)'/gmu
    ).map(name => `http-${name}`);
    expect([services.length, pages.length, cached.length].every(count => count > 7)).toBe(true);
    for (const query of new Set([...services, ...pages, ...cached]))
      expect(await stored({ query })).toEqual({ query });
  });

  it('has no room for a large number, also as a number', async () => {
    const large = { inputs: 100_001, outputs: -1, count: 0.5, accountIndex: Infinity, status: 999 };
    expect(await stored(large)).toEqual({});
  });

  it('keeps the methods the service worker answers, and calls every other one other', async () => {
    const file = join(__dirname, '../background/messaging/rpc-message-handler.ts');
    const answeredMethods = Array.from(
      readFileSync(file, 'utf8').matchAll(/^registerRpcRequestHandler\(\.\.\.(\w+)Handler\);$/gmu),
      ([, method]) => method
    );
    expect(answeredMethods).toHaveLength(7);
    for (const method of answeredMethods) expect(await stored({ method })).toEqual({ method });
    for (const method of ['pay-alice', 'cat21_mint', 'constructor', address, 7, null])
      expect(await stored({ method })).toEqual({ method: 'other' });
  });
});

describe('the stored lines', () => {
  const time = '2026-12-01T00:00:00.000Z';
  const own = [time, 'error', 'A step failed', { error: 'AxiosError', status: 503 }];
  const bare = [time, 'info', 'Something began', {}];
  const others = {
    'an error with an address': [time, 'error', 'It failed', { type: 'Error', msg: said }],
    'an address beside a known field': [time, 'error', 'It failed', { status: 503, to: address }],
    'an address in a known field': [time, 'error', 'It failed', { error: `Error: ${address}` }],
    'a line without details': [time, 'info', 'Received RPC request signPsbt'],
    'a line with more behind it': [...own, address],
    'a line without a time': ['a line', 'info', 'Something began', {}],
    'a text': said,
    nothing: null,
    'an object': { logs: said },
  };

  it.each(Object.entries(others))(
    'of another form are gone after the next line, and the others stay: %s',
    async (_, line) => {
      openStorage([own, line, bare]);
      expect(await stored({ status: 502 })).toEqual({ status: 502 });
      expect(browser.local.all().logs).toEqual([
        [expect.any(String), 'error', 'A step failed', { status: 502 }],
        own,
        bare,
      ]);
    }
  );

  it('go on after an argument that throws when it is read', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const error = new Error('Not to be read');
    logger.error('A step failed', {
      get step() {
        throw error;
      },
    });
    await vi.waitFor(() =>
      expect(said).toHaveBeenCalledWith('A line of the log was not stored', error)
    );
    said.mockRestore();
    expect(await stored({ status: 502 })).toEqual({ status: 502 });
  });

  it.each<[string, unknown, unknown]>([
    ['all have the form', [own, bare], [own, bare]],
    ['there are none', [], []],
    ['no line was ever stored', undefined, undefined],
  ])('are not written again when looked through and %s', async (_, logs, after) => {
    browser = browserStorage({ local: logs === undefined ? {} : { logs } });
    vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
    await removeLinesOfAnotherForm();
    expect(browser.local.all().logs).toEqual(after);
    expect(browser.local.writes).toEqual([]);
  });

  it('are looked through without losing the one that is written meanwhile', async () => {
    openStorage([Object.values(others)[0], own]);
    // Both have asked for the storage before either has its answer.
    const reads: (() => void)[] = [];
    browser.local.before.set('get', () => new Promise(resolve => reads.push(() => resolve())));
    const looked = removeLinesOfAnotherForm();
    logger.error('A step failed', { status: 502 });
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    browser.local.before.delete('get');
    reads[0]?.();
    await looked;
    await vi.waitFor(() => expect(browser.local.all().logs).toHaveLength(2));
    expect(storedLines(browser.local.all().logs)).toEqual([
      ['error', 'A step failed', { status: 502 }],
      own.slice(1),
    ]);
  });

  it('begin anew when what is stored is no list', async () => {
    browser = browserStorage({ local: { logs: said } });
    vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
    expect(await stored()).toEqual({});
    expect(browser.local.all().logs).toHaveLength(1);
  });

  it('are read back in the form they were written, so a line stays after the next one', async () => {
    await stored(thrownInTheWallet(answered(404)));
    await stored({ method: 'signPsbt', step: 'lists' });
    expect(storedLines(browser.local.all().logs)).toEqual([
      ['error', 'A step failed', { method: 'signPsbt', step: 'lists' }],
      [
        'error',
        'A step failed',
        { error: 'AxiosError', status: 404, server: 'https://api.ordpool.space', stack: ownFrames },
      ],
    ]);
  });
});
