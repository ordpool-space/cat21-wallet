import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checkBuiltExtension, manifestProblems } from '../../scripts/check-built-extension.js';
import { finishedManifest } from '../../scripts/generate-manifest.js';
import { miscountedExceptions } from '../../scripts/leathers-name-in-build.js';

/**
 * The check the release workflows run on the folder the zip is packed from,
 * against small folders of the same form.
 */
let folder: string;

function write(file: string, text = '') {
  const target = path.join(folder, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

function read(file: string) {
  return fs.readFileSync(new URL(file, import.meta.url), 'utf8');
}

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'built-extension-'));
  for (const page of ['action-popup.html', 'index.html', 'popup.html']) write(page);
  write('background.js');
  write('licenses/cat21-wallet.txt', read('../../../../LICENSE'));
  write('licenses/fira-code.txt', read('../../public/licenses/fira-code.txt'));
  write('assets/icons/icon.png');
  write(
    'manifest.json',
    JSON.stringify({
      action: { default_popup: 'action-popup.html', default_icon: 'assets/icons/icon.png' },
      background: { service_worker: 'background.js' },
      host_permissions: ['https://ordpool.space/*'],
    })
  );
});
afterEach(() => fs.rmSync(folder, { recursive: true }));

it('takes a complete build', () => {
  expect(checkBuiltExtension(folder)).toEqual([]);
});

it.each([
  ['debug.html', '', 'debug.html belongs to the test builds'],
  ['debug.js', '', 'debug.js belongs to the test builds'],
  ['index.js', "open('debug.html')", 'index.js names debug.html'],
  ['index.js', 'window.debug = debug;', 'index.js names window.debug ='],
  ['index.js.map', 'keepNotificationsOff() {', 'index.js.map names keepNotificationsOff'],
  ['a/b.js.map', '.decrypt-mnemonic-form', 'a/b.js.map names decrypt-mnemonic-form'],
])('refuses what the test builds alone have: %s', (file, text, problem) => {
  write(file, text);
  expect(checkBuiltExtension(folder)).toContain(problem);
});

it.each([
  ['a text of a package', 'a.js', 'const title = "Welcome to Leather";', 'Welcome to Leather'],
  ['capitals', 'a.js', 'const title = `LEATHER ${version}`;', 'LEATHER'],
  ['the bare name on a screen', 'a.js', 'jsx("p", { children: "Leather" });', 'children: Leather'],
  ['a page of Leather', 'a.js', 'open("https://leather.io/blog");', 'https://leather.io/blog'],
  ['the page', 'popup.html', '<title>Leather</title>', '<title>Leather</title>'],
  ['a style sheet', 'a.css', 'p::after { content: "Leather" }', 'p::after { content: "Leather" }'],
  [
    'a word a style sheet shows',
    'a.css',
    '.leather-p_1::after { content: "leather-wallet" }',
    '.p_1::after { content: "leather-wallet" }',
  ],
])('refuses the name of Leather in %s', (_place, file, text, named) => {
  write(file, text);
  expect(checkBuiltExtension(folder)).toEqual([`${file} names Leather: ${named}`]);
});

