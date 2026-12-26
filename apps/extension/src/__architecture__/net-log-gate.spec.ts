import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const EXTENSION = path.resolve(__dirname, '../..');
const REPO = path.resolve(EXTENSION, '../..');
const HOSTS_FILE = path.join(EXTENSION, 'tests/net-log-allowed-hosts.txt');
const CHECKER = path.join(EXTENSION, 'node_modules/ordpool-sdk/scripts/check-net-log.mjs');
/**
 * A net log the SDK cut from a CI run (Chromium 159): one request a route
 * answered (api-signet.xverse.app) and one that failed in the browser
 * (api-js.mixpanel.com). Neither host is the wallet's.
 */
const FOREIGN_LOG = path.join(
  EXTENSION,
  'node_modules/ordpool-sdk/e2e/playwright/net-log-fixtures/chromium-159-routed.json'
);
const FOREIGN_HOSTS = ['api-js.mixpanel.com', 'api-signet.xverse.app'];

/** A fresh directory holding only the foreign net log. */
function dirWithForeignLog(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cat21-net-log-'));
  copyFileSync(FOREIGN_LOG, path.join(dir, 'foreign.json'));
  return dir;
}

/** The checker as the workflows run it, without the run's own net-log setting. */
function check(dir: string, hostsFile: string) {
  const env = { ...process.env };
  delete env.ORDPOOL_E2E_NET_LOG_DIR;
  const run = spawnSync(process.execPath, [CHECKER, dir, '--allow', hostsFile], {
    encoding: 'utf8',
    env,
  });
  return {
    status: run.status,
    notAllowed: (run.stdout.match(/^ {2}NOT ALLOWED .*$/gmu) ?? []).map(line =>
      line.replace(/^ {2}NOT ALLOWED /u, '')
    ),
  };
}

/**
 * The values of every line `export const <name> = '<value>'` in the packages' and the extension's
 * non-spec sources. A spec's string literal never counts as a definition.
 */
function definitionsOf(name: string): string[] {
  const pattern = new RegExp(`^export const ${name} = '([^']*)'`, 'gmu');
  const files = [
    ...sourceFiles(path.join(REPO, 'packages')),
    ...sourceFiles(path.join(REPO, 'apps/extension/src'), true),
  ];
  return files.flatMap(file =>
    Array.from(readFileSync(file, 'utf8').matchAll(pattern), match => match[1])
  );
}

/**
 * Every non-spec `.ts` file under a `src/` directory (or under `dir` itself when `inSrc`), never
 * descending into `node_modules` or `dist`.
 */
function sourceFiles(dir: string, inSrc = false): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules' || entry.name === 'dist') return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full, inSrc || entry.name === 'src');
    const isSource = entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts');
    return inSrc && isSource ? [full] : [];
  });
}

