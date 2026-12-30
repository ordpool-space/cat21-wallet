import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { releaseProblems } from '../../scripts/check-release.js';
import { finishedManifest } from '../../scripts/generate-manifest.js';
import {
  extensionIdOf,
  identityProblems,
  releaseBuild,
  releaseIdentity,
  releaseKeyOf,
} from '../../scripts/release-identity.js';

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

/** A key as a release has one, made for this run alone. */
function someKey() {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
}

describe('a tag', () => {
  function steps() {
    const trusted = workflows.find(({ name }) => name === TRUSTED_BUILD);
    const lines = liveLines(trusted?.yaml ?? '');
    return lines.flatMap((line, index) => {
      const [, name] = /^ {6}- name: (.+)$/u.exec(line) ?? [];
      return name === undefined ? [] : [{ name, text: blockBelow(lines, index).join('\n') }];
    });
  }
  const pushedTag = "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/cat21-v')";
  const forTagsOnly = `if: ${pushedTag}`;
  const readsReleases =
    'tags=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases" --jq \'.[].tag_name\')';

  it('makes a draft alone, and replaces no file of a release', () => {
    const made = steps().filter(({ text }) =>
      releaseLines(text).some(line => line.trim() !== readsReleases)
    );
    expect(made.map(({ name }) => name)).toEqual(['draft-release-on-tag-push']);
    expect(releaseLines(made[0].text)).toEqual([
      expect.stringMatching(/^\s*gh release create .* --draft /u),
    ]);
    expect(made[0].text).toContain(forTagsOnly);
    expect(steps().filter(({ text }) => /--clobber|--draft=false/u.test(text))).toEqual([]);
  });

  it('is checked before anything is packed: on main, new, and one number everywhere', () => {
    const names = steps().map(({ name }) => name);
    const order = [
      'refuse-a-tag-that-is-not-new-and-on-main',
      'build-extension-production',
      'check-built-extension',
      'check-release',
      'pack-zip-artifact',
      'draft-release-on-tag-push',
    ];
    expect(names.filter(name => order.includes(name))).toEqual(order);
    function textOf(step: string) {
      return steps().find(({ name }) => name === step)?.text;
    }
    expect(textOf(order[0])).toContain(forTagsOnly);
    expect(textOf(order[3])).toContain(forTagsOnly);
    expect(textOf(order[3])).toContain('node scripts/check-release.js "$TAG"');
    // A refusal ends the run.
    expect(steps().filter(({ text }) => text.includes('continue-on-error'))).toEqual([]);
  });

  it.each([
    ['takes a new one on main', { isOnMain: true, tags: ['cat21-v0.2.0-old', 'cat21-v0.1.0'] }, 0],
    ['takes the first one', { isOnMain: true, tags: [] }, 0],
    ['refuses one beside main', { isOnMain: false, tags: [] }, 1],
    ['refuses one with a release', { isOnMain: true, tags: ['cat21-v0.1.0', 'cat21-v0.2.0'] }, 1],
    ['refuses while GitHub gives no list', { isOnMain: true, tags: null }, 1],
  ])('%s', (_name, { isOnMain, tags }, status) => {
    const step = steps().find(({ name }) => name === 'refuse-a-tag-that-is-not-new-and-on-main');
    const script = step?.text.split('run: |\n')[1] ?? 'exit 99';
    const folder = mkdtempSync(path.join(tmpdir(), 'cat21-tag-'));
    // Stand-ins that answer the one call the step makes of each, and fail at any other.
    const isAsked = '[ "$*" = "merge-base --is-ancestor abc origin/main" ] || exit 98';
    const isListed = '[ "$*" = "api --paginate repos/o/r/releases --jq .[].tag_name" ] || exit 98';
    const list = tags === null ? 'exit 4' : `printf '%s\\n' ${tags.join(' ')}`;
    const answers = { git: [isAsked, `exit ${isOnMain ? 0 : 1}`], gh: [isListed, list] };
    for (const [name, lines] of Object.entries(answers))
      writeFileSync(path.join(folder, name), ['#!/bin/bash', ...lines].join('\n'), { mode: 0o755 });
    const run = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: {
        PATH: `${folder}:${process.env.PATH}`,
        GITHUB_SHA: 'abc',
        GITHUB_REPOSITORY: 'o/r',
        TAG: 'cat21-v0.2.0',
      },
    });
    rmSync(folder, { recursive: true });
    expect(run.status === 0 ? 0 : 1, `${run.stdout}${run.stderr}`).toBe(status);
    if (tags !== null) expect(run.stdout.includes('ERROR')).toBe(status === 1);
  });

  it('builds with the number of package.json as it is, which a run by hand does not', () => {
    const trusted = workflows.find(({ name }) => name === TRUSTED_BUILD);
    const set = liveLines(trusted?.yaml ?? '').filter(line => line.includes('IS_PUBLISHING:'));
    // For the whole job, so the check of the build knows it too.
    expect(set).toEqual([`      IS_PUBLISHING: \${{ ${pushedTag} && 'true' || '' }}`]);
    const turbo = JSON.parse(readFileSync(path.join(REPO, 'turbo.json'), 'utf8'));
    expect(turbo.tasks.build.env).toContain('IS_PUBLISHING');
  });
});

