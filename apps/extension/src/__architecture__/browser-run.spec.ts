import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  assertBrowserRunReleased,
  assertStackNamed,
  namedContainer,
} from '../../tests/browser-run';

const EXTENSION = path.resolve(__dirname, '../..');
const REPO = path.resolve(EXTENSION, '../..');
const PLAYWRIGHT = path.join(EXTENSION, 'node_modules/@playwright/test/cli.js');

const RUNS_IN_CI =
  'Tests in a browser run in CI. For a run on this machine that was agreed on, set BROWSER_RUN_RELEASED=1.';
const stack = {
  E2E_BITCOIND_CONTAINER: 'own-bitcoind',
  REGTEST_BITCOIND_CONTAINER: 'own-bitcoind',
  REGTEST_ORD_CONTAINER: 'own-ord',
  REGTEST_ORD_STOCK_CONTAINER: 'own-ord-stock',
};

/**
 * What `playwright test` says with a config. The filter fits no spec, so also a run that
 * is let through ends before it starts a server or a browser.
 */
function playwright(cwd: string, args: string[], env: Record<string, string | undefined>) {
  const own = { ...process.env };
  for (const name of ['GITHUB_ACTIONS', 'BROWSER_RUN_RELEASED', ...Object.keys(stack)])
    delete own[name];
  const output = mkdtempSync(path.join(tmpdir(), 'browser-run-'));
  const test = ['test', 'fits-no-spec', '--reporter=line', `--output=${output}`];
  const run = spawnSync(process.execPath, [PLAYWRIGHT, ...test, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...own, ...env },
  });
  rmSync(output, { recursive: true });
  return { status: run.status, said: run.stdout + run.stderr };
}

describe('a run in the browser', () => {
  it.each([{}, { CI: 'true' }, { GITHUB_ACTIONS: '' }, { BROWSER_RUN_RELEASED: '0' }])(
    'is refused with %j',
    env => {
      expect(() => assertBrowserRunReleased(env, ['test'])).toThrow(RUNS_IN_CI);
    }
  );

  it.each([
    ['on a runner of GitHub', { GITHUB_ACTIONS: 'true' }, ['test']],
    ['when it was released', { BROWSER_RUN_RELEASED: '1' }, ['test']],
    ['when it only lists the tests', {}, ['test', '--list']],
    ['when knip reads the config', {}, ['node', '/repo/node_modules/knip/bin/knip.js']],
  ])('is let through %s', (_, env, argv) => {
    expect(() => assertBrowserRunReleased(env, argv)).not.toThrow();
  });

  const chain = ['--config', 'playwright.config.chain.ts'];
  it.each([
    ['the config of the extension', EXTENSION, []],
    ['the config of the chain specs', EXTENSION, chain],
    ['the config of the repository', REPO, []],
  ])(
    '%s stops it, and lets a runner and a released run through',
    (_, cwd, args) => {
      const refused = playwright(cwd, args, { ...stack, CI: 'true' });
      expect(refused.said).toContain(RUNS_IN_CI);
      expect(refused.status).toBe(1);
      for (const release of [{ GITHUB_ACTIONS: 'true' }, { BROWSER_RUN_RELEASED: '1' }]) {
        const { said } = playwright(cwd, args, { ...stack, ...release });
        expect(said).toContain('No tests found');
        expect(said).not.toContain(RUNS_IN_CI);
      }
    },
    60_000
  );

  it('of the chain specs stops without the containers of its own stack', () => {
    const { said, status } = playwright(EXTENSION, chain, { GITHUB_ACTIONS: 'true' });
    expect(said).toContain(
      'Name them: E2E_BITCOIND_CONTAINER, REGTEST_BITCOIND_CONTAINER, REGTEST_ORD_CONTAINER, REGTEST_ORD_STOCK_CONTAINER.'
    );
    expect(status).toBe(1);
  }, 60_000);
});

describe('the containers of a stack', () => {
  it.each(Object.keys(stack))('have to be named, %s too', name => {
    expect(() => assertStackNamed({ ...stack, [name]: undefined }, ['test'])).toThrow(
      `Name them: ${name}.`
    );
    expect(() => assertStackNamed({ ...stack, [name]: '' }, ['test'])).toThrow(
      `Name them: ${name}.`
    );
  });

  it('are named, or not needed for a list', () => {
    expect(() => assertStackNamed(stack, ['test'])).not.toThrow();
    expect(() => assertStackNamed({}, ['test', '--list'])).not.toThrow();
  });

  it('stand in no test by a name of their own', () => {
    const tests = path.join(EXTENSION, 'tests');
    const naming = readdirSync(tests, { recursive: true, encoding: 'utf8' })
      .filter(file => file.endsWith('.ts'))
      .filter(file => /['"`]ordpool-e2e/u.test(readFileSync(path.join(tests, file), 'utf8')));
    expect(naming).toEqual([]);
  });

  it('are taken as named, without a default', () => {
    expect(namedContainer(stack, 'E2E_BITCOIND_CONTAINER')).toBe('own-bitcoind');
    expect(() => namedContainer({}, 'E2E_BITCOIND_CONTAINER')).toThrow(
      "E2E_BITCOIND_CONTAINER has to name a container of this run's own stack."
    );
  });
});