/** The listed hosts and, per host, the comment lines above it. */
function hostsWithComments(): { host: string; comment: string }[] {
  const entries: { host: string; comment: string }[] = [];
  let comment: string[] = [];
  for (const line of readFileSync(HOSTS_FILE, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') {
      comment = [];
    } else if (trimmed.startsWith('#')) {
      comment.push(trimmed.replace(/^#\s*/u, ''));
    } else {
      entries.push({ host: trimmed, comment: comment.join(' ') });
      comment = [];
    }
  }
  return entries;
}

/**
 * The e2e lanes write a Chrome net log per browser context and the SDK's
 * check-net-log.mjs fails the run on any host outside the versioned list
 * (tests/net-log-allowed-hosts.txt).
 */
describe('the net-log gate of the e2e lanes', () => {
  it('the browser context of both lanes writes a net log (tests/fixtures/fixtures.ts)', () => {
    const fixtures = readFileSync(path.join(EXTENSION, 'tests/fixtures/fixtures.ts'), 'utf8');
    const launch = /chromium\.launchPersistentContext\(userDataDir, \{[\s\S]*?\n {4}\}\);/u.exec(
      fixtures
    );
    expect(launch?.[0]).toContain("...netLogArgs('cat21-wallet'),");
  });

  it('a planted foreign host makes the checker fail against the versioned hosts file', () => {
    expect(check(dirWithForeignLog(), HOSTS_FILE)).toEqual({
      status: 1,
      notAllowed: FOREIGN_HOSTS,
    });
  });

  it('the same log passes once every host it tried is listed', () => {
    const hostsFile = path.join(mkdtempSync(path.join(tmpdir(), 'cat21-hosts-')), 'hosts.txt');
    writeFileSync(hostsFile, `${readFileSync(HOSTS_FILE, 'utf8')}\n${FOREIGN_HOSTS.join('\n')}\n`);
    expect(check(dirWithForeignLog(), hostsFile)).toEqual({ status: 0, notAllowed: [] });
  });

  it('every listed host carries a comment that names why and its caller (file:line)', () => {
    const entries = hostsWithComments();
    expect(entries.map(entry => entry.host)).toEqual([
      'api.ordpool.space',
      'backend2.cat21.space',
      'ord.cat21.space',
      'ord.ordpool.space',
    ]);
    for (const { host, comment } of entries) {
      // "# <why>: <CONSTANT>, <file>:<line>."
      const named = /: ([A-Z][A-Z0-9_]+), ([\w./-]+\.ts):(\d+)\./u.exec(comment);
      expect(named, host).not.toBeNull();
      if (!named) continue;
      const [, constant, file, lineNumber] = named;
      // The caller uses the constant on that very line ...
      const line = readFileSync(path.join(REPO, file), 'utf8').split('\n')[Number(lineNumber) - 1];
      expect(line, `${host}: ${file}:${lineNumber}`).toContain(constant);
      // ... and the constant is that host's base URL.
      expect(definitionsOf(constant), host).toEqual([`https://${host}`]);
    }
  });

  it('both e2e workflows set the net-log directory, upload it and run the checker with the hosts file', () => {
    // The chain lane's path filter lists the hosts file, so a change to it runs the lane.
    expect(
      readFileSync(path.join(REPO, '.github/workflows/extension:cat21-chain-e2e.yml'), 'utf8')
    ).toContain("      - 'apps/extension/tests/net-log-allowed-hosts.txt'\n");
    for (const workflow of ['extension:cat21-e2e.yml', 'extension:cat21-chain-e2e.yml']) {
      const text = readFileSync(path.join(REPO, '.github/workflows', workflow), 'utf8');
      expect(text, workflow).toContain('ORDPOOL_E2E_NET_LOG_DIR: net-log');
      expect(text, workflow).toContain(
        'run: node node_modules/ordpool-sdk/scripts/check-net-log.mjs net-log --allow tests/net-log-allowed-hosts.txt'
      );
      expect(text, workflow).toMatch(
        /uses: actions\/upload-artifact@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}name: [^\n]*net-log[^\n]*\n {10}path: apps\/extension\/net-log\n/u
      );
    }
  });

  it('both net-log uploads keep the log for 7 days (retention-days: 7)', () => {
    for (const workflow of ['extension:cat21-e2e.yml', 'extension:cat21-chain-e2e.yml']) {
      const text = readFileSync(path.join(REPO, '.github/workflows', workflow), 'utf8');
      // The step from its name to its last line indented deeper than the step list.
      const upload = /\n {6}- name: upload-net-log\n(?: {8,}[^\n]*\n)*/u.exec(text)?.[0];
      expect(upload, workflow).toMatch(/\n {10}retention-days: 7\n/u);
    }
  });

  it('the hosts file lists no leather.io host: the mocked lane asks none', () => {
    const hosts = hostsWithComments().map(entry => entry.host);
    expect(hosts.filter(host => /(^|\.)leather\.io$/u.test(host))).toEqual([]);
  });
});
