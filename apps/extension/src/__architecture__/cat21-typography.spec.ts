import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The code the wallet wrote under `src` carries neither the middle dot nor the em-dash, in
 * copy, comments or specs (HQ FORM-CONCEPT.md and CLAUDE.md: both read as
 * machine-written). Leather's files are not scanned, including the upstream
 * files that only carry a `HACK -- Cat21` edit: their text is not ours to
 * reword. Strings the SDK renders are the SDK's to keep clean.
 */

const SRC = join(fileURLToPath(import.meta.url), '../..');

/**
 * What the wallet wrote under `src`: every folder whose name starts with
 * `cat21` (the cat21 screens, the background cat21 service, the orderbook
 * client), every `cat21-*` file elsewhere, the agent-policy store, the
 * architecture specs, and the files in `OWNED_FILES`. The wallet's code
 * outside `src` (the MCP host in tools/, the e2e specs) is not scanned.
 */
const OWNED_FOLDERS = [
  'app/features/agent-limits-notice',
  'app/store/agent-policy',
  '__architecture__',
];

/**
 * Files the wallet wrote outside those paths: the Ledger descriptor signing,
 * the switched-off Stacks and telemetry stubs, the ordpool price query, and
 * specs added to Leather folders. None exists in Leather a6460b4d.
 */
const OWNED_FILES = [
  'app/common/hooks/account/use-account-names.spec.tsx',
  'app/features/ledger/flows/bitcoin-tx-signing/bitcoin-tx-signing-event-listeners.spec.ts',
  'app/features/ledger/flows/bitcoin-tx-signing/use-sign-ledger-descriptor-tx.spec.ts',
  'app/features/ledger/flows/bitcoin-tx-signing/use-sign-ledger-descriptor-tx.ts',
  'app/features/psbt-signer/components/psbt-descriptor-policy.spec.tsx',
  'app/features/psbt-signer/components/psbt-descriptor-policy.tsx',
  'app/features/psbt-signer/hooks/use-descriptor-psbt-details.spec.ts',
  'app/features/psbt-signer/hooks/use-descriptor-psbt-details.tsx',
  'app/pages/rpc-sign-psbt/descriptor-psbt.hooks.spec.ts',
  'app/pages/rpc-sign-psbt/descriptor-psbt.hooks.ts',
  'app/pages/rpc-sign-psbt/use-rpc-sign-psbt.spec.ts',
  'app/query/common/compliance-checker/chainalysis-switched-off.spec.ts',
  'app/query/common/market-data/vendors/ordpool-market-data.query.spec.tsx',
  'app/query/common/market-data/vendors/ordpool-market-data.query.ts',
  'app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks.spec.ts',
  'app/store/networks/networks.hooks.spec.ts',
  'app/store/session-restore.spec.ts',
  'app/store/software-keys/software-key.actions.spec.ts',
  'background/messaging/rpc-methods/get-info.ts',
  'shared/install-server-guard.ts',
  'shared/server-guard.spec.ts',
  'shared/server-guard.ts',
  'shared/stacks-switched-off.spec.ts',
  'shared/stacks-switched-off.ts',
  'shared/storage/agent-limits-keys.ts',
  'shared/telemetry-stubs/launchdarkly.tsx',
  'shared/telemetry-stubs/mixpanel.ts',
  'shared/telemetry-stubs/sentry.ts',
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function ownedFiles(): string[] {
  const all = walk(SRC);
  return all.filter(path => {
    const rel = relative(SRC, path);
    if (OWNED_FOLDERS.some(folder => rel.startsWith(`${folder}/`))) return true;
    if (OWNED_FILES.includes(rel)) return true;
    if (basename(path).startsWith('cat21')) return true;
    return rel
      .split('/')
      .slice(0, -1)
      .some(folder => folder.startsWith('cat21'));
  });
}

/** U+00B7 MIDDLE DOT and U+2014 EM DASH, written as escapes so this file passes its own scan. */
const banned = [
  { name: 'middle dot', char: String.fromCharCode(0xb7) },
  { name: 'em-dash', char: String.fromCharCode(0x2014) },
];

/** Every line that carries a banned character, as `path:line: name`. */
function bannedTypography(files: readonly string[]): string[] {
  return files.flatMap(path =>
    readFileSync(path, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        banned
          .filter(({ char }) => line.includes(char))
          .map(({ name }) => `${relative(SRC, path)}:${index + 1}: ${name}`)
      )
  );
}

describe('cat21 typography', () => {
  it('scans the code the wallet wrote, and not Leather files', () => {
    const files = ownedFiles().map(path => relative(SRC, path));
    for (const expected of [
      'app/features/cat21-confirmation/cat21-cost-line.model.ts',
      'app/pages/cat21-confirm/cat21-confirm-route.tsx',
      'background/cat21/cat21-rpc.service.ts',
      'app/common/cat21-orderbook',
      'app/store/agent-policy/agent-policy.slice.ts',
      'app/features/dialogs/transaction-action-dialog/hooks/cat21-rbf-fee.ts',
      '__architecture__/architecture.spec.ts',
    ]) {
      expect(files.some(file => file.startsWith(expected))).toBe(true);
    }
    // An upstream file with a cat21 edit, and Leather's own code, stay out.
    expect(files).not.toContain(
      'app/features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts'
    );
    expect(files).not.toContain(
      'app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks.ts'
    );
    // A wallet-written spec in a Leather folder is scanned.
    expect(files).toContain(
      'app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks.spec.ts'
    );
  });

  it('lists only files that exist, so the list cannot go stale unnoticed', () => {
    const files = new Set(walk(SRC).map(path => relative(SRC, path)));
    expect(OWNED_FILES.filter(file => !files.has(file))).toEqual([]);
  });

  it('has no middle dot and no em-dash in any file the wallet wrote', () => {
    expect(bannedTypography(ownedFiles())).toEqual([]);
  });
});
