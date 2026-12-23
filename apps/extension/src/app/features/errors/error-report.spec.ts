import { describe, expect, it } from 'vitest';

import { buildErrorReport } from './error-report';

const bundleUrl = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/';
const userAgent =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
const head = ['Wallet 6.103.0', 'Browser Chrome 159.0.0.0'];

const frames = [
  `    at readCoins (${bundleUrl}index.js:120:15)`,
  `    at async Object.queryFn (${bundleUrl}149.9e089e0f.chunk.js:7:3)`,
  `    at new Signer (${bundleUrl}242.js:1:2)`,
  `    at ${bundleUrl}index.js:9:10`,
];
const shownFrames = [
  '    at index.js:120:15',
  '    at 149.9e089e0f.chunk.js:7:3',
  '    at 242.js:1:2',
  '    at index.js:9:10',
];

function report(error: unknown, agent = userAgent) {
  return buildErrorReport(error, { version: '6.103.0', userAgent: agent, bundleUrl });
}

/** An error as the engine makes it: the message, then the frames. */
function errorWith(message: string, lines = frames) {
  const error = new Error(message);
  error.stack = [message === '' ? 'Error' : `Error: ${message}`, ...lines].join('\n');
  return error;
}

const address = 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq';
const xpub =
  'xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj';
const txid = 'ab12'.repeat(16);
const phrase = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

describe('the report of an error', () => {
  it('holds the type, the versions and the frames of the build', () => {
    expect(report(errorWith('It broke'))).toBe(['Error', ...head, ...shownFrames].join('\n'));
    expect(report(errorWith(''))).toBe(['Error', ...head, ...shownFrames].join('\n'));
  });

  it.each([
    ['an address', `No coins for ${address}`],
    ['an extended key', `Bad key ${xpub}`],
    ['a transaction', `Missing ${txid}`],
    ['an amount', 'Cannot send 468402609 sats'],
    ['the words of a key', phrase],
    ['several lines', `Failed\n${address}\n${xpub}\n${txid}\n468402609\n${phrase}`],
    ['words shaped like a frame', `Failed\n    at legal winner thank year\n    at ${phrase}`],
    [
      'words shaped like a frame of the build',
      `Failed\n${phrase
        .split(' ')
        .map(word => `    at ${word} (${bundleUrl}index.js:1:1)`)
        .join('\n')}`,
    ],
  ])('leaves out a message with %s', (_, message) => {
    expect(report(errorWith(message))).toBe(['Error', ...head, ...shownFrames].join('\n'));
  });

  it('reads no frame when the stack holds another message', () => {
    const error = errorWith(`Failed\n    at legal (${bundleUrl}index.js:1:1)`);
    error.message = 'Something else';
    expect(report(error)).toBe(['Error', ...head].join('\n'));
  });

  it('reads no frame when the message as it is now is only the start of a line', () => {
    const error = errorWith('Failed for legal winner');
    error.message = 'Failed';
    expect(report(error)).toBe(['Error', ...head].join('\n'));
  });

  it('takes the name from the known ones only', () => {
    for (const name of [phrase, address, 'legal', `TypeError ${phrase}`, 'TypeError\nlegal']) {
      const error = errorWith('It broke');
      error.name = name;
      expect(report(error)).toBe(['Error', ...head, ...shownFrames].join('\n'));
      error.stack = [`${name}: It broke`, ...frames].join('\n');
      expect(report(error)).not.toMatch(/legal|bc1/u);
    }
    expect(report(new TypeError('It broke')).split('\n')[0]).toBe('TypeError');
  });

  it('leaves out the cause', () => {
    const error = new Error('It broke', { cause: new Error(phrase) });
    error.stack = `Error: It broke\n${frames.join('\n')}\nCaused by: Error: ${phrase}`;
    expect(report(error)).toBe(['Error', ...head, ...shownFrames].join('\n'));
  });

  it.each([
    ['words', '    at legal winner thank year'],
    ['words after a place', `    at a (${bundleUrl}index.js:1:1) legal`],
    ['another script', '    at a (https://site.example/index.js:1:1)'],
    [
      'another extension',
      '    at a (chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/index.js:1:1)',
    ],
    ['a file that is not a script of the build', `    at a (${bundleUrl}legal.js:1:1)`],
    ['a query after the file', `    at a (${bundleUrl}index.js?legal:1:1)`],
    ['no column', `    at a (${bundleUrl}index.js:1)`],
    ['native code', '    at Array.map (<anonymous>)'],
    ['no indent', `at a (${bundleUrl}index.js:1:1)`],
  ])('drops a line with %s', (_, line) => {
    expect(report(errorWith('It broke', [line]))).toBe(['Error', ...head].join('\n'));
  });

  it.each([
    `Object.${address}`,
    'Object.site.example',
    'Object.legal [as winner]',
    'legal winner thank year',
    'Object.a (b) c',
  ])('leaves out the name of a function: %s', name => {
    const line = `    at ${name} (${bundleUrl}index.js:1:1)`;
    expect(report(errorWith('It broke', [line]))).toBe(
      ['Error', ...head, '    at index.js:1:1'].join('\n')
    );
  });

  it('says only the versions of what is not an error', () => {
    for (const thrown of [phrase, { message: phrase, stack: phrase }, undefined, null])
      expect(report(thrown)).toBe(['Error', ...head].join('\n'));
  });

  it.each([
    [`${userAgent} Edg/159.0.1.2`, 'Edge 159.0.1.2'],
    [`${userAgent} OPR/120.0.0.0`, 'Opera 120.0.0.0'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox 140.0'],
    [phrase, 'unknown'],
  ])('names the browser of %s', (agent, browser) => {
    expect(report(undefined, agent)).toBe(`Error\nWallet 6.103.0\nBrowser ${browser}`);
  });

  it('reads the stack the engine writes', () => {
    const error = new RangeError(`${phrase}\n    at ${phrase}`);
    const lines = buildErrorReport(error, {
      version: '6.103.0',
      userAgent,
      bundleUrl: '',
    }).split('\n');
    expect(lines).toEqual(['RangeError', ...head]);
    expect(error.stack?.startsWith(`RangeError: ${error.message}\n    at `)).toBe(true);
  });
});