it('refuses the name of Leather in a style sheet a script carries and in the manifest', () => {
  write('a.js', `css('.leather-p_1 { color: red } .leather-m_1::after { content: "Leather" }');`);
  const manifest = path.join(folder, 'manifest.json');
  const built: unknown = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  fs.writeFileSync(manifest, JSON.stringify(Object.assign({ description: 'Leather' }, built)));
  write('assets/leather-logo.svg');
  expect(checkBuiltExtension(folder).sort()).toEqual([
    expect.stringMatching(/^a\.js names Leather: .*content: "Leather"/u),
    'assets/leather-logo.svg is a file of Leather by its name',
    expect.stringMatching(/^manifest\.json names Leather: \{"description":"Leather"/u),
  ]);
});

it('takes class names of the style sheet and the listed texts', () => {
  write(
    'a.js',
    'el.className = "leather-p_1 md:leather-m_2"; el.style = "var(--leather-sizes-md)";'
  );
  write('b.js', "id = 'LeatherProvider'; headers = { 'X-Partner': 'Leather' };");
  write(
    'c.css',
    String.raw`.leather-p_1 { color: var(--leather-colors-red) } .\[a\=\"b\"\]\:leather-p_1 { top: 0 }`
  );
  expect(checkBuiltExtension(folder)).toEqual([]);
});

it('counts how often each part of the build says a listed text', () => {
  const inpage = /^LeatherProvider is listed 1 times for inpage, found (\d)$/u;
  function foundInInpage() {
    return miscountedExceptions(folder).flatMap(line => inpage.exec(line)?.[1] ?? []);
  }
  expect(foundInInpage()).toEqual(['0']);
  write('inpage.js', "id = 'LeatherProvider';");
  expect(foundInInpage()).toEqual([]);
  write('inpage.js', "id = 'LeatherProvider'; title = 'LeatherProvider';");
  expect(foundInInpage()).toEqual(['2']);
});

it('counts the scripts of the pages as one, however they are split', () => {
  function countedForPages() {
    return miscountedExceptions(folder).filter(line => line.startsWith('Leather Lounge '));
  }
  write('index.js', "title = 'Leather Lounge';");
  expect(countedForPages()).toEqual([]);
  write('12.chunk.js', "title = 'Leather Lounge';");
  expect(countedForPages()).toEqual(['Leather Lounge is listed 1 times for pages, found 2']);
});

it.each([
  [
    'a.css',
    "p { font-family: 'Example Sans', sans-serif }",
    'a.css asks for a font that is not on the list: Example Sans',
  ],
  [
    'a.css',
    'p { font-family: sans-serif, Example }',
    'a.css asks for a font that is not on the list: Example',
  ],
  [
    'index.js',
    String.raw`css("p { font-family: system-ui, \"Example Sans\" }")`,
    'index.js asks for a font that is not on the list: Example Sans',
  ],
  [
    'index.js',
    'style = { fontFamily: "Example Sans" }',
    'index.js asks for a font that is not on the list: Example Sans',
  ],
  [
    'index.js',
    '<text font-family="Example Sans, Arial">',
    'index.js asks for a font that is not on the list: Example Sans',
  ],
  [
    'a.css',
    ':root{--font-text:Example,Arial}',
    'a.css asks for a font that is not on the list: Example',
  ],
  [
    'index.js.map',
    "fontFamily: 'Example Sans'",
    'index.js.map asks for a font that is not on the list: Example Sans',
  ],
  [
    'a.css',
    'p{font-family:var(--x), Example}',
    'a.css asks for a font that is not on the list: Example',
  ],
  [
    'a.css',
    'p{font-family:var(--x, Example),sans-serif}',
    'a.css asks for a font that is not on the list: Example',
  ],
  [
    'a.css',
    'p { font: 700 12px Example }',
    'a.css asks for a font that is not on the list: Example',
  ],
  [
    'a.css',
    "p{font:italic 1rem/1.5 'Example Sans',Arial}",
    'a.css asks for a font that is not on the list: Example Sans',
  ],
  [
    'index.js',
    'context.font = "12px Example"',
    'index.js asks for a font that is not on the list: Example',
  ],
  ['a/regular.woff2', '', 'a/regular.woff2 is not the font of the build'],
  ['a/other.otf', '', 'a/other.otf is not the font of the build'],
])('refuses a font other than Fira Code: %s', (file, text, problem) => {
  write(file, text);
  expect(checkBuiltExtension(folder)).toEqual([problem]);
});

it('takes the files of Fira Code', () => {
  write('assets/fonts/fira-code/FiraCode-Retina.woff2');
  expect(checkBuiltExtension(folder)).toEqual([]);
});

it('refuses a page that is not one of the wallet', () => {
  write('other.html');
  expect(checkBuiltExtension(folder)).toEqual([
    'The pages are action-popup.html, index.html, other.html, popup.html, not action-popup.html, index.html, popup.html',
  ]);
});

it.each(['background.js', 'assets/icons/icon.png'])('misses %s of the manifest', file => {
  fs.rmSync(path.join(folder, file));
  expect(checkBuiltExtension(folder)).toEqual([
    `The manifest names ${file}, which is not in the build`,
  ]);
});

it.each(['licenses/cat21-wallet.txt', 'licenses/fira-code.txt'])('misses %s', file => {
  write(file, 'another text');
  expect(checkBuiltExtension(folder)).toEqual([`${file} is not the licence text`]);
  fs.rmSync(path.join(folder, file));
  expect(checkBuiltExtension(folder)).toEqual([`${file} is not the licence text`]);
});

it('misses the manifest', () => {
  fs.rmSync(path.join(folder, 'manifest.json'));
  expect(checkBuiltExtension(folder)).toEqual(['The manifest is missing']);
});

it('refuses a folder that is not there', () => {
  const missing = path.join(folder, 'missing');
  expect(checkBuiltExtension(missing)).toEqual([`There is no build at ${missing}`]);
});

const script = fileURLToPath(new URL('../../scripts/check-built-extension.js', import.meta.url));

it.each([
  ['its own path', () => script],
  [
    'a linked path',
    () => {
      const link = path.join(folder, 'linked');
      fs.symlinkSync(path.dirname(script), link);
      return path.join(link, path.basename(script));
    },
  ],
])('checks when it is started through %s', (_, startedAs) => {
  const started = startedAs();
  function run(checked: string) {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [started, 'chromium-production', checked],
      { encoding: 'utf8' }
    );
    return { status, said: stdout + stderr };
  }
  const missing = path.join(folder, 'missing');
  expect(run(missing)).toEqual({
    status: 1,
    said: expect.stringContaining(`There is no build at ${missing}`),
  });
  fs.rmSync(path.join(folder, 'background.js'));
  expect(run(folder)).toEqual({
    status: 1,
    said: expect.stringMatching(
      /The manifest names background\.js, which is not in the build[^]* is listed \d+ times for /u
    ),
  });
});