describe('the check of a release', () => {
  const key = someKey();
  const release = {
    tag: 'cat21-v0.2.0',
    packageVersion: '0.2.0',
    manifest: finishedManifest('0.2.0', { ...releaseBuild, releaseKey: key }),
    identity: { key, extensionId: extensionIdOf(key) },
    notes: 'What is new',
  };

  it('takes one whose number, key and notes are right', () => {
    expect(releaseProblems(release)).toEqual([]);
  });

  it.each([
    ['a tag with a word', { tag: 'cat21-v0.2.0-rc.1' }, 'is not cat21-v and a number'],
    ['another number in package.json', { packageVersion: '0.2.1' }, 'package.json says 0.2.1'],
    [
      'a random number behind the one of the build',
      { manifest: finishedManifest('0.2.0.417', { ...releaseBuild, releaseKey: key }) },
      'The manifest says 0.2.0.417',
    ],
    [
      'no key in the build',
      { manifest: finishedManifest('0.2.0', releaseBuild) },
      'not the one of a',
    ],
    [
      'another key in the build',
      { manifest: finishedManifest('0.2.0', { ...releaseBuild, releaseKey: someKey() }) },
      'not the one of a release',
    ],
    ['another id', { identity: { key, extensionId: 'a'.repeat(32) } }, 'gives another id'],
    ['no key chosen', { identity: null }, 'No key is chosen'],
    ['no notes', { notes: null }, 'docs/releases/0.2.0.md is missing'],
    ['empty notes', { notes: '\n' }, 'docs/releases/0.2.0.md is missing or empty'],
  ])('refuses %s', (_name, change, problem) => {
    expect(releaseProblems({ ...release, ...change })).toEqual([expect.stringContaining(problem)]);
  });

  it('has an identity whose id is the one of its key, and not the one of development', () => {
    const development = 'nbooeiaddbkoiekkahgekialhahgpboe';
    expect(identityProblems(release.identity)).toEqual([]);
    expect(identityProblems({ key, extensionId: development })).toEqual([
      `The key of a release gives another id than ${development}`,
      'The key of a release is the one of the development build',
    ]);
    expect(releaseIdentity === null ? [] : identityProblems(releaseIdentity)).toEqual([]);
  });

  it('gives its key to the build of a pushed tag alone', () => {
    const { identity } = release;
    expect(releaseKeyOf({ ...releaseBuild, isPublishing: true }, identity)).toBe(key);
    expect(releaseKeyOf({ ...releaseBuild, isPublishing: true }, null)).toBeUndefined();
    for (const other of [
      { isPublishing: false },
      { isPublishing: true, isPreview: true },
      { isPublishing: true, browser: 'firefox' },
      { isPublishing: true, environment: 'development' },
    ])
      expect(releaseKeyOf({ ...releaseBuild, ...other }, identity)).toBe(undefined);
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
