import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The wallet is built, tested and published for Chromium, and the trusted build
 * is the only one that publishes it. `TARGET_BROWSER` picks the browser of a
 * build, and Chromium is what it is without the variable
 * (scripts/generate-manifest.js).
 */
const EXTENSION = path.resolve(__dirname, '../..');
const REPO = path.resolve(EXTENSION, '../..');
const NEEDS_A_LANE =
  'The wallet is built and published for Chromium only: a Firefox release needs a Firefox lane ' +
  'first, which runs the e2e specs in Firefox.';
const TRUSTED_BUILD = 'workflows/extension:trusted-build.yml';
const ONE_RELEASE_BUILD =
  `Only ${TRUSTED_BUILD} makes a release, and nothing uploads to a store. A later upload to the ` +
  'Chrome Web Store changes this test on purpose.';
/** The one workflow that hands an app to a store: apps/mobile, started by hand. */
const MOBILE_RELEASE = 'workflows/mobile:deploy-production.yml';

/** The lines of a workflow without its comments; a command over several lines is one. */
function liveLines(yaml: string): string[] {
  return yaml
    .split('\n')
    .map(line => line.replace(/(^|\s)#.*$/u, ''))
    .join('\n')
    .replace(/\\\n\s*/gu, ' ')
    .split('\n')
    .filter(line => line.trim() !== '');
}

function indentOf(line: string) {
  return line.length - line.trimStart().length;
}

/** The lines below the one at `index` that are indented deeper. */
function blockBelow(lines: string[], index: number): string[] {
  const rest = lines.slice(index + 1);
  const end = rest.findIndex(line => indentOf(line) <= indentOf(lines[index]));
  return end === -1 ? rest : rest.slice(0, end);
}

/** The lines of the job around the line at `index`: the last line before it with two spaces. */
function jobAround(lines: string[], index: number): string[] {
  const start = lines.findLastIndex((line, at) => at <= index && indentOf(line) === 2);
  return start === -1 ? [] : blockBelow(lines, start);
}

/** Every value a job's matrix gives `key`, as a list on one line, below it, or in `include`. */
function matrixValues(job: string[], key: string): string[] {
  const strategy = job.findIndex(line => /^ {4}strategy:\s*$/u.test(line));
  if (strategy === -1) return [];
  const matrix = blockBelow(job, strategy);
  return matrix.flatMap((line, index) => {
    const [, name, value] = /^\s*(?:- )?["']?([\w-]+)["']?:\s*(.*)$/u.exec(line) ?? [];
    if (name !== key) return [];
    const values =
      value === ''
        ? blockBelow(matrix, index).map(item => item.replace(/^\s*- /u, ''))
        : value.replace(/^\[|\]$/gu, '').split(',');
    return values.map(item => item.trim().replace(/^(["'])(.*)\1$/u, '$2'));
  });
}

/** The lines that may set `TARGET_BROWSER` to another browser than Chromium. */
function otherTargets(yaml: string): string[] {
  const lines = liveLines(yaml);
  return lines.filter((line, index) => {
    if (!line.includes('TARGET_BROWSER')) return false;
    if (/^\s*TARGET_BROWSER:\s*(["']?)chromium\1\s*$/u.test(line)) return false;
    const [, key] = /^\s*TARGET_BROWSER:\s*\$\{\{\s*matrix\.([\w-]+)\s*\}\}\s*$/u.exec(line) ?? [];
    if (key === undefined) return true;
    const values = matrixValues(jobAround(lines, index), key);
    return values.length === 0 || values.some(value => value !== 'chromium');
  });
}

/** The lines that make a GitHub release or add a file to one. */
function releaseLines(yaml: string): string[] {
  return liveLines(yaml).filter(line =>
    /\bgh release (create|edit|upload)\b|\bgh api\b.*\/releases\b|\buses:.*(release-please|gh-release|create-release|upload-release|release-action)/iu.test(
      line
    )
  );
}

/** The lines that hand something to Mozilla: its store, or a tool or an action that signs for it. */
const MOZILLA =
  /addons\.mozilla\.org|web-ext-submit|\bweb-ext\b.*\b(sign|submit)\b|\buses:.*(web-ext|firefox|mozilla)/iu;
/** The lines that hand something to another store: Chrome's, Edge's, Apple's or Google's. */
const OTHER_STORES =
  /chrome[-_ ]?web[-_ ]?store|addons\.microsoftedge|edge[-_ ]?addon|\bfastlane\b.*submit|\beas submit\b/iu;

function storeLines(text: string): string[] {
  return liveLines(text).filter(line => MOZILLA.test(line) || OTHER_STORES.test(line));
}

/** What starts a workflow: the keys below `on:`, or what stands beside it. */
function triggersOf(yaml: string): string[] {
  const lines = liveLines(yaml);
  const on = lines.findIndex(line => /^on:/u.test(line));
  if (on === -1) return [];
  const beside = lines[on].slice('on:'.length).trim();
  if (beside !== '') return beside.replace(/^\[|\]$/gu, '').split(/\s*,\s*/u);
  return blockBelow(lines, on)
    .filter(line => indentOf(line) === 2)
    .map(line => line.trim().replace(/^- /u, '').replace(/:.*$/u, ''));
}

/** Every workflow and every action of the repo, by its path below .github. */
const workflows = readdirSync(path.join(REPO, '.github'), { recursive: true, encoding: 'utf8' })
  .filter(name => /^(workflows|actions)\/.*\.ya?ml$/u.test(name))
  .map(name => ({ name, yaml: readFileSync(path.join(REPO, '.github', name), 'utf8') }));

describe('the browser the extension is built for', () => {
  it('is Chromium in every job', () => {
    const found = workflows.flatMap(({ name, yaml }) =>
      otherTargets(yaml).map(line => `${name}: ${line.trim()}`)
    );
    expect(found, NEEDS_A_LANE).toEqual([]);
  });

  it('is named in the build of the trusted ZIP itself', () => {
    const trusted = workflows.find(({ name }) => name === TRUSTED_BUILD);
    const lines = liveLines(trusted?.yaml ?? '');
    const step = blockBelow(
      lines,
      lines.findIndex(line => line === '      - name: build-extension-production')
    );
    expect(step).toContain('        run: pnpm build:extension');
    expect(step, NEEDS_A_LANE).toContain('          TARGET_BROWSER: chromium');
  });

  it('is set by no script of a package.json', () => {
    for (const directory of [REPO, EXTENSION]) {
      const { scripts } = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
      expect(Object.keys(scripts)).not.toEqual([]);
      expect(JSON.stringify(scripts), NEEDS_A_LANE).not.toMatch(/TARGET_BROWSER|web-ext/u);
    }
  });
});

describe('the build that publishes', () => {
  it('is the trusted build alone', () => {
    const found = workflows.filter(({ yaml }) => releaseLines(yaml).length > 0);
    expect(
      found.map(({ name }) => name),
      ONE_RELEASE_BUILD
    ).toEqual([TRUSTED_BUILD]);
  });

  it('uploads to no store, and only apps/mobile does', () => {
    const found = workflows.filter(({ yaml }) => storeLines(yaml).length > 0);
    expect(
      found.map(({ name }) => name),
      `${ONE_RELEASE_BUILD} ${NEEDS_A_LANE}`
    ).toEqual([MOBILE_RELEASE]);
  });

  it('has no script that uploads to a store', () => {
    const folder = path.join(EXTENSION, 'scripts');
    const scripts = readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter(name =>
      /\.(sh|[cm]?[jt]s)$/u.test(name)
    );
    expect(scripts).toContain('generate-manifest.js');
    const found = scripts.filter(name =>
      /chromewebstore\.googleapis\.com|googleapis\.com\/(auth|upload)\/chromewebstore|addons\.mozilla\.org\/api|\bweb-ext\b/u.test(
        readFileSync(path.join(folder, name), 'utf8')
      )
    );
    expect(found, ONE_RELEASE_BUILD).toEqual([]);
  });

  it('of apps/mobile starts by hand only', () => {
    const mobile = workflows.find(({ name }) => name === MOBILE_RELEASE);
    expect(mobile, `${MOBILE_RELEASE} is gone, so its exception goes too`).toBeDefined();
    expect(triggersOf(mobile?.yaml ?? '')).toEqual(['workflow_dispatch']);
  });
});

describe('how a workflow is read', () => {
  function job(matrix: string, target = '${{ matrix.target }}') {
    return [
      'jobs:',
      '  before:',
      '    strategy:',
      '      matrix:',
      '        target: [chromium]',
      '  build:',
      '    strategy:',
      '      matrix:',
      ...matrix.split('\n').map(line => `        ${line}`),
      '    steps:',
      '      - env:',
      `          TARGET_BROWSER: ${target}`,
    ].join('\n');
  }

  it.each([
    ['a list on one line', 'target: [chromium]'],
    ['a list below', 'target:\n  - chromium'],
    ['quotes', `target: ["chromium", 'chromium']`],
    ['a comment', 'target: [chromium] # firefox'],
    ['an include', 'include:\n  - target: chromium'],
  ])('Chromium from a matrix is right: %s', (_name, matrix) => {
    expect(otherTargets(job(matrix))).toEqual([]);
  });

  it.each([
    ['a list on one line', 'target: [chromium, firefox]'],
    ['a list below', 'target:\n  - chromium\n  - firefox'],
    ['an include', 'target: [chromium]\ninclude:\n  - target: firefox'],
    ['a value of the run', 'target: ${{ fromJSON(inputs.targets) }}'],
    ['no such key', 'system: [chromium]'],
  ])('another value from a matrix is found: %s', (_name, matrix) => {
    expect(otherTargets(job(matrix))).toHaveLength(1);
  });

  it.each(['firefox', '"firefox"', '${{ inputs.browser }}', "''"])(
    'another value set by itself is found: %s',
    target => {
      expect(otherTargets(job('target: [chromium]', target))).toHaveLength(1);
    }
  );

  it.each([
    'run: TARGET_BROWSER=firefox pnpm build',
    'run: echo "TARGET_BROWSER=firefox" >> "$GITHUB_ENV"',
  ])('a value set in a command is found: %s', line => {
    expect(otherTargets(line)).toEqual([line]);
  });

  it.each([
    'run: pnpm web-ext sign --channel listed',
    'run: pnpm web-ext \\\n  submit',
    'run: pnpm web-ext-submit',
    'run: curl https://addons.mozilla.org/api/v5/addons/',
    'uses: kewisch/action-web-ext@0000000000000000000000000000000000000000',
    'run: sh ./scripts/chrome-webstore/publish.sh',
    'run: curl https://www.googleapis.com/upload/chromewebstore/v1.1/items',
    'run: bundle exec fastlane ios sign_and_submit_ios',
  ])('an upload to a store is found: %s', yaml => {
    expect(storeLines(yaml)).toHaveLength(1);
  });

  it.each([
    'run: gh release create "$tag"',
    'run: gh release upload "$TAG" wallet.zip --clobber',
    'run: gh api repos/ordpool-space/cat21-wallet/releases -f tag_name=v1',
    'uses: googleapis/release-please-action@0000000000000000000000000000000000000000',
    'uses: softprops/action-gh-release@0000000000000000000000000000000000000000',
  ])('a release is found: %s', yaml => {
    expect(releaseLines(yaml)).toHaveLength(1);
  });

  it('a comment and a look at a release are neither', () => {
    expect(storeLines('  #   run: pnpm web-ext sign')).toEqual([]);
    expect(releaseLines('  # gh release create\nrun: gh release view "$tag"')).toEqual([]);
  });

  it.each([
    ['on: workflow_dispatch', ['workflow_dispatch']],
    ['on: [push, workflow_dispatch]', ['push', 'workflow_dispatch']],
    [
      'on:\n  workflow_dispatch:\n    inputs:\n      platform:\n  push:\n    branches: [main]\njobs:',
      ['workflow_dispatch', 'push'],
    ],
  ])('what starts it is read: %s', (yaml, triggers) => {
    expect(triggersOf(yaml)).toEqual(triggers);
  });
});