describe('the manifest of the build', () => {
  const builds = Object.entries({
    'chromium-production': { browser: 'chromium', environment: 'production', isPreview: false },
    'chromium-preview': { browser: 'chromium', environment: 'production', isPreview: true },
    'chromium-development': { browser: 'chromium', environment: 'development', isPreview: false },
    'firefox-production': { browser: 'firefox', environment: 'production', isPreview: false },
    'firefox-preview': { browser: 'firefox', environment: 'production', isPreview: true },
    'firefox-development': { browser: 'firefox', environment: 'development', isPreview: false },
  });

  it.each(builds)('is taken as the generator gives it for %s, and for no other', (name, build) => {
    write('manifest.json', JSON.stringify(finishedManifest('6.1.0', build), null, 2));
    expect(
      builds.map(([other]) => other).filter(o => manifestProblems(folder, o).length === 0)
    ).toEqual([name]);
    expect(manifestProblems(folder, name)).toEqual([]);
  });

  it.each([undefined, '', 'chromium', 'production', 'toString'])(
    'is not taken when the expected build is not named: %s',
    name => {
      write('manifest.json', JSON.stringify(finishedManifest('6.1.0', builds[0][1])));
      expect(manifestProblems(folder, name)).toEqual([
        `Name the build that is expected: ${builds.map(([build]) => build).join(', ')}`,
      ]);
    }
  );

  it('is part of the check that runs', () => {
    write('manifest.json', JSON.stringify(finishedManifest('6.1.0', builds[0][1])));
    function said(...args: string[]) {
      const { status, stderr } = spawnSync(process.execPath, [script, ...args], {
        cwd: folder,
        encoding: 'utf8',
      });
      expect(status).toBe(1);
      return stderr.split('\n').filter(line => /^The manifest is not|^Name the build/u.test(line));
    }
    expect(said('chromium-production', folder)).toEqual([]);
    expect(said('firefox-production', folder)).toEqual([
      'The manifest is not the one generate-manifest.js gives for firefox-production',
    ]);
    expect(said()).toEqual([expect.stringMatching(/^Name the build that is expected: /u)]);
  });

  it.each([
    ['publish-extensions', 'chromium-production'],
    ['trusted-build', 'chromium-production'],
    ['pr-build', '"${TARGET_BROWSER}-development"'],
  ])('is checked by %s for its own build', (workflow, named) => {
    const calls = read(`../../../../.github/workflows/extension:${workflow}.yml`)
      .split('\n')
      .filter(line => line.includes('check:built'));
    expect(calls.map(line => line.trim())).toEqual([
      `run: pnpm --filter @leather.io/extension run check:built ${named}`,
    ]);
  });

  it.each([
    ['one more host', { host_permissions: ['https://node.example.org/*'] }],
    ['another policy', { content_security_policy: { extension_pages: "default-src 'self'" } }],
    ['one more field', { sandbox: { pages: ['index.html'] } }],
    ['no version', { version: undefined }],
  ])('is refused with %s', (_change, change) => {
    for (const [name, build] of builds) {
      write('manifest.json', JSON.stringify({ ...finishedManifest('6.1.0', build), ...change }));
      expect(manifestProblems(folder, name)).toEqual([
        `The manifest is not the one generate-manifest.js gives for ${name}`,
      ]);
    }
  });
});
