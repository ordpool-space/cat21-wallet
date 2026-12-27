import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chainStack, slotEnv, stackUrl } from 'ordpool-sdk/e2e/stack';
import { describe, expect, it } from 'vitest';

import { assertBrowserRunReleased, assertStackNamed } from '../../tests/browser-run';

const EXTENSION = path.resolve(__dirname, '../..');
const REPO = path.resolve(EXTENSION, '../..');
const PLAYWRIGHT = path.join(EXTENSION, 'node_modules/@playwright/test/cli.js');

const RUNS_IN_CI =
  'Tests in a browser run in CI. For a run on this machine that was agreed on, set BROWSER_RUN_RELEASED=1.';
const stack = {
  E2E_SLOT: '0',
  REGTEST_BITCOIND_CONTAINER: 'own-bitcoind',
  REGTEST_ORD_CONTAINER: 'own-ord',
  REGTEST_ORD_STOCK_CONTAINER: 'own-ord-stock',
  E2E_ESPLORA_HOST_PORT: '3011',
  E2E_ORD_HOST_PORT: '8080',
  E2E_ORD_STOCK_HOST_PORT: '8081',
  E2E_APP_BACKEND_PORT: '3333',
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

  it('of the chain specs stops without a stack of its own', () => {
    const { said, status } = playwright(EXTENSION, chain, { GITHUB_ACTIONS: 'true' });
    expect(said).toContain(`Name it: ${Object.keys(stack).join(', ')}.`);
    expect(status).toBe(1);
  }, 60_000);

  it('of the chain specs stops in another slot than 0', () => {
    const { said, status } = playwright(EXTENSION, chain, {
      ...stack,
      GITHUB_ACTIONS: 'true',
      E2E_SLOT: '1',
    });
    expect(said).toContain('The chain specs work only in the stack of slot 0, not in slot 1.');
    expect(status).toBe(1);
  }, 60_000);
});

describe('the stack of a run', () => {
  it.each(Object.keys(stack))('has to be named, %s too', name => {
    expect(() => assertStackNamed({ ...stack, [name]: undefined }, ['test'])).toThrow(
      `Name it: ${name}.`
    );
    expect(() => assertStackNamed({ ...stack, [name]: '' }, ['test'])).toThrow(`Name it: ${name}.`);
  });

  it('is the one in slot 0', () => {
    expect(() => assertStackNamed({ ...stack, E2E_SLOT: '1' }, ['test'])).toThrow(
      'The chain specs work only in the stack of slot 0, not in slot 1.'
    );
  });

  it('is what a slot of the SDK names', () => {
    expect(() => {
      assertStackNamed(slotEnv(0, 'consumer'), ['test']);
    }).not.toThrow();
  });

  it('is named, or not needed for a list', () => {
    expect(() => assertStackNamed(stack, ['test'])).not.toThrow();
    expect(() => assertStackNamed({}, ['test', '--list'])).not.toThrow();
  });

  it('stands in no test by a container name or a port of its own', () => {
    const tests = path.join(EXTENSION, 'tests');
    const naming = readdirSync(tests, { recursive: true, encoding: 'utf8' })
      .filter(file => file.endsWith('.ts'))
      .filter(file =>
        /['"`]ordpool-e2e|process\.env\.(E2E|REGTEST)_\w+ (\?\?|\|\|) ['"`]http/u.test(
          readFileSync(path.join(tests, file), 'utf8')
        )
      );
    expect(naming).toEqual([]);
  });

  it('is taken as named, without a default', () => {
    expect(chainStack(stack)).toEqual({
      containers: { bitcoind: 'own-bitcoind', ord: 'own-ord', ordStock: 'own-ord-stock' },
      urls: {
        esplora: 'http://localhost:3011',
        ord: 'http://localhost:8080',
        ordStock: 'http://localhost:8081',
      },
    });
    expect(stackUrl('appBackend', stack)).toBe('http://localhost:3333');
    for (const name of Object.keys(stack).filter(name => name !== 'E2E_SLOT'))
      expect(() => {
        chainStack({ ...stack, [name]: undefined });
        stackUrl('appBackend', { ...stack, [name]: undefined });
      }).toThrow(`No regtest stack named: ${name}`);
  });
});
