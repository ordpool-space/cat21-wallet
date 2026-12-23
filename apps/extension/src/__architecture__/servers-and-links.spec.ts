import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { isListedServer, ownComputerHosts, walletServers } from '@leather.io/models';

/**
 * The links a person sees in the wallet that lead out of it, each with its
 * place in the code. A link is no request of the wallet: it opens a tab of its
 * own. The servers the wallet asks are in one table
 * (`packages/models/src/network/wallet-servers.ts`).
 */
const repoRoot = join(fileURLToPath(import.meta.url), '../../../../..');

// The packages the extension is built with. `cms` is content of Leather's website.
const packages = [
  'bitcoin',
  'constants',
  'crypto',
  'features',
  'models',
  'provider',
  'query',
  'rpc',
  'services',
  'state',
  'ui',
  'utils',
];

function sourceFiles(root: string) {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(name => /\.tsx?$/u.test(name))
    .filter(
      name =>
        !/\.(?:spec|stories|native|d|test-utils)\.tsx?$|__mapping__|__architecture__|(?:^|\/)tests\//u.test(
          name
        )
    )
    .map(name => join(root, name));
}

const files = [
  ...sourceFiles(join(repoRoot, 'apps/extension/src')),
  ...packages.flatMap(name => sourceFiles(join(repoRoot, 'packages', name, 'src'))),
];

function visitAll(file: string, visit: (node: ts.Node) => void) {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    kind
  );
  function walk(node: ts.Node) {
    visit(node);
    ts.forEachChild(node, walk);
  }
  walk(source);
}

interface Link {
  file: string;
  /** The code that names the target. */
  target: string;
  opensOwnTab: boolean;
}

function linksOf(file: string): Link[] {
  const links: Link[] = [];
  function add(target: ts.Node, opensOwnTab: boolean) {
    links.push({
      file: relative(repoRoot, file),
      target: target.getText().replace(/\s+/gu, ' '),
      opensOwnTab,
    });
  }
  visitAll(file, node => {
    if (ts.isJsxAttribute(node) && node.name.getText() === 'href' && node.initializer) {
      const attributes = node.parent.properties.map(property => property.getText());
      const value = ts.isJsxExpression(node.initializer)
        ? node.initializer.expression
        : node.initializer;
      // `TransactionHeader` hands the target to its own link, which is in the list as well.
      const isHandedOn = /^<TransactionHeader\b/u.test(node.parent.parent.getText());
      if (value) add(value, isHandedOn || attributes.includes('target="_blank"'));
    }
    if (ts.isCallExpression(node)) {
      const called = node.expression.getText();
      const [target] = node.arguments;
      if (target && /^(?:openInNewTab|openUrl|window\.open|chrome\.tabs\.create)$/u.test(called))
        add(target, true);
    }
  });
  return links;
}

describe('the links that lead out of the wallet', () => {
  const links = files
    .flatMap(linksOf)
    // `openInNewTab` itself passes its argument on; the rest are pages and pictures of the wallet.
    .filter(({ file }) => !file.endsWith('/utils/open-in-new-tab.ts'))
    .filter(({ target }) => !/chrome\.runtime\.getURL|index\.html#|^`\/assets\//u.test(target));

  /** Screens that are off in this wallet: Stacks, Ledger, the choice of a network, messages of a server. */
  const notShown =
    /stacks|sbtc|sip9|collectible-details|edit-nonce|\/ledger\/|\/pages\/network\/|in-app-messages|fees-row|disclaimer|generic-error/u;

  it('are these, each at its place', () => {
    const shown = links.filter(({ file }) => !notShown.test(file));
    expect(shown.map(({ file, target }) => `${file} -> ${target}`).sort()).toEqual([
      'apps/extension/src/app/common/hooks/use-bitcoin-explorer-link.ts -> link',
      'apps/extension/src/app/components/rpc-transaction-request/transaction-header.tsx -> href',
      'apps/extension/src/app/features/activity-list/components/activity-item.tsx -> activityLink',
      'apps/extension/src/app/features/cat21-confirmation/cat21-cat-unit-notice.tsx -> href',
      'apps/extension/src/app/features/cat21-confirmation/cat21-coin-content-line.tsx -> href',
      'apps/extension/src/app/features/dialogs/taproot-utxo-warning-dialog/taproot-utxo-warning-dialog.tsx -> "https://github.com/ordpool-space/cat21-wallet/issues"',
      'apps/extension/src/app/features/errors/app-error-boundary.tsx -> issuesPageUrl',
      'apps/extension/src/app/features/feedback-button/feedback-button.tsx -> issuesPageUrl',
      'apps/extension/src/app/pages/legacy-account-auth/legacy-account-auth.tsx -> url.origin',
      'apps/extension/src/app/pages/settings/menu-buttons.tsx -> "https://cat21.space"',
      'apps/extension/src/app/pages/settings/menu-buttons.tsx -> issuesPageUrl',
      'apps/extension/src/app/pages/settings/menu-buttons.tsx -> issuesPageUrl',
      'packages/ui/src/components/approver/components/approver-header.web.tsx -> requester',
    ]);
  });

  it('open a tab of their own, except the one that starts the app Ledger Live', () => {
    const inTheSameTab = links.filter(link => !link.opensOwnTab).map(link => link.target);
    expect(new Set(inTheSameTab)).toEqual(new Set(['LEDGER_LIVE_MANAGER_URL']));
    expect(
      readFileSync(
        join(repoRoot, 'apps/extension/src/app/features/ledger/utils/generic-ledger-utils.ts'),
        'utf8'
      )
    ).toContain("LEDGER_LIVE_MANAGER_URL = 'ledgerlive://manager'");
  });
});

describe('the servers of the table, and no other', () => {
  /** The strings, templates and patterns of a file, without its imports and comments. */
  function textsOf(file: string): string[] {
    const texts: string[] = [];
    visitAll(file, node => {
      if (ts.isStringLiteralLike(node) && ts.isImportDeclaration(node.parent)) return;
      if (
        ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddleOrTemplateTail(node) ||
        ts.isRegularExpressionLiteral(node) ||
        ts.isJsxText(node)
      )
        texts.push(node.text);
    });
    return texts;
  }

  it('the code that decides about a server names the addresses of the table alone', () => {
    const deciding = [
      'packages/models/src/network/wallet-servers.ts',
      'apps/extension/src/shared/server-guard.ts',
      'apps/extension/src/shared/install-server-guard.ts',
    ];
    const named = deciding
      .flatMap(file => textsOf(join(repoRoot, file)))
      .filter(text => /[\w-]\\?\.[a-z]{2,}|\d\.\d|:\/\//iu.test(text));
    const table = new Set([...walletServers.map(server => server.url), ...ownComputerHosts]);
    expect(named.filter(text => !table.has(text))).toEqual([]);
  });

  it('every other address in the code is refused', () => {
    const inTable = new Set([
      ...ownComputerHosts,
      ...walletServers.map(server => new URL(server.url).hostname),
    ]);
    const others = new Set(
      files
        .flatMap(textsOf)
        .flatMap(text => [...text.matchAll(/\b(?:https?|wss?):\/\/([\w-]+(?:\.[\w-]+)+)/gu)])
        .map(([, host]) => host)
        .filter(host => !inTable.has(host))
    );
    expect(others.size).toBeGreaterThan(0);
    const asked = [...others].flatMap(host => [`https://${host}/x`, `wss://${host}/x`]);
    expect(asked.filter(url => isListedServer(url))).toEqual([]);
  });
});
