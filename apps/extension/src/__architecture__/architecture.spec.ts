/**
 * Architectural fitness specs.
 *
 * These tests pin the HARD RULES from `CLAUDE.md` as executable checks
 * against the source tree. They protect against architectural drift more
 * reliably than a human reviewer can: if a future commit violates the
 * boundary between Path 1 (Leather-compatible browser surface) and
 * Path 2/3 (internal `Cat21RpcService`), one of these specs goes red.
 *
 * The rules tested here mirror the wallet's `CLAUDE.md` numbered HARD
 * RULES. When a rule changes, the spec changes too, together, in the
 * same commit.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { isListedServer, ownComputerHosts, serverFor, walletServers } from '@leather.io/models';

import { AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY } from '@shared/storage/agent-limits-keys';
import { goesWithWallet } from '@shared/storage/goes-with-wallet';
import { SPEND_LEDGER_DAMAGED_KEY, SPEND_LEDGER_KEY } from '@shared/storage/spend-ledger-key';

const REPO_ROOT = join(fileURLToPath(import.meta.url), '../../../../..');
const EXTENSION_ROOT = join(REPO_ROOT, 'apps/extension');

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

/** The workflow without YAML comments, so a commented-out line counts for nothing. */
function liveYaml(src: string): string {
  return src
    .split('\n')
    .map(line => line.replace(/(^|\s)#.*$/u, ''))
    .join('\n');
}

/** The keys of the `on:` block, or its one inline value. */
function triggers(src: string): string[] {
  const inline = /^on:[ \t]*(\S.*)$/mu.exec(src);
  if (inline) return inline[1].replace(/[[\]]/gu, '').split(/\s*,\s*/u);
  const block = /^on:[ \t]*\n((?:[ \t]+.*\n|[ \t]*\n)*)/mu.exec(src);
  if (!block) return [];
  return Array.from(block[1].matchAll(/^ {2}([\w-]+):/gmu), m => m[1]);
}

/** The top-level arguments of a call's argument text (commas inside brackets do not split). */
function topLevelArgs(args: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of args) {
    if ('([{'.includes(ch)) depth += 1;
    if (')]}'.includes(ch)) depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() !== '') out.push(current.trim());
  return out;
}

/**
 * Zero-dependency recursive file walker. Reaches into all subdirectories
 * under `roots`, returns files matching one of the `extensions`, skips
 * common build/dep folders. Kept inline to avoid pulling fast-glob into
 * the extension's test runtime.
 */
function findFiles(roots: string[], extensions: string[]): string[] {
  const SKIP_DIRS = new Set(['node_modules', 'dist', '.cache', 'RESCUE']);
  const out: string[] = [];
  function walk(dir: string) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      let s;
      try {
        s = statSync(full);
      } catch {
        continue;
      }
      if (s.isDirectory()) walk(full);
      else if (extensions.some(ext => name.endsWith(ext)) && !name.endsWith('.snap')) {
        out.push(full);
      }
    }
  }
  for (const r of roots) walk(r);
  return out;
}

const SOURCE_EXTS = ['.ts', '.tsx', '.js', '.jsx'];

/** Source with block and line comments removed, so commented-out upstream lines do not count. */
function liveCode(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
}

describe('HARD RULE #6: browser surface is Leather, cat21_* is internal-only', () => {
  it('browser RPC registry contains exactly the Leather-compatible methods', () => {
    // Live code only: a registration kept as a comment registers nothing.
    const src = liveCode(
      read(join(EXTENSION_ROOT, 'src/background/messaging/rpc-message-handler.ts'))
    );

    // Each registered handler is one `registerRpcRequestHandler(...xxxHandler);` line.
    const registered = Array.from(
      src.matchAll(/^registerRpcRequestHandler\(\.\.\.(\w+)Handler\);$/gm),
      m => m[1]
    );

    expect(registered.sort()).toEqual([
      'getAddresses',
      'getInfo',
      'open',
      'sendTransfer',
      'signMessage',
      'signPsbt',
      'supportedMethods',
    ]);
  });

  it('the windows a request of a site or an agent may open are on this list', () => {
    const BACKGROUND = join(EXTENSION_ROOT, 'src/background');
    const handlers = liveCode(read(join(BACKGROUND, 'messaging/rpc-message-handler.ts')));
    const routes = findFiles([BACKGROUND], SOURCE_EXTS)
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      // The file of a method counts when the handler imports it.
      .filter(file => {
        const method = /rpc-methods\/([\w-]+)\.ts$/u.exec(file)?.[1];
        return method === undefined || handlers.includes(`'./rpc-methods/${method}'`);
      })
      .flatMap(file => {
        const source = liveCode(read(file));
        // One place builds the address of a window, from a route with a name.
        if (!file.endsWith('messaging/rpc-request-utils.ts')) {
          expect(source, file).not.toMatch(/(?:index|popup)\.html#/u);
        }
        return Array.from(
          source.matchAll(/\bRouteUrls\s*(?:\.\s*(\w+)|\[)/gu),
          m => `${relative(BACKGROUND, file)} ${m[1] ?? '[computed]'}`
        );
      });
    expect([...new Set(routes)].sort()).toEqual([
      'cat21/popup-bridge.ts Cat21AcceptBidConfirm',
      'cat21/popup-bridge.ts Cat21BuyConfirm',
      'cat21/popup-bridge.ts Cat21CreateAskConfirm',
      'cat21/popup-bridge.ts Cat21MintConfirm',
      'cat21/popup-bridge.ts Cat21TransferConfirm',
      'messaging/rpc-methods/get-addresses.ts RpcGetAddresses',
      'messaging/rpc-methods/open.ts Home',
      'messaging/rpc-methods/send-transfer.ts RpcSendTransfer',
      'messaging/rpc-methods/sign-message.ts RpcSignBip322Message',
      'messaging/rpc-methods/sign-psbt.ts RpcSignPsbt',
    ]);
  });

  it('no page opens for a request of an old Stacks site or for psbtRequest', () => {
    const files = ['src/app/routes/app-routes.tsx', 'src/shared/route-urls.ts'].map(file =>
      liveCode(read(join(EXTENSION_ROOT, file)))
    );
    for (const source of files) {
      expect(source).not.toMatch(
        /(?:'\/(?:choose-account|transaction|signature|psbt)\b|\b(?:ChooseAccount|TransactionRequest|SignatureRequest|PsbtRequest)\b)/u
      );
    }
  });

  // The wallet has no swap: no swap route, and openSwap is neither registered
  // nor advertised to websites.
  it('the app routes render no swap route and the route table has none', () => {
    const routes = liveCode(read(join(EXTENSION_ROOT, 'src/app/routes/app-routes.tsx')));
    expect(routes).not.toMatch(/swap/iu);
    const routeUrls = liveCode(read(join(EXTENSION_ROOT, 'src/shared/route-urls.ts')));
    expect(routeUrls).not.toMatch(/'\/swap/u);
  });

  it('no method list advertises openSwap', () => {
    for (const file of [
      join(EXTENSION_ROOT, 'src/background/messaging/rpc-methods/supported-methods.ts'),
      join(REPO_ROOT, 'packages/provider/src/add-leather-to-providers.ts'),
    ]) {
      expect({ file, openSwap: liveCode(read(file)).includes('openSwap') }).toEqual({
        file,
        openSwap: false,
      });
    }
  });

  it('browser RPC registry registers NO cat21_* method', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/messaging/rpc-message-handler.ts'));
    // Match active (non-comment) handler registrations.
    const activeLines = src.split('\n').filter(l => /^registerRpcRequestHandler\(/.test(l));
    for (const line of activeLines) {
      expect(line).not.toMatch(/cat21_/i);
    }
  });

  const BROWSER_SURFACE_ROOTS = [
    join(EXTENSION_ROOT, 'src/inpage'),
    join(EXTENSION_ROOT, 'src/content-scripts'),
    join(REPO_ROOT, 'packages/provider/src'),
  ];

  it('browser-side code does not reference cat21_* method names', () => {
    const files = findFiles(BROWSER_SURFACE_ROOTS, SOURCE_EXTS);
    for (const file of files) {
      const src = read(file);
      const hits = src.match(/cat21_(mint|transfer|create_ask|accept_bid|buy)/g);
      expect({ file: relative(REPO_ROOT, file), hits }).toEqual({
        file: relative(REPO_ROOT, file),
        hits: null,
      });
    }
  });

  it('browser-side code does not import the internal Cat21RpcService', () => {
    const files = findFiles(BROWSER_SURFACE_ROOTS, SOURCE_EXTS);
    for (const file of files) {
      const src = read(file);
      expect({ file: relative(REPO_ROOT, file), match: src.includes('Cat21RpcService') }).toEqual({
        file: relative(REPO_ROOT, file),
        match: false,
      });
      expect({ file: relative(REPO_ROOT, file), match: src.includes('cat21-rpc.service') }).toEqual(
        {
          file: relative(REPO_ROOT, file),
          match: false,
        }
      );
    }
  });

  // The in-wallet Orderbook client is never a dapp capability: the content
  // scripts, the inpage provider and the provider package may not import it.
  // In the service worker one module reaches it, for an autonomous agent's
  // bid after the pipeline's checks (next test).
  const NON_UI_ROOTS = [
    join(EXTENSION_ROOT, 'src/inpage'),
    join(EXTENSION_ROOT, 'src/content-scripts'),
    join(REPO_ROOT, 'packages/provider/src'),
  ];

  it('non-UI code does not import the orderbook client or session helpers', () => {
    const files = findFiles(NON_UI_ROOTS, SOURCE_EXTS);
    for (const file of files) {
      const src = read(file);
      const hit = src.includes('cat21-orderbook') || src.includes('cat21-session');
      expect({ file: relative(REPO_ROOT, file), importsOrderbook: hit }).toEqual({
        file: relative(REPO_ROOT, file),
        importsOrderbook: false,
      });
    }
  });

  it('in the service worker only cat21-deps-io imports the orderbook client or session helpers', () => {
    const importing = findFiles([join(EXTENSION_ROOT, 'src/background')], SOURCE_EXTS)
      .filter(f => !/\.spec\.tsx?$/u.test(f))
      .filter(f => /['"][^'"]*\/cat21-(orderbook|session)[^'"]*['"]/u.test(read(f)))
      .map(f => relative(EXTENSION_ROOT, f));
    expect(importing).toEqual(['src/background/cat21/cat21-deps-io.ts']);
  });

  it('cat21-deps-io hands out only its factories, never the orderbook client or session helpers', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-deps-io.ts'));
    expect(src).not.toMatch(/^export\s*(\*|\{|type\s*\{)/mu);
    const exported = [
      ...src.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+(\w+)/gmu),
    ]
      .map(m => m[1])
      .sort();
    expect(exported).toEqual([
      'askPublisher',
      'classifyOutpointOn',
      'ordContentPorts',
      'orderbookReads',
      'postBidWithSession',
      'publishAskWithSession',
    ]);
  });

  it('the orderbook POST targets backend2.cat21.space and that host is in the manifest', async () => {
    const client = read(
      join(EXTENSION_ROOT, 'src/app/common/cat21-orderbook/cat21-orderbook-client.ts')
    );
    expect(client.match(/erverFor\('orderbook', args\.network\)/gu)).toHaveLength(4);
    expect(serverFor('orderbook', 'mainnet')).toBe('https://backend2.cat21.space');
    const { default: generateManifest } = await import('../../scripts/generate-manifest.js');
    expect(generateManifest('0.0.0').host_permissions).toContain('https://backend2.cat21.space/*');
  });
});

describe('HARD RULE #1: nLockTime=21 cannot be silently dropped', () => {
  it('the increase-fee hook copies the original locktime onto the replacement tx', () => {
    const src = read(
      join(
        EXTENSION_ROOT,
        'src/app/features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts'
      )
    );
    // The replacement is built from the original's locktime, and the post-build
    // assert refuses to sign on mismatch. What the two helpers DO is unit-tested
    // with a locktime-21 fixture (cat21-rbf-replacement.spec.ts); this pins that
    // the hook calls them with the original's values.
    expect(src).toMatch(
      /const newTx = createLocktimePreservingReplacement\(payload\.original\.locktime\);/
    );
    expect(src).toMatch(/assertReplacementKeepsLocktime\(newTx, payload\.original\.locktime\);/);
    expect(src).not.toMatch(/new btc\.Transaction\(/);
  });

  it('the increase-fee hook pays the unconfirmed descendants and offers nothing until they are read', () => {
    // The walk and the fee rules are unit-tested (cat21-rbf-descendants.spec.ts,
    // cat21-rbf-fee.spec.ts); this pins that the hook feeds the descendants'
    // fees into both the start rate and the form's check, and that the dialog
    // holds Submit while they are unread or unreadable.
    const hook = read(
      join(
        EXTENSION_ROOT,
        'src/app/features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts'
      )
    );
    expect(hook).toMatch(
      /const descendants = useReplacementDescendants\(\s*txid,\s*originalRead\.status === 'read' \? originalRead\.original\.outputs\.length : null\s*\);/
    );
    expect(hook).toMatch(/minimumReplacementFeeRate\(\{ \.\.\.feeRules, descendantFeeSats \}\)/);
    expect(hook).toMatch(/evictedFeeSats: number = descendantFeeSats/);
    expect(hook).toMatch(/descendantFeeSats: evictedFeeSats,/);
    expect(hook).toMatch(/if \(descendants\.status !== 'known'\) \{/);
    const dialog = read(
      join(
        EXTENSION_ROOT,
        'src/app/features/dialogs/transaction-action-dialog/increase-btc-fee-dialog.tsx'
      )
    );
    expect(dialog).toMatch(
      /const offersBump =\s*unknownCoins === null && bumpCheck\.status === 'allowed' && descendants\.status === 'known';/
    );
  });

  it('a fee bump needs clean inputs: checked right before signing, no input on a guessed key', () => {
    // The rules are unit-tested (cat21-bump-guard.spec.ts); this pins that the
    // hook signs only what the check returned, and that the dialog waits for it.
    const dir = 'src/app/features/dialogs/transaction-action-dialog';
    const hook = liveCode(read(join(EXTENSION_ROOT, dir, 'hooks/use-btc-increase-fee.ts')));
    expect(hook).toMatch(
      /const checked = await bumpCheck\.check\(\);\s*if \(!isOpen\.current\) return;\s*if \(checked\.status === 'refused'\) throw new Error\(checked\.message\);\s*const now = latestQuoteFee\.current\(readFeeRate\(\) \?\? '', checked\.evicted\.feeSats\);\s*const evictsMore = evictsUnnamed\(checked\.evicted, descendants\);\s*if \(evictsMore \|\| now\.feeSats !== shown\.feeSats\) \{[^}]*\{[^}]*\}\);\s*return;\s*\}\s*const \{ tx, signingConfig \} = generateUnsignedTx\(\{[^}]*inputs: checked\.inputs,/u
    );
    expect(hook).toMatch(/payload\.inputs\.forEach\(input => \{/u);
    expect(hook).not.toMatch(/zeroIndexDerivationPath|p2wpkh/u);
    const dialog = liveCode(read(join(EXTENSION_ROOT, dir, 'increase-btc-fee-dialog.tsx')));
    expect(dialog).toMatch(/bumpCheck\.status === 'allowed'/u);
    expect(dialog).toMatch(
      /isDisabled=\{isBroadcasting \|\| isSubmitting \|\| !offersBump \|\| !isSeen\}/u
    );
  });

  it('a fee bump keeps a transaction a later one depends on, read anew on every check', () => {
    // The rules are unit-tested (cat21-bump-guard.spec.ts); this pins that the
    // check before signing walks the unconfirmed spenders itself instead of
    // taking what the dialog read when it opened.
    const dir = 'src/app/features/dialogs/transaction-action-dialog/hooks';
    const check = liveCode(read(join(EXTENSION_ROOT, dir, 'use-bump-check.ts')));
    expect(check).toMatch(
      /readDescendants: \(\{ txid: replaced, outputs \}\) =>\s*readEvictableDescendants\(\s*replaced,\s*outputs\.length,\s*esploraDescendantPort\(bitcoinUrl\),\s*readOwnAddresses\s*\)/u
    );
    expect(check).not.toMatch(/useReplacementDescendants/u);
  });

  it('a fee bump takes the original from its bytes, never from the list of transactions', () => {
    // What counts as the original is unit-tested (read-original.spec.ts,
    // original-transaction.spec.ts); this pins that nothing else is read.
    const dir = 'src/app/features/dialogs/transaction-action-dialog/hooks';
    const hook = liveCode(read(join(EXTENSION_ROOT, dir, 'use-btc-increase-fee.ts')));
    expect(hook).toContain('export function useBtcIncreaseFee(txid: string) {');
    expect(hook).toContain('const originalRead = useOriginalTransaction(txid);');
    expect(hook).toContain('useBumpCheck(txid, originalRead, currentBitcoinAddress)');
    expect(hook).not.toMatch(/\bbtcTx\b|\bBitcoinTx\b|\bvout\.|scriptpubkey/u);
    const dialog = liveCode(read(join(EXTENSION_ROOT, dir, '../increase-btc-fee-dialog.tsx')));
    expect(dialog).toContain("const txid = useLocationStateWithCache('txid');");
    expect(dialog).toMatch(/<ReplacementOutputs\s*outputs=\{original\.outputs\}/u);
    expect(dialog).not.toMatch(/\bbtcTx\b|BitcoinTransactionItem/u);
    const check = liveCode(read(join(EXTENSION_ROOT, dir, 'use-bump-check.ts')));
    expect(check).toContain('readParents: coins => readCoinsOnNetwork(coins, signingNetwork),');
    expect(check).not.toMatch(/\bBitcoinTx\b/u);
  });

  it('the increase-fee hook gives every input the replacement sequence', () => {
    const src = read(
      join(
        EXTENSION_ROOT,
        'src/app/features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts'
      )
    );
    // The sequence (0xfffffffd: RBF, no BIP68 lock, nLockTime enforced) is
    // unit-tested in cat21-rbf-replacement.spec.ts; this pins that every input
    // of the replacement takes it.
    expect(src).toMatch(/const replacementSequence = replacementInputSequence\(\);/);
    expect(src).toMatch(/sequence: replacementSequence,/);
  });
});

describe("the wallet's request channels are its own, not Leather's", () => {
  /** The live `name = 'value'` lines of an enum (commented-out upstream lines skipped). */
  function enumValues(src: string, enumHead: string): Record<string, string> {
    const body = liveCode(
      src.slice(src.indexOf(enumHead), src.indexOf('}', src.indexOf(enumHead)))
    );
    return Object.fromEntries(
      [...body.matchAll(/^\s*(\w+) = '([^']+)',$/gm)].map(m => [m[1], m[2]])
    );
  }
  const LEATHER_DOM_EVENTS = [
    'request',
    'hiroWalletStacksAuthenticationRequest',
    'hiroWalletSignatureRequest',
    'hiroWalletStructuredDataSignatureRequest',
    'hiroWalletStacksTransactionRequest',
    'hiroWalletPsbtRequest',
  ];

  it('no DOM event the inpage script and content script share carries a Leather name', () => {
    // With real Leather next to it, a shared event would reach both wallets
    // (cat21-request-channel.spec.ts proves it for `request` on the real extension).
    const content = enumValues(
      read(join(EXTENSION_ROOT, 'src/shared/inpage-types.ts')),
      'export enum DomEventName {'
    );
    expect(Object.keys(content)).toEqual(['request']);
    // The inpage script fires `request` alone; the provider it adds fires none itself.
    const provider = findFiles([join(REPO_ROOT, 'packages/provider/src')], SOURCE_EXTS).filter(
      file => !/\.spec\.ts$/u.test(file)
    );
    for (const file of provider) expect(liveCode(read(file)), file).not.toMatch(/dispatchEvent/u);
    for (const value of Object.values(content)) expect(LEATHER_DOM_EVENTS).not.toContain(value);
  });

  it('the content script shows the Leather notice in the top frame only', () => {
    // It runs in every frame (all_frames); the notice belongs to the page, and
    // leather-notice.spec.ts / cat21-leather-notice.spec.ts pin its behaviour.
    const content = read(join(EXTENSION_ROOT, 'src/content-scripts/content-script.ts'));
    expect(content).toContain(
      'if (window.top === window) installLeatherNotice(document, chrome.storage.local);'
    );
  });

  it('inpage and content script send and listen on DomEventName.request', () => {
    const inpage = read(join(EXTENSION_ROOT, 'src/inpage/inpage.ts'));
    expect(inpage).toContain('new CustomEvent(DomEventName.request, { detail: rpcRequest })');
    const content = read(join(EXTENSION_ROOT, 'src/content-scripts/content-script.ts'));
    expect(content).toContain('document.addEventListener(DomEventName.request,');
  });
});

describe('HARD RULE: mint logic lives in the SDK, not inline in the wallet', () => {
  it('the wallet has NO inline mint-builder file (deleted; SDK is authority)', () => {
    expect(() =>
      read(join(EXTENSION_ROOT, 'src/background/cat21/builders/mint-builder.ts'))
    ).toThrow();
  });

  it('Cat21RpcService imports executeMint from ordpool-sdk/core', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    expect(src).toMatch(/executeMint[\s\S]{0,400}from\s+['"]ordpool-sdk\/core['"]/);
  });

  it('Cat21RpcService.mint body delegates to the SDK core executeMint (not a local build)', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    const match = src.match(/async mint\([\s\S]*?\)[^{]*\{([\s\S]*?)\n {2}\}\n/);
    expect(match).not.toBeNull();
    expect(match![1]).toMatch(/executeMint\(/);
  });

  it('Cat21RpcService.mint passes walletType=KnownOrdinalWalletType.cat21wallet', () => {
    // The cat21wallet path uses 0xfffffffd sequence in the SDK helper. If
    // a future refactor accidentally drops the walletType arg, the SDK
    // defaults to the non-cat21wallet path (0xfffffffe) and the 2024
    // Xverse-style breakage returns. Pin it positively here.
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    // At least two occurrences: mint + transfer.
    const matches = src.match(/walletType:\s*KnownOrdinalWalletType\.cat21wallet/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });
});

describe('HARD RULE: acceptBid signs ONLY input 0 (the seller cat input)', () => {
  // Each rpc method declares its `inputIndexes` choice in its call to
  // the shared `signAndBroadcast` helper; the helper threads that
  // verbatim into `signWithConfirmation` / `signSilently`. The pins
  // below check BOTH layers (the per-method declaration AND the
  // helper's pass-through), so a refactor cannot accidentally
  // decouple them.

  it('acceptBid body declares inputIndexes: [0] (not "all")', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    const match = src.match(/async acceptBid\([^)]*\)[^{]*\{([\s\S]*?)\n {2}\}\n/);
    expect(match).not.toBeNull();
    const body = match![1];
    expect(body).toMatch(/inputIndexes:\s*\[0\]/);
    // Strong negative: acceptBid must NOT pass 'all' anywhere.
    const allOccurrences = body.match(/'all'/g) ?? [];
    expect(allOccurrences.length).toBe(0);
  });

  it("mint hands executeMint the mode-aware SignPort (which signs 'all' inside the SDK)", () => {
    // Post-core-migration: the 'all' input-index for mint lives inside
    // the SDK's executeMint (it calls sign(psbt, 'all')). The wallet's
    // guarantee is that it hands executeMint the mode-aware SignPort.
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    const mintMatch = src.match(/async mint\([^)]*\)[^{]*\{([\s\S]*?)\n {2}\}\n/);
    expect(mintMatch).not.toBeNull();
    expect(mintMatch?.[1]).toMatch(/sign:\s*this\.signPort\(mode,\s*intent,/);
  });

  it('transfer hands executeTransfer the mode-aware SignPort (which signs all inputs in the SDK)', () => {
    // Post-core-migration: transfer signs every wallet-owned input inside
    // the SDK's executeTransfer (cat input 0 + funding 1..N). The wallet's
    // guarantee is that it hands executeTransfer the mode-aware SignPort.
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    const transferMatch = src.match(/async transfer\([\s\S]*?\)[^{]*\{([\s\S]*?)\n {2}\}\n/);
    expect(transferMatch).not.toBeNull();
    expect(transferMatch?.[1]).toMatch(/sign:\s*this\.signPort\(mode,\s*intent,/);
  });

  it('signAndBroadcast threads inputIndexes verbatim into both signers', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    expect(src).toMatch(/signWithConfirmation\([^)]*,\s*args\.inputIndexes\s*\)/);
    expect(src).toMatch(/signSilently\([^)]*args\.inputIndexes,\s*args\.purpose\s*\)/);
  });

  it('Cat21RpcDeps signWithConfirmation + signSilently carry an inputIndexes parameter', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    expect(src).toMatch(/signWithConfirmation\s*\([\s\S]*?inputIndexes:\s*'all'\s*\|\s*number\[\]/);
    expect(src).toMatch(/signSilently\s*\([\s\S]*?inputIndexes:\s*'all'\s*\|\s*number\[\]/);
  });
});

describe('HARD RULE: createAsk never builds a tx, never broadcasts, never signs', () => {
  it('Cat21RpcService.createAsk body does NOT call broadcast, signSilently, or signWithConfirmation', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    const match = src.match(/async createAsk\([^)]*\)[^{]*\{([\s\S]*?)\n {2}\}\n/);
    expect(match).not.toBeNull();
    const body = match![1];
    expect(body).not.toMatch(/this\.deps\.broadcast\s*\(/);
    expect(body).not.toMatch(/this\.deps\.signSilently\s*\(/);
    expect(body).not.toMatch(/this\.deps\.signWithConfirmation\s*\(/);
    expect(body).not.toMatch(/this\.deps\.recordSpend\s*\(/);
  });

  it('ask-builder source contains no PSBT construction primitives', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/builders/ask-builder.ts'));
    expect(src).not.toMatch(/btc\./); // No @scure/btc-signer use.
    expect(src).not.toMatch(/Transaction/);
    expect(src).not.toMatch(/toPSBT/);
    expect(src).not.toMatch(/addInput|addOutput/);
  });
});

describe('HARD RULE: transfer logic lives in the SDK, not inline in the wallet', () => {
  it('the wallet has NO inline transfer-builder file (deleted; SDK is authority)', () => {
    expect(() =>
      read(join(EXTENSION_ROOT, 'src/background/cat21/builders/transfer-builder.ts'))
    ).toThrow();
  });

  it('Cat21RpcService imports executeTransfer from ordpool-sdk/core', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    expect(src).toMatch(/executeTransfer[\s\S]{0,400}from\s+['"]ordpool-sdk\/core['"]/);
  });

  it('Cat21RpcService.transfer body delegates to the SDK core executeTransfer', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    const match = src.match(/async transfer\([\s\S]*?\)[^{]*\{([\s\S]*?)\n {2}\}\n/);
    expect(match).not.toBeNull();
    expect(match![1]).toMatch(/executeTransfer\(/);
  });

  it('Cat21RpcService.transfer passes walletType=KnownOrdinalWalletType.cat21wallet', () => {
    // The cat21wallet path uses 0xfffffffd sequence in the SDK helper. If
    // a future refactor accidentally drops the walletType arg, the SDK
    // defaults to the non-cat21wallet path (0xfffffffe), breaking our
    // own RBF flow. Pin it positively here.
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    expect(src).toMatch(/walletType:\s*KnownOrdinalWalletType\.cat21wallet/);
  });
});

describe('HARD RULE: every wallet SDK import comes from ordpool-sdk/core, not bare ordpool-sdk', () => {
  it('no source file imports from bare "ordpool-sdk" (must use /core to avoid Angular pull-in)', () => {
    const files = findFiles(
      [join(EXTENSION_ROOT, 'src'), join(REPO_ROOT, 'packages/services/src')],
      SOURCE_EXTS
    );
    // The services root is read: its SDK consumer is among the scanned files.
    expect(files).toContain(join(REPO_ROOT, 'packages/services/src/utxos/utxos.service.ts'));
    const offenders: string[] = [];
    for (const file of files) {
      const src = read(file);
      // Match real ES import/export forms only:
      //   import ... from 'ordpool-sdk'
      //   import 'ordpool-sdk'
      //   export ... from 'ordpool-sdk'
      // Each pattern requires the literal string at start-of-line (with
      // optional whitespace) so that the rule's own description text
      // inside this spec doesn't self-trip.
      const hasBareImport =
        /^\s*import[^'"]*['"]ordpool-sdk['"]/m.test(src) ||
        /^\s*export[^'"]*from\s+['"]ordpool-sdk['"]/m.test(src);
      if (hasBareImport) {
        offenders.push(relative(EXTENSION_ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('HARD RULE #10: one ordpool-sdk pin and one @scure/btc-signer across the workspace', () => {
  /**
   * The entries of the `packages:` list of pnpm-workspace.yaml. Comment and blank lines inside
   * the list are skipped; any other line the parser does not understand fails the test, so a
   * package is never dropped silently. Accepts 'single', "double" and unquoted entries.
   */
  function workspaceGlobs(): string[] {
    const lines = read(join(REPO_ROOT, 'pnpm-workspace.yaml')).split('\n');
    const start = lines.indexOf('packages:');
    expect(start, 'pnpm-workspace.yaml has a top-level packages: list').toBeGreaterThanOrEqual(0);
    const globs: string[] = [];
    const rest = lines.slice(start + 1);
    // A list item at column 0 belongs to no key this parser reads, wherever it stands.
    expect(
      rest.filter(line => line.startsWith('-')),
      'pnpm-workspace.yaml has a list item at column 0 after packages:'
    ).toEqual([]);
    for (const line of rest) {
      // The list ends at the next top-level key.
      if (/^\S/u.test(line) && !line.startsWith('#')) break;
      const trimmed = line.trim();
      if (trimmed === '' || trimmed.startsWith('#')) continue;
      const entry = /^- (?:'([^']+)'|"([^"]+)"|([^\s'"#]+))(?:\s+#.*)?$/u.exec(trimmed);
      expect(entry, `pnpm-workspace.yaml packages line not understood: ${line}`).not.toBeNull();
      const glob = entry?.[1] ?? entry?.[2] ?? entry?.[3] ?? '';
      // Only `dir` and `dir/*` are understood: no `**`, negation, `./` prefix, trailing `/`,
      // bare `*`, inner `*` or the glob characters `?{}[]`.
      expect(glob, `pnpm-workspace.yaml packages entry not understood: ${line}`).not.toMatch(
        /\*\*|^!|^\.\/|\/$|^\*$|[?{}[\]]|\*(?!$)|[^/]\*$/u
      );
      globs.push(glob);
    }
    expect(globs.length).toBeGreaterThan(0);
    return globs;
  }

  /**
   * Every workspace package directory: the root, each child directory of a `dir/*` entry that
   * holds a package.json, and each literal `dir` entry, which must hold one.
   */
  function workspacePackageDirs(): string[] {
    return [
      '.',
      ...workspaceGlobs().flatMap(glob => {
        if (!glob.endsWith('/*')) {
          expect(existsSync(join(REPO_ROOT, glob, 'package.json')), glob).toBe(true);
          return [glob];
        }
        const parent = glob.slice(0, -2);
        return readdirSync(join(REPO_ROOT, parent))
          .map(name => `${parent}/${name}`)
          .filter(dir => existsSync(join(REPO_ROOT, dir, 'package.json')));
      }),
    ];
  }

  /** Every key and string value in a parsed manifest, with its path. */
  function manifestEntries(
    value: unknown,
    path: string[] = []
  ): { path: string[]; key?: string; text: string }[] {
    if (typeof value === 'string') return [{ path, text: value }];
    if (typeof value !== 'object' || value === null) return [];
    if (Array.isArray(value)) {
      return value.flatMap((item, index) => manifestEntries(item, [...path, String(index)]));
    }
    return Object.entries(value).flatMap(([key, item]) => [
      { path: [...path, key], key, text: key },
      ...manifestEntries(item, [...path, key]),
    ]);
  }

  interface ManifestFact {
    dir: string;
    where: string;
    value: unknown;
  }

  /** Each workspace manifest's entries keyed `name`, with every other mention of `name` collected. */
  function manifestFacts(name: string): { declared: ManifestFact[]; unexpected: string[] } {
    const declared: ManifestFact[] = [];
    const unexpected: string[] = [];
    const dirs = workspacePackageDirs();
    expect(dirs).toContain('tools');
    for (const dir of dirs) {
      const parsed: unknown = JSON.parse(read(join(REPO_ROOT, dir, 'package.json')));
      const keyed = new Map<string, unknown>();
      collectKeyed(parsed, name, [], keyed);
      for (const [where, value] of keyed) declared.push({ dir, where, value });
      for (const entry of manifestEntries(parsed)) {
        if (!entry.text.includes(name)) continue;
        const where = entry.path.join('.');
        // The key itself and its value are the declaration, checked by the caller.
        if (keyed.has(where)) continue;
        // pnpm's list of packages allowed to run install scripts names the package, not a pin.
        if (entry.path.at(-2) === 'onlyBuiltDependencies' && entry.text === name) continue;
        unexpected.push(`${dir}/package.json ${where}: ${entry.text}`);
      }
    }
    return { declared, unexpected };
  }

  /** Every value under a key exactly `name`, by its dotted path. */
  function collectKeyed(
    value: unknown,
    name: string,
    path: string[],
    out: Map<string, unknown>
  ): void {
    if (typeof value !== 'object' || value === null) return;
    const entries = Array.isArray(value)
      ? value.map((item, index): [string, unknown] => [String(index), item])
      : Object.entries(value);
    for (const [key, item] of entries) {
      if (key === name) out.set([...path, key].join('.'), item);
      collectKeyed(item, name, [...path, key], out);
    }
  }

  it('every ordpool-sdk entry in every workspace package.json pins the same full 40-character sha', () => {
    const { declared, unexpected } = manifestFacts('ordpool-sdk');
    expect(unexpected).toEqual([]);
    expect(declared.map(fact => `${fact.dir} ${fact.where}`).sort()).toEqual([
      'apps/extension dependencies.ordpool-sdk',
      'packages/services dependencies.ordpool-sdk',
    ]);
    for (const { value } of declared) {
      expect(value).toMatch(/^github:ordpool-space\/ordpool-sdk#[0-9a-f]{40}$/u);
    }
    expect(new Set(declared.map(fact => fact.value)).size).toBe(1);
  });

  it('every workspace package.json that declares @scure/btc-signer declares exactly 1.6.0', () => {
    const { declared, unexpected } = manifestFacts('@scure/btc-signer');
    expect(unexpected).toEqual([]);
    expect(declared.length).toBeGreaterThan(0);
    for (const { dir, where, value } of declared) {
      expect(value, `${dir}/package.json ${where}`).toBe('1.6.0');
    }
  });

  it('every package that declares ordpool-sdk pins its peer @scure/btc-signer itself, at 1.6.0', () => {
    const sdkDirs = new Set(manifestFacts('ordpool-sdk').declared.map(fact => fact.dir));
    expect(sdkDirs.size).toBeGreaterThan(0);
    const signer = manifestFacts('@scure/btc-signer').declared;
    for (const dir of sdkDirs) {
      expect(
        signer.filter(fact => fact.dir === dir && fact.where === 'dependencies.@scure/btc-signer'),
        `${dir}/package.json dependencies`
      ).toEqual([{ dir, where: 'dependencies.@scure/btc-signer', value: '1.6.0' }]);
    }
  });

  it('the lockfile resolves ordpool-sdk only at the manifests sha, and the workspace file overrides nothing', () => {
    const pins = new Set(manifestFacts('ordpool-sdk').declared.map(fact => fact.value));
    expect(pins.size).toBe(1);
    const lock = read(join(REPO_ROOT, 'pnpm-lock.yaml'));
    // Every sha the lockfile names for the SDK: specifiers (`ordpool-sdk#<sha>`) and tarballs
    // (`ordpool-sdk/tar.gz/<sha>`).
    const lockShas = Array.from(
      lock.matchAll(/ordpool-sdk(?:#|\/tar\.gz\/)([0-9a-zA-Z]+)/gu),
      match => `github:ordpool-space/ordpool-sdk#${match[1]}`
    );
    expect(lockShas.length).toBeGreaterThan(0);
    expect(new Set(lockShas)).toEqual(pins);
    // pnpm reads overrides and catalogs from pnpm-workspace.yaml too; none is set here.
    const workspace = read(join(REPO_ROOT, 'pnpm-workspace.yaml'));
    expect(
      workspace.split('\n').filter(line => /^["']?(overrides|catalogs?)["']?\s*:/u.test(line))
    ).toEqual([]);
  });

  it('the lockfile resolves @scure/btc-signer, the SDK peer, only at 1.6.0', () => {
    const lock = read(join(REPO_ROOT, 'pnpm-lock.yaml'));
    const versions = new Set(
      Array.from(lock.matchAll(/@scure\/btc-signer@([^\s():'"]+)/gu), match => match[1])
    );
    expect([...versions]).toEqual(['1.6.0']);
    // Every peer context of the SDK names its @scure/btc-signer.
    const sdkContexts = Array.from(
      lock.matchAll(/^ {2}ordpool-sdk@https:[^\n]*$/gmu),
      match => match[0]
    ).filter(line => line.includes('('));
    expect(sdkContexts.length).toBeGreaterThan(0);
    for (const context of sdkContexts) {
      expect(context).toContain('(@scure/btc-signer@1.6.0)');
    }
  });
});

describe('HARD RULE: every cat21_* RPC method has a documented SDK / wallet handler binding', () => {
  // Round-2 audit Finding 6 asked the wallet-side architecture spec to
  // require that every name in KnownCat21RpcMethod has a matching SDK
  // module-level export. Concretely: when someone adds a fifth cat21_*
  // action, this spec goes red until they wire it through to either an
  // SDK helper or a documented wallet-local builder.
  //
  // The contract is hardcoded here as a table: the spec is the
  // source of truth for "what RPC methods exist + what each one is
  // bound to". A new method without a row fails the iteration; an old
  // method whose binding drifts (the imported SDK symbol disappears,
  // the wallet-local file is deleted) fails the per-row assertions.

  interface Cat21RpcMethodBinding {
    /** Wire-level method name (matches MCP tool name + chrome.runtime message type). */
    methodName:
      | 'cat21_mint'
      | 'cat21_transfer'
      | 'cat21_create_ask'
      | 'cat21_accept_bid'
      | 'cat21_place_bid';
    /** Cat21RpcService method that handles it. */
    serviceMethod: 'mint' | 'transfer' | 'createAsk' | 'acceptBid' | 'placeBid';
    /**
     * Either an SDK symbol the service imports from `ordpool-sdk/core`,
     * OR a path to a wallet-local builder file. SDK is preferred per the
     * "concentrate logic in the SDK" workspace rule; wallet-local is
     * acceptable when the SDK has no equivalent yet (currently:
     * ask-builder for create_ask, accept-bid-validator wrapper
     * for accept_bid which delegates to the SDK validator via the
     * Cat21RpcDeps.validateBidPsbt callback).
     */
    handlerBinding:
      | { kind: 'sdk-symbol'; symbol: string }
      | { kind: 'wallet-local-file'; relativePath: string }
      | { kind: 'dep-callback'; depName: string };
  }

  const KNOWN_CAT21_RPC_METHODS: Cat21RpcMethodBinding[] = [
    {
      methodName: 'cat21_mint',
      serviceMethod: 'mint',
      handlerBinding: { kind: 'sdk-symbol', symbol: 'executeMint' },
    },
    {
      methodName: 'cat21_transfer',
      serviceMethod: 'transfer',
      handlerBinding: { kind: 'sdk-symbol', symbol: 'executeTransfer' },
    },
    {
      methodName: 'cat21_create_ask',
      serviceMethod: 'createAsk',
      // create_ask publishes a structured ask, NOT a PSBT. The
      // SDK's buildCat21BidPsbt is the BUYER-side builder (used
      // by cat21.space or any non-wallet buyer), not the seller-side
      // ask publisher we run here.
      handlerBinding: {
        kind: 'wallet-local-file',
        relativePath: 'src/background/cat21/builders/ask-builder.ts',
      },
    },
    {
      methodName: 'cat21_accept_bid',
      serviceMethod: 'acceptBid',
      // accept-bid signs an inbound buyer-built PSBT. The validation
      // delegates to the SDK's validateCat21BidPsbt via the
      // Cat21RpcDeps.validateBidPsbt callback (so the wallet
      // stays untyped against ordpool-sdk's exports here). The
      // wallet-local accept-bid-validator file wraps the call.
      handlerBinding: {
        kind: 'dep-callback',
        depName: 'validateBidPsbt',
      },
    },
    {
      methodName: 'cat21_place_bid',
      serviceMethod: 'placeBid',
      // place_bid is the BUYER side: the SDK core's createBid (distinct
      // from this service's createAsk, the seller's ask)
      // does content-checked funding selection + buyer-signs the bid;
      // the wallet POSTs it to the orderbook as a bid (postBid dep-callback).
      handlerBinding: { kind: 'sdk-symbol', symbol: 'createBid' },
    },
  ];

  it('the table covers all five wallet RPC methods (no more, no less)', () => {
    const names = KNOWN_CAT21_RPC_METHODS.map(m => m.methodName).sort();
    expect(names).toEqual([
      'cat21_accept_bid',
      'cat21_create_ask',
      'cat21_mint',
      'cat21_place_bid',
      'cat21_transfer',
    ]);
  });

  it.each(KNOWN_CAT21_RPC_METHODS)(
    'Cat21RpcService implements the $serviceMethod method for $methodName',
    binding => {
      const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
      // Allow the method to be async (which it is for all four today)
      // OR sync (so a future contributor doesn't break the spec on a
      // stylistic refactor).
      const methodRegex = new RegExp(`\\b(async\\s+)?${binding.serviceMethod}\\s*\\(`);
      expect(src).toMatch(methodRegex);
    }
  );

  it.each(KNOWN_CAT21_RPC_METHODS)(
    '$methodName binding is wired ($handlerBinding.kind)',
    binding => {
      if (binding.handlerBinding.kind === 'sdk-symbol') {
        // SDK-symbol bindings: the service imports the symbol from
        // 'ordpool-sdk/core' AND the corresponding service method body
        // references it.
        const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
        const sym = binding.handlerBinding.symbol;
        // Import statement contains the symbol and resolves through
        // 'ordpool-sdk/core'.
        expect(src).toMatch(new RegExp(`${sym}[\\s\\S]{0,400}from\\s+['"]ordpool-sdk/core['"]`));
        // The corresponding method body actually calls it.
        const methodMatch = src.match(
          new RegExp(
            `\\b(?:async\\s+)?${binding.serviceMethod}\\([\\s\\S]*?\\)[^{]*\\{([\\s\\S]*?)\\n {2}\\}\\n`
          )
        );
        expect(methodMatch).not.toBeNull();
        expect(methodMatch![1]).toMatch(new RegExp(`${sym}\\(`));
      } else if (binding.handlerBinding.kind === 'wallet-local-file') {
        // Wallet-local-file bindings: the named file must exist.
        const path = join(EXTENSION_ROOT, binding.handlerBinding.relativePath);
        expect(() => read(path)).not.toThrow();
      } else {
        // Dep-callback bindings: the Cat21RpcDeps interface MUST declare
        // the callback, and the service method body MUST call it through
        // `this.deps.<depName>(`.
        const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
        const dep = binding.handlerBinding.depName;
        // Interface declaration.
        expect(src).toMatch(new RegExp(`${dep}\\s*\\(`));
        // Method body call site.
        const methodMatch = src.match(
          new RegExp(
            `\\b(?:async\\s+)?${binding.serviceMethod}\\([\\s\\S]*?\\)[^{]*\\{([\\s\\S]*?)\\n {2}\\}\\n`
          )
        );
        expect(methodMatch).not.toBeNull();
        // Allow either direct dep usage or wrapper helper that uses it.
        const accessesDep =
          new RegExp(`this\\.deps\\.${dep}\\b`).test(methodMatch![1]) ||
          new RegExp(`${dep}\\b`).test(methodMatch![1]);
        expect(accessesDep).toBe(true);
      }
    }
  );

  it('AgentActionKind on the SDK side uses the literal four wallet RPC names', () => {
    // Pins that the SDK's policy gate `kind` union is the identity
    // function of the wallet's RPC method names. A future SDK rename
    // (e.g. back to 'mint' / 'sell-accept') turns this red.
    //
    // Reads the SHA-pinned SDK from `node_modules/ordpool-sdk/dist/` (the SDK
    // collapsed its dist-core build into a single dist/; the .d.ts is emitted
    // there by the install-time prepare build; safe to read at test time).
    // The pre-SHA-pin path `../ordpool-sdk/src/agent-mode/agent-policy.types.ts`
    // would only work on a maintainer's disk; CI doesn't have the
    // sibling-repo clone.
    const src = read(
      join(EXTENSION_ROOT, 'node_modules/ordpool-sdk/dist/agent-mode/agent-policy.types.d.ts')
    );
    expect(src).toMatch(/'cat21_mint'/);
    expect(src).toMatch(/'cat21_transfer'/);
    expect(src).toMatch(/'cat21_create_ask'/);
    expect(src).toMatch(/'cat21_accept_bid'/);
    // Negative: the old names are gone.
    expect(src).not.toMatch(/['"]sell-accept['"]/);
  });
});

describe('HQ: a balance that could not be read is unknown, never 0', () => {
  it('no screen reads the balance with the 0 fallback', () => {
    // Any live mention counts, so an aliased import is caught as well as a call.
    const users = findFiles([join(EXTENSION_ROOT, 'src')], SOURCE_EXTS)
      .filter(file => !file.endsWith('.spec.ts') && !file.endsWith('.spec.tsx'))
      .filter(file => /\buseCurrentBtcBalanceWithFallback\b/u.test(liveCode(read(file))))
      .map(file => relative(EXTENSION_ROOT, file))
      .sort();
    expect(users).toEqual([]);
  });

  it('the comment filter keeps a live call and drops a commented one', () => {
    const probe = [
      '/* const { btc } = useCurrentBtcBalanceWithFallback(); */',
      '  // useCurrentBtcBalanceWithFallback();',
      'const live = useCurrentBtcBalanceWithFallback();',
    ].join('\n');
    expect(liveCode(probe).match(/useCurrentBtcBalanceWithFallback\(/gu)).toHaveLength(1);
  });
});

describe('HARD RULE #2: no spend auto-spends a coin that is not proven clean', () => {
  const SRC = join(EXTENSION_ROOT, 'src');
  const MODULE = 'app/features/plain-send-coins/';
  // Every plain-send surface: selection, max, fees, custom fee, validation,
  // the dApp sendTransfer. Each reads its coins from MODULE and nothing else.
  const PLAIN_SEND_CONSUMERS = [
    'app/pages/send/send-crypto-asset-form/form/btc/use-btc-send-form.tsx',
    'app/pages/send/send-crypto-asset-form/form/btc/btc-send-form.tsx',
    'app/pages/send/send-crypto-asset-form/form/btc/btc-choose-fee.tsx',
    'app/pages/send/send-crypto-asset-form/family/bitcoin/components/bitcoin-send-max-button.tsx',
    'app/components/bitcoin-fees-list/use-bitcoin-fees-list.ts',
    'app/features/fee-editor/bitcoin/bitcoin-fees-loader.tsx',
    'app/components/bitcoin-custom-fee/hooks/use-bitcoin-custom-fee.tsx',
    'app/features/bitcoin-choose-fee/hooks/use-validate-bitcoin-spend.ts',
    'app/features/bitcoin-choose-fee/bitcoin-choose-fee.tsx',
    'app/components/loaders/bitcoin-utxos-loader.tsx',
    'app/pages/rpc-send-transfer/rpc-send-transfer-container.tsx',
  ];

  it('CLAUDE.md states the rule and names the one source module', () => {
    const claude = read(join(REPO_ROOT, 'CLAUDE.md'));
    expect(claude).toMatch(/## HARD RULE #2: No spend auto-spends a coin that is not proven clean/);
    expect(claude).toContain(
      'Plain sends read their coins only from `app/features/plain-send-coins/`'
    );
    expect(claude).toMatch(
      /\| cat UTXO in BTC send \| refused \| `apps\/extension\/src\/app\/features\/plain-send-coins\/` \|/
    );
  });

  it('every user of the coins is listed; one with a button has its place in checked-again.spec.tsx', () => {
    // `usePlainSendCoins` turns the buttons of a send off while coins are read
    // again. A new form with a button goes into the table of that spec and here.
    const users = findFiles([join(SRC, 'app')], ['.ts', '.tsx'])
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      .filter(file =>
        /\b(?:usePlainSendCoins|useSignedInputContents)\(/u.test(liveCode(read(file)))
      )
      .map(file => relative(join(SRC, 'app'), file));
    expect(users.sort()).toEqual([
      'components/bitcoin-custom-fee/bitcoin-custom-fee-input.tsx',
      'components/bitcoin-custom-fee/hooks/use-bitcoin-custom-fee.tsx',
      'components/loaders/bitcoin-utxos-loader.tsx',
      'features/bitcoin-choose-fee/bitcoin-choose-fee.tsx',
      'features/bitcoin-choose-fee/hooks/use-validate-bitcoin-spend.ts',
      'features/plain-send-coins/psbt-signed-inputs-content.tsx',
      'features/plain-send-coins/use-plain-send-coins.ts',
      'pages/rpc-send-transfer/rpc-send-transfer-container.tsx',
      'pages/rpc-send-transfer/rpc-send-transfer.tsx',
      'pages/send/send-crypto-asset-form/components/recipient-accounts-dialog/active-account-send-balance.tsx',
      'pages/send/send-crypto-asset-form/family/bitcoin/components/bitcoin-send-max-button.tsx',
      'pages/send/send-crypto-asset-form/form/btc/btc-choose-fee.tsx',
      'pages/send/send-crypto-asset-form/form/btc/use-btc-send-form.tsx',
      'pages/send/send-crypto-asset-form/form/btc/use-confirm-reviewed-send.ts',
    ]);
  });

  it('no plain-send consumer reads `utxos.available`; each reads the one source', () => {
    const readsAvailable = PLAIN_SEND_CONSUMERS.filter(file =>
      /\.available\b/u.test(liveCode(read(join(SRC, file))))
    );
    expect(readsAvailable).toEqual([]);
    const missesSource = PLAIN_SEND_CONSUMERS.filter(
      file => !liveCode(read(join(SRC, file))).includes(`@app/features/plain-send-coins/`)
    );
    expect(missesSource).toEqual([]);
  });

  it('no screen prices a plain send over the account set through the services fee quote', () => {
    // `BitcoinTransactionFeesService` runs coin selection over the account's
    // whole `available` set (`BitcoinCoinSelectionService`).
    const users = findFiles([SRC], SOURCE_EXTS)
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      // The hook's own definition, which nothing calls.
      .filter(file => !file.endsWith('query/bitcoin/fees/bitcoin-transaction-fees.hooks.ts'))
      .filter(file =>
        /\b(useBitcoinTransactionFees|createBitcoinTransactionFeesQueryConfig|getBitcoinTransactionFeesService|getBitcoinCoinSelectionService)\(/u.test(
          liveCode(read(file))
        )
      )
      .map(file => relative(SRC, file));
    expect(users).toEqual([]);
  });

  it('the source reads the payment descriptor only and leaves taproot coins out', () => {
    const hook = liveCode(read(join(SRC, MODULE, 'use-plain-send-coins.ts')));
    expect(hook).toMatch(/useCurrentNativeSegwitUtxos\(\)/);
    expect(hook).not.toMatch(/useCurrentUtxos\(\)/);
    const model = liveCode(read(join(SRC, MODULE, 'plain-send-coins.model.ts')));
    expect(model).toMatch(/coins\.filter\(coin => !isTaprootAddress\(coin\.address\)\)/);
  });

  it('the content indexes are configured per network in one place', () => {
    const offenders = findFiles([join(SRC, 'app')], SOURCE_EXTS)
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      .filter(file => file.includes(MODULE.slice(0, -1)))
      .filter(file => !file.endsWith('content-index-endpoints.ts'))
      .filter(file => /\b(?:serverFor|requireServerFor)\('cat21-ord'/u.test(liveCode(read(file))))
      .map(file => relative(SRC, file));
    expect(offenders).toEqual([]);
  });

  it('the cat actions fund from `available` + `protected` through one helper', () => {
    const helper = liveCode(read(join(SRC, 'app/pages/cat21-confirm/cat21-rpc-deps.helper.ts')));
    expect(helper).toMatch(/totals\.protected/);
    for (const file of [
      'app/pages/cat21-confirm/use-cat21-rpc-deps.ts',
      'background/background.ts',
    ]) {
      const src = liveCode(read(join(SRC, file)));
      expect(src).toMatch(/catFundingCoins\(/);
      expect(src).not.toMatch(/\.available\.map\(/);
    }
  });

  it('getUtxoTotals folds protectedUtxos into unspendableUtxos, and the balance counts them once', () => {
    // The protected bucket exists in UtxoTotals and gets populated when the
    // cat probe names a cat or cannot check a coin. getUtxoTotals puts it into
    // `unspendable`, so coin selection never sees those UTXOs, and the BTC
    // balance sums `unspendable` alone, so each held-back coin lowers the
    // available balance once.
    const utxosService = read(join(REPO_ROOT, 'packages/services/src/utxos/utxos.service.ts'));
    expect(utxosService).toMatch(/protected/);
    expect(utxosService).toMatch(/fetchCatBearingUtxoIds/);

    // Live code only: the upstream bodies kept as comments must not satisfy it.
    const utils = liveCode(read(join(REPO_ROOT, 'packages/services/src/utxos/utxos.utils.ts')));
    expect(utils).toMatch(
      /const unspendableUtxos = selectUniqueUtxoIds\(\[[^\]]*\.\.\.protectedUtxos[^\]]*\]\)/
    );
    expect(utils).toMatch(/filterOutMatchesAnyUtxoId\(unspendableUtxos\)/);

    const balances = liveCode(
      read(join(REPO_ROOT, 'packages/services/src/balances/btc-balances.service.ts'))
    );
    expect(balances).toContain("createMoney(sumUtxoValues(utxos.unspendable), 'BTC')");
    expect(balances).not.toMatch(/\.\.\.utxos\.protected/);
  });
});

describe('HARD RULE #5: comments in upstream files stay; HACK markers carve out our edits', () => {
  it('every modification to upstream files is annotated with a HACK -- Cat21 marker', () => {
    // Sample of files we touched: the comment marker must appear.
    const touchedFiles = [
      'apps/extension/src/background/messaging/rpc-message-handler.ts',
      'apps/extension/src/app/routes/app-routes.tsx',
      'apps/extension/scripts/generate-manifest.js',
      'packages/provider/src/index.ts',
      'packages/services/src/utxos/utxos.service.ts',
    ];
    for (const rel of touchedFiles) {
      const src = read(join(REPO_ROOT, rel));
      expect({ file: rel, hasHackMarker: /HACK\s*--\s*Cat21/i.test(src) }).toEqual({
        file: rel,
        hasHackMarker: true,
      });
    }
  });
});

describe('iter 10: per-account agent-policy slice + dispatcher deps', () => {
  it('the agent-policy slice holds the expected state shape, and nothing changes it', () => {
    // Pins the iter 10a contract: changing the slice shape (adding a
    // policy field, renaming a key) must visibly touch this spec: the
    // limits and the ledger read it once, when they move out of it.
    const src = read(
      join(REPO_ROOT, 'apps/extension/src/app/store/agent-policy/agent-policy.slice.ts')
    );
    // The two state buckets keyed by accountId.
    expect(src).toMatch(/policies:\s*Record<string,\s*AgentPolicy>/);
    expect(src).toMatch(
      /spentToday:\s*Record<string,\s*\{\s*sats:\s*number;\s*dayKey:\s*string\s*\}>/
    );
    expect(src).toMatch(/reducers:\s*\{\}/);
  });

  it('the slice is registered in the root reducer under `agentPolicy`', () => {
    // The wallet's `RootState` shape carries `agentPolicy`. The limits move from
    // there into their own key once (`background/cat21/agent-limits.ts`); without
    // this wire-up redux-persist would drop them before they have moved.
    const src = read(join(REPO_ROOT, 'apps/extension/src/app/store/index.ts'));
    expect(src).toMatch(/import\s+\{\s*agentPolicySlice\s*\}/);
    expect(src).toMatch(/agentPolicy:\s*ReturnType<typeof agentPolicySlice\.reducer>/);
    expect(src).toMatch(/agentPolicy:\s*agentPolicySlice\.reducer/);
  });

  it('a new part of the stored wallet state needs a decision where it is stored', () => {
    const source = liveCode(read(join(EXTENSION_ROOT, 'src/shared/storage/redux-persist.ts')));
    const list = /\bwhitelist: \[([^\]]*)\]/u.exec(source)?.[1] ?? '';
    expect([...list.matchAll(/'([^']+)'/gu)].map(([, part]) => part).sort()).toEqual([
      'active',
      // The limits have an entry of their own (`agent-limits-keys.ts`).
      'agentPolicy',
      'analytics',
      'chains',
      'keychains',
      'manageTokens',
      'networks',
      'settings',
      'softwareKeys',
      'wallets',
    ]);
  });

  it('the limits have one place and one writer, the service worker', () => {
    const src = join(EXTENSION_ROOT, 'src');
    function filesNaming(pattern: RegExp) {
      return findFiles([src], ['.ts', '.tsx'])
        .filter(file => !/\.spec\.tsx?$/u.test(file))
        .filter(file => pattern.test(liveCode(read(file))))
        .map(file => file.slice(src.length + 1))
        .sort();
    }
    const slice = 'app/store/agent-policy/agent-policy.slice.ts';
    const hooks = 'app/store/agent-policy/agent-policy.hooks.ts';
    const reading = 'app/store/agent-policy/use-agent-limits.ts';
    const keys = 'shared/storage/agent-limits-keys.ts';
    const messages = 'shared/cat21-limits-messages.ts';
    const store = 'background/cat21/agent-limits.ts';
    const background = 'background/background.ts';
    // Who names the keys: the store writes them, a page only listens for a change,
    // removing the wallet empties them. No content script does.
    expect(
      filesNaming(
        /AGENT_LIMITS_KEY|AGENT_MODE_OFF_KEY|agentModeOffKey|cat21:agent-|cat21-agent-mode-off/u
      )
    ).toEqual([
      reading,
      store,
      // Tells an agent call that limits changed.
      'background/cat21/wallet-change-mark.ts',
      keys,
      'shared/storage/goes-with-wallet.ts',
    ]);
    expect(filesNaming(/\bnoAgentLimits\b/u)).toEqual([
      store,
      keys,
      'shared/storage/goes-with-wallet.ts',
    ]);
    expect(liveCode(read(join(src, reading)))).not.toMatch(/storage\.(local|session)/u);
    // One instance, so there is one order of saves.
    expect(filesNaming(/\bcreateAgentLimits\(/u)).toEqual([background, store]);
    const wiring = liveCode(read(join(src, background)));
    expect(wiring.match(/\bcreateAgentLimits\(/gu)).toHaveLength(1);
    expect(wiring).toMatch(/^const agentLimits = createAgentLimits\(/mu);
    // Saves of limits and bookings of a spend share one order.
    expect(wiring).toContain('const limitsAndSpendInTurn = createOneAtATime();');
    expect(wiring).toMatch(
      /= createSpendLedger\(\{[^}]*\boneAtATime: limitsAndSpendInTurn,\s*\}\)/u
    );
    expect(wiring).toMatch(/= createAgentLimits\(\{[^}]*\boneAtATime: limitsAndSpendInTurn,/u);
    expect(wiring.match(/\blimitsAndSpendInTurn\b/gu)).toHaveLength(3);
    // Every page saves through one hook, and reads through another.
    expect(filesNaming(/\baskToSaveLimits\b/u)).toEqual([hooks, messages]);
    expect(filesNaming(/\baskForLimits\b/u)).toEqual([
      'app/pages/cat21-confirm/use-cat21-rpc-deps.ts',
      reading,
      messages,
    ]);
    expect(filesNaming(/\buseSaveAgentPolicyFor\b/u)).toEqual([
      'app/pages/cat21-agent-policy-wizard/cat21-agent-policy-wizard.tsx',
      hooks,
    ]);
    // Only what moves the limits out of the stored state, once, reads them there.
    expect(filesNaming(/\bagentPolicy\b(?!\.(agentMode|evaluateAgentPolicy))/u)).toEqual([
      'app/pages/cat21-confirm/use-cat21-rpc-deps.ts',
      slice,
      'app/store/index.ts',
      store,
      'background/cat21/spend-ledger.ts',
      'shared/storage/redux-persist.ts',
    ]);
    // The first is a local name, no state.
    expect(liveCode(read(join(src, 'app/pages/cat21-confirm/use-cat21-rpc-deps.ts')))).not.toMatch(
      /getState|useSelector|useStore/u
    );
  });

  it('agent mode is turned off in one way, which counts at once', () => {
    const src = join(EXTENSION_ROOT, 'src');
    const store = liveCode(read(join(src, 'background/cat21/agent-limits.ts')));
    function count(pattern: RegExp) {
      return [...store.matchAll(pattern)].length;
    }
    // Off is noted before anything is awaited, and in this one function.
    expect(store).toMatch(
      /async function turningOffAtOnce\([^{]*\): Promise<SavedLimits> \{\s*turningOff\.push\(accountId\);\s*changes \+= 1;\s*try \{\s*await writeOff\(accountId, true\)/u
    );
    expect(count(/turningOff\.push\(/gu)).toBe(1);
    // One function writes the entry for off: at once, and again in its turn.
    expect(count(/\[agentModeOffKey\(\w+\)\]:/gu)).toBe(1);
    expect(count(/writeOff\(accountId, true\)/gu)).toBe(2);
    // Whatever turns it off goes through it, limits saved as off included.
    expect(store).toMatch(
      /if \(isAgentModeOn\(limits\)\) \{\s*const markAtClick = [^;]*;\s*markAtClick\.catch\([^;]*;\s*return oneAtATime\(\(\) => saveOn\([^;]*;\s*\}\s*const off = \{ \.\.\.limits, enabled: false \};\s*return turningOffAtOnce\(/u
    );
    expect(store).toMatch(
      /turnOff\(accountId: string\): Promise<SavedLimits> \{\s*return turningOffAtOnce\(/u
    );
    expect(count(/\bsaveOff\(/gu)).toBe(2);
    expect(count(/\bconfirmOff\(/gu)).toBe(2);
    // A page asks for it through one hook.
    const asking = findFiles([src], ['.ts', '.tsx'])
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      .filter(file => /\baskToTurnAgentModeOff\b/u.test(liveCode(read(file))))
      .map(file => file.slice(src.length + 1))
      .sort();
    expect(asking).toEqual([
      'app/store/agent-policy/agent-policy.hooks.ts',
      'shared/cat21-limits-messages.ts',
    ]);
  });

  it('a window puts an action to the stored limits before it signs or publishes', () => {
    const deps = liveCode(
      read(join(EXTENSION_ROOT, 'src/app/pages/cat21-confirm/use-cat21-rpc-deps.ts'))
    );
    expect(deps).toMatch(
      /async function assertMayPublish\(\) \{\s*await agentPolicy\.assertStillAllowed\(\);\s*await askIfInUse\(/u
    );
    expect(deps).toMatch(
      /await assertMayPublish\(\);\s*await requestGateRef\.current\.claim\(null\);\s*await publishAskWithSession\(/u
    );
    expect(deps).toMatch(/confirmAskPublication: assertMayPublish,/u);
  });

  it('only the service worker answers on the limits port, and only its own pages', () => {
    const src = join(EXTENSION_ROOT, 'src');
    expect(liveCode(read(join(src, 'background/background.ts')))).toMatch(
      /if \(port\.name !== CAT21_LIMITS_PORT\) return;\s*answerCat21LimitsPort\(port, \{\s*isOwnPage: s => isOwnExtensionPageSender\(/u
    );
    expect(liveCode(read(join(src, 'background/cat21/answer-limits-port.ts')))).toMatch(
      /if \(!wires\.isOwnPage\(sender\)\) return \{ refused: 'sender-refused' \};\s*const request/u
    );
    expect(liveCode(read(join(src, 'shared/analytics/session-duration-tracking.ts')))).toMatch(
      /if \(port\.name === CAT21_LIMITS_PORT\) return;/u
    );
  });

  it('the makeAgentPolicyDeps factory translates Cat21Intent → AgentActionContext', () => {
    // The mode resolver passes `Cat21Intent` to `evaluateAgentPolicy`.
    // The SDK's `evaluateAgentPolicy` consumes `AgentActionContext`.
    // The wallet's agent-policy-deps factory owns that translation:
    // any future change to either union shape must update the
    // translation OR this spec catches the desync.
    const src = read(join(REPO_ROOT, 'apps/extension/src/background/cat21/agent-policy-deps.ts'));
    // The four intent-kind branches in the translator.
    expect(src).toMatch(/case\s+'cat21_mint':/);
    expect(src).toMatch(/case\s+'cat21_transfer':/);
    expect(src).toMatch(/case\s+'cat21_create_ask':/);
    expect(src).toMatch(/case\s+'cat21_accept_bid':/);
    // The factory's two exposed deps (matches Cat21RpcDeps shape).
    expect(src).toMatch(/agentMode:\s*\{/);
    expect(src).toMatch(/evaluateAgentPolicy\(/);
  });

  it("the popup passes the signing account's payment AND ordinals address as own addresses", () => {
    // Own addresses pass a configured counterparty allowlist. The factory's
    // unit tests inject them, so only this pin proves the popup wires the
    // real pair: with the ordinals address missing, a mint to the account's
    // own ordinals address would be denied under any allowlist.
    const src = read(
      join(REPO_ROOT, 'apps/extension/src/app/pages/cat21-confirm/use-cat21-rpc-deps.ts')
    );
    expect(src).toMatch(
      /getOwnAddresses:\s*\(\)\s*=>\s*\[paymentAddress \?\? '', ordinalsAddress\]/
    );
  });

  it('accountIdToSliceKey formats with `<fingerprint>:<accountIndex>` (slice key contract)', () => {
    // The slice keys policies by string; the wallet's `useCurrentAccountId`
    // returns `{ fingerprint, accountIndex }`. `accountIdToSliceKey` is
    // the bridge; changing the format would silently invalidate every
    // stored policy at runtime (rehydrated keys no longer match newly-
    // computed ones). Pin the format here.
    const src = read(
      join(REPO_ROOT, 'apps/extension/src/app/store/agent-policy/agent-policy.hooks.ts')
    );
    expect(src).toMatch(/`\$\{accountId\.fingerprint\}:\$\{accountId\.accountIndex\}`/);
  });

  it('wireCat21Dispatcher composes the real agent-policy deps with wiring-pending sign/broadcast stubs', () => {
    // The dispatcher entrypoint factory. Until iter 11+ lands real
    // sign/broadcast, this is the structural pin: the agent-policy
    // half is wired through `makeAgentPolicyDeps` and only the
    // sign/broadcast deps fall through to `makeWiringPendingDeps`.
    // The moment a real `signWithConfirmation` lands, the
    // wiring-pending reference here disappears too, and we update
    // this assertion in the same commit.
    const src = read(
      join(REPO_ROOT, 'apps/extension/src/background/cat21/wire-cat21-dispatcher.ts')
    );
    expect(src).toMatch(/makeAgentPolicyDeps\s*\(/);
    expect(src).toMatch(/makeWiringPendingDeps\s*\(/);
    // Real deps: the two agent-policy keys come from agentPolicyDeps.
    expect(src).toMatch(/agentMode:\s*agentPolicyDeps\.agentMode/);
    expect(src).toMatch(/evaluateAgentPolicy:\s*agentPolicyDeps\.evaluateAgentPolicy/);
  });
});

describe('popup-side deps wire every Cat21RpcDeps field', () => {
  // The popup-side `useCat21RpcDeps` hook is the load-bearing wiring
  // for Path 2 (manual cat-flow in the wallet popup). Every dep on
  // the `Cat21RpcDeps` interface MUST be wired here to a real
  // hook / SDK call / Leather signer, never a `wiringPending` stub.
  //
  // The background-side `wireCat21Dispatcher` (Path 3 / NMH) still
  // has stubs for the keychain-dependent deps because the MV3
  // service worker can't reach the unlocked keychain directly;
  // Path 3's real wiring goes via `triggerRequestPopupWindowOpen`
  // which lands the autonomous call back in the popup, and the
  // popup runs THIS hook. So the structural pin is "the hook wires
  // everything," not "every entrypoint wires everything."

  const HOOK_PATH = 'apps/extension/src/app/pages/cat21-confirm/use-cat21-rpc-deps.ts';
  const CAT_UTXO_HELPER_PATH =
    'apps/extension/src/app/pages/cat21-confirm/resolve-cat-funding-utxo.ts';

  it('the hook does not import makeWiringPendingDeps', () => {
    const src = read(join(REPO_ROOT, HOOK_PATH));
    expect(src).not.toMatch(/makeWiringPendingDeps/);
  });

  it('every Cat21RpcDeps field has a wired implementation in the hook', () => {
    const src = read(join(REPO_ROOT, HOOK_PATH));
    const fields = [
      'getAccountContext',
      'agentMode',
      'evaluateAgentPolicy',
      'validateBidPsbt',
      'broadcast',
      'spendableUtxos',
      'classifyOutpoint',
      'resolveCatUtxo',
      'confirmAskPublication',
      'signWithConfirmation',
      'signSilently',
      'signBidInputs',
      'postBid',
    ];
    for (const f of fields) {
      // Each dep name appears as an object-literal key in the hook's
      // returned deps object. Pattern accepts `<f>:` (object key with
      // colon) and `<f>(` (method shorthand); both forms are valid TS
      // for the deps interface.
      expect(src).toMatch(new RegExp(`(^|\\s)${f}\\s*[(:]`, 'm'));
    }
  });

  it('the hook scans coins with the content scan of the current network', () => {
    // A scan set for another network reads that network's answers wrong:
    // the ports take the wallet's current network mode, and the memo
    // rebuilds them when it changes.
    const src = read(join(REPO_ROOT, HOOK_PATH));
    expect(src).toContain('const networkMode = network.chain.bitcoin.mode;');
    expect(src).toContain('const { bitcoinUrl } = network.chain.bitcoin;');
    expect(src).toContain(
      'const contentPorts = ordContentPorts({ mode: networkMode, bitcoinUrl }, checksSignal);'
    );
    expect(src).toMatch(/\n {4}networkMode,\n {4}bitcoinUrl,\n/);
  });

  it('the coin checks of a closed dialog, another account or a locked wallet do not start', () => {
    // A coin check waits for its turn (`classify-coin.ts`); what asks for it
    // says when it no longer wants it.
    const hook = read(join(REPO_ROOT, HOOK_PATH));
    expect(hook).toContain('const checksSignal = useSignalWhileShown(accountKey);');
    expect(hook).toMatch(/\n {4}checksSignal,\n/);
    const background = read(
      join(REPO_ROOT, 'apps', 'extension', 'src', 'background', 'background.ts')
    );
    expect(background).toContain('const checksSignal = agentCheckSignals.forCall();');
    expect(background).toContain(
      'contentPorts: network => ordContentPorts(network, () => checksSignal),'
    );
    // Neither keep the order of the coins, or a signed bid, of the wallet, account or network before.
    expect(background).toMatch(
      /createAgentCheckSignals\(\{[^}]*\n {2}forgetKeptBids: \(\) => agentKeptBids\.forgetAll\(\),/u
    );
    expect(background).toContain('keptBids: agentKeptBids,');
    expect(background).toMatch(/createAgentCheckSignals\(\{[^}]*\n {2}forgetCoinOrder,\n\}\)/u);
    const index = read(join(REPO_ROOT, 'apps', 'extension', 'src', 'app', 'index.tsx'));
    expect(index).toMatch(/^forgetCoinOrderOnChange\(store\);$/mu);
  });

  it('the hook routes signers through Leather`s useSignBitcoinTx', () => {
    // The keychain integration: both signWithConfirmation and
    // signSilently MUST go through Leather's existing
    // `useSignBitcoinTx()` (which dispatches Ledger vs software).
    // Bypassing this (for example by stuffing a raw private key in)
    // would break HARD RULE #10 (SDK does heavy lifting) AND
    // introduce a parallel signing path the extension team would
    // have to maintain forever.
    const src = read(join(REPO_ROOT, HOOK_PATH));
    // useSignBitcoinTx may be imported alongside sibling signing hooks
    // (e.g. useAddTapInternalKeysIfMissing), so match it within the import
    // block, not as the sole specifier.
    expect(src).toMatch(/import\s*\{[^}]*\buseSignBitcoinTx\b/);
    expect(src).toMatch(/const\s+signBitcoinTx\s*=\s*useSignBitcoinTx\(\)/);
  });

  it('the hook resolves cat UTXOs through cat21-ord (HARD RULE: cat21-ord is the sole authority)', () => {
    const src = read(join(REPO_ROOT, HOOK_PATH));
    expect(src).toMatch(/getCat21OrdApiClient/);
    // The read goes through the one conversion point between cat ids and
    // cat21-ord's keys (`src/shared/cat21/cat21-ord-cats.ts`).
    // Past the cache: it says which coin is spent.
    expect(src).toMatch(
      /fetchCatById\(getCat21OrdApiClient\(\), catIdHint, \{ skipCache: true \}\)/
    );
    // The OrdCat21 → Cat21TransferCatInput mapping is the pure,
    // unit-tested helper (not inlined + not a 546 hardcode).
    expect(src).toMatch(/resolveCatFundingUtxo\(/);
  });

  it('the cat-UTXO helper PRESERVES the cat value, never hardcodes 546 (SDK HARD RULE: cat size preserved)', () => {
    // The SDK core commits `value` as the input-0 witnessUtxo amount, so
    // a cat on a >546-sat UTXO (external nLockTime=21 mint / grown cat /
    // inscription-cat) MUST carry its real size or the signature is
    // invalid. Pin that the helper reads cat.value and does NOT rewrite
    // the cat value to the postage constant.
    const src = read(join(REPO_ROOT, CAT_UTXO_HELPER_PATH));
    expect(src).toMatch(/value:\s*cat\.value/);
    expect(src).not.toMatch(/value:\s*CAT21_POSTAGE_SATS/);
  });

  it('the popup route only constructs Cat21RpcService, not Cat21Dispatcher (no double-dispatch)', () => {
    // Path 2's pipeline is `popup → useCat21RpcDeps → new
    // Cat21RpcService(deps).method(intent, 'popup')`. Re-introducing
    // `Cat21Dispatcher` here would route the message through the
    // background's NMH-shaped channel for no benefit and a worse
    // failure mode (round-trip latency, MV3 eviction, lost
    // chrome.runtime port).
    const src = read(
      join(REPO_ROOT, 'apps/extension/src/app/pages/cat21-confirm/cat21-confirm-route.tsx')
    );
    expect(src).toMatch(/new\s+Cat21RpcService\(/);
    expect(src).not.toMatch(/Cat21Dispatcher/);
  });
});

describe('iter 12: Path 3 NMH bridge plumbing (popup-mediated MCP autonomous)', () => {
  // The architectural pivot iter 11 made was: the dispatcher runs IN
  // THE POPUP, not the background. Path 3 (NMH-driven) reaches the
  // popup via `triggerRequestPopupWindowOpen` with the intent stashed
  // in chrome.storage.session. These specs pin the structural pieces
  // so a future refactor can't accidentally route Path 3 back through
  // a background-resident keychain (which doesn't exist).

  const POPUP_BRIDGE = 'apps/extension/src/background/cat21/popup-bridge.ts';
  const NMH_RELAY = 'apps/extension/src/background/cat21/nmh-popup-relay.ts';
  const RESULT_BUS = 'apps/extension/src/background/cat21/cat21-result-bus.ts';
  const RELAY_ATTACH = 'apps/extension/src/background/cat21/attach-native-host-to-popup-relay.ts';

  it('popup-bridge uses chrome.storage.session (NOT chrome.storage.local): PSBT bytes never persist to disk', () => {
    // The bridge stashes intents that can carry unsigned PSBT bytes.
    // Persisting those to disk via chrome.storage.local would leak
    // them across sessions; session storage is cleared at session
    // end. The pin: the module must only mention .session in its
    // JSDoc and the helper's body must take a `SessionStorageLike`
    // (the field-name carries the constraint).
    const src = read(join(REPO_ROOT, POPUP_BRIDGE));
    expect(src).toMatch(/SessionStorageLike/);
    expect(src).toMatch(/chrome\.storage\.session/);
    expect(src).not.toMatch(/chrome\.storage\.local/);
  });

  it('cat21RequestStorageKey is namespaced (`cat21-request-<id>`), collision-safe with other wallet keys', () => {
    const src = read(join(REPO_ROOT, POPUP_BRIDGE));
    expect(src).toMatch(/`cat21-request-\$\{requestId\}`/);
  });

  it('relayNmhMessageThroughPopup clears storage in a finally, so a popup crash cannot leak intents', () => {
    const src = read(join(REPO_ROOT, NMH_RELAY));
    // Match `} finally {` (formatter-stable) followed by clear.
    expect(src).toMatch(/\}\s*finally\s*\{[\s\S]*?clearCat21Request/);
  });

  it('cat21-result-bus envelopes carry a `source: cat21-result-bus` tag', () => {
    // Without the source tag, any other chrome.runtime.sendMessage
    // traffic (Leather's own answers, etc.) with a matching
    // requestId could resolve the wrong promise. Pin the tag.
    const src = read(join(REPO_ROOT, RESULT_BUS));
    expect(src).toMatch(/CAT21_RESULT_BUS_SOURCE\s*=\s*'cat21-result-bus'/);
  });

  it('subscribeToCat21Result removes its listener after the matching envelope (no leak)', () => {
    const src = read(join(REPO_ROOT, RESULT_BUS));
    expect(src).toMatch(/onMessage\.removeListener\(listener\)/);
  });

  it('subscribeToCat21Result requires a sender-verifier and consults it before resolving (audit C2)', () => {
    // Without this check, any extension page or co-resident extension
    // that learns the requestId can inject a forged broadcast result.
    // The verifier closure (production wires `sender.id ===
    // chrome.runtime.id && sender.tab === undefined`) is the
    // load-bearing integrity check.
    const src = read(join(REPO_ROOT, RESULT_BUS));
    expect(src).toMatch(/verifySender:\s*\(sender:[^)]*\)\s*=>\s*boolean/);
    expect(src).toMatch(/if\s*\(!verifySender\(sender\)\)\s*return/);
  });

  it('background.ts wires the production sender verifier with chrome.runtime (audit C2)', () => {
    // Our id and our origin (isOwnExtensionPageSender). Not the tab: Chrome
    // gives a page in the agent's popup window a tab (popup-window-sender.spec.ts).
    const src = read(join(EXTENSION_ROOT, 'src/background/background.ts'));
    expect(src).toMatch(
      /verifyResultBusSender:\s*sender\s*=>\s*isOwnExtensionPageSender\(sender,\s*chrome\.runtime\)/
    );
    expect(src).not.toMatch(/verifyResultBusSender:[^\n]*sender\?\.tab/);
  });

  it('attachNativeHostToPopupRelay translates relay errors into typed broadcast-failed denials', () => {
    // The pin: the attach catches any throw and posts a denial with
    // `reason: 'broadcast-failed'` + `detail: 'relay-error: ...'`.
    // Without this the agent would hang on a popup-open failure
    // instead of learning the call failed.
    const src = read(join(REPO_ROOT, RELAY_ATTACH));
    expect(src).toMatch(/reason:\s*'broadcast-failed'/);
    expect(src).toMatch(/relay-error/);
  });

  it('Cat21ConfirmRoute reads the intent from URL (Path 3) AND location.state (Path 2)', () => {
    // Both reads exist; URL wins when present. This is the protocol
    // contract: Path 3's stash-and-open dance only works if the URL
    // path is honored over a stale location.state.
    const src = read(
      join(REPO_ROOT, 'apps/extension/src/app/pages/cat21-confirm/cat21-confirm-route.tsx')
    );
    expect(src).toMatch(/useCat21RequestFromUrl/);
    expect(src).toMatch(/location\.state/);
    // URL-wins comment OR direct ternary that picks the URL branch.
    expect(src).toMatch(/urlRequest\.status === 'ready'/);
  });

  it('Cat21ConfirmRoute posts result back via postCat21Result for Path 3 (no result-leak)', () => {
    const src = read(
      join(REPO_ROOT, 'apps/extension/src/app/pages/cat21-confirm/cat21-confirm-route.tsx')
    );
    expect(src).toMatch(/postCat21Result/);
  });
});

describe('iter 14: NMH read-only probes route inline (no popup for orientation queries)', () => {
  // The read-only probes (wallet_status, list_cats, fee_rates,
  // cat21_ord_status) carry no secret and change no chain state. They
  // must be answered inline by the background so an agent can orient
  // itself without bothering the user. The pin: the attach handler
  // checks `isReadOnlyProbeRequest` BEFORE `isNmhMutatingRequest`, so
  // a probe never lands in the popup-relay path.

  const RELAY_ATTACH = 'apps/extension/src/background/cat21/attach-native-host-to-popup-relay.ts';
  const PROBE_HANDLER = 'apps/extension/src/background/cat21/nmh-read-only-probes.ts';

  it('the attach routes read-only probes BEFORE the mutating predicate (probes never reach popup)', () => {
    const src = read(join(REPO_ROOT, RELAY_ATTACH));
    const roIdx = src.indexOf('isReadOnlyProbeRequest');
    const mutIdx = src.indexOf('isNmhMutatingRequest');
    expect(roIdx).toBeGreaterThan(0);
    expect(mutIdx).toBeGreaterThan(roIdx);
  });

  it('handleReadOnlyProbe has exhaustive switch (a new probe type without an arm trips TS, not runtime)', () => {
    const src = read(join(REPO_ROOT, PROBE_HANDLER));
    expect(src).toMatch(/const\s+exhaustive:\s*never\s*=\s*req\.type/);
  });

  it('the probe branches each catch and encode errors inline on the payload', () => {
    // Pinned because "silent empty array" is a confusing failure
    // signal for an agent: an empty cats array could mean "no cats"
    // OR "cat21-ord offline". Encoding the error inline removes the
    // ambiguity.
    const src = read(join(REPO_ROOT, PROBE_HANDLER));
    // One try/catch block per probe branch, each encoding `error` on the
    // payload.
    const tryCount = (src.match(/try\s*\{/g) ?? []).length;
    const branchCount = (src.match(/case '[a-z0-9_]+': \{/g) ?? []).length;
    expect(branchCount).toBe(6);
    expect(tryCount).toBe(branchCount);
    expect(src).toMatch(/payload:\s*\{\s*error:\s*errorMessage\(err\)\s*\}/);
    expect(src).toMatch(/reachable:\s*false,\s*error:\s*errorMessage\(err\)/);
  });
});

describe('iter 14e: NMH connection lifecycle (idempotent connect, backoff reconnect, install detection)', () => {
  // The connection harness is the foundation of Path 3 boot-time
  // wiring. Three structural pins prevent regressions:
  //
  //   - install-detection heuristic must STAY (without it, a
  //     missing host binary causes a tight-loop reconnect on
  //     every wallet boot)
  //   - successful-reconnect-resets-backoff must STAY (without it,
  //     a long-lived port that briefly disconnects punishes the
  //     user with growing reconnect delays for the rest of the
  //     wallet session)
  //   - the disconnect listener fires the FSM transition (the
  //     port's onDisconnect is what schedules reconnect, not a
  //     polling loop)

  const LIFECYCLE = 'apps/extension/src/background/cat21/nmh-connection-lifecycle.ts';

  it('install-detection heuristic gives up when port closes within installDetectionMs', () => {
    const src = read(join(REPO_ROOT, LIFECYCLE));
    expect(src).toMatch(/elapsed\s*<\s*installWindow/);
    expect(src).toMatch(/fsm\s*=\s*'gave-up'/);
    expect(src).toMatch(/onHostNotInstalled\?\.\(\)/);
  });

  it('successful connect resets backoffMs to initial (long-lived port heals the budget)', () => {
    const src = read(join(REPO_ROOT, LIFECYCLE));
    // After fsm flips to 'connected' the next line resets backoff.
    expect(src).toMatch(/fsm\s*=\s*'connected'[\s\S]{0,200}backoffMs\s*=\s*initial/);
  });

  it('reconnect scheduling uses setTimeoutFn (injectable) not setTimeout directly', () => {
    const src = read(join(REPO_ROOT, LIFECYCLE));
    // Pin the injectable test seam: the reconnect schedule reads
    // setTimeoutFn, not the global setTimeout; without this, specs
    // can't drive virtual time.
    expect(src).toMatch(/pendingReconnect\s*=\s*setTimeoutFn\(/);
  });
});

describe('iter 12g-prep: background-side wiring glue + state cache', () => {
  // Three modules round out everything iter 12g needs from
  // /background/cat21/. The pins below prevent silent drift:
  //
  //   - install-cat21-nmh-agent.ts must continue to call BOTH
  //     createNmhLifecycle AND attachNativeHostToPopupRelay (it's
  //     the glue that joins them; deleting either reference would
  //     mean a different glue function is being used somewhere)
  //   - background-probe-state.ts must filter chrome.storage
  //     events to areaName === 'local' (defence against
  //     accidentally consuming session-storage writes the popup
  //     does for cat21-request stashing)
  //   - the cache's DEFAULT_STATE must keep activeAccountAddress
  //     as undefined (boot-race contract with the probes)

  const INSTALL_AGENT = 'apps/extension/src/background/cat21/install-cat21-nmh-agent.ts';
  const PROBE_STATE = 'apps/extension/src/background/cat21/background-probe-state.ts';

  it('installCat21NmhAgent wires createNmhLifecycle + attachNativeHostToPopupRelay (joins iter 14e + iter 12c)', () => {
    const src = read(join(REPO_ROOT, INSTALL_AGENT));
    expect(src).toMatch(/createNmhLifecycle\s*\(/);
    expect(src).toMatch(/attachNativeHostToPopupRelay\s*\(/);
  });

  it('installCat21NmhAgent uses the pinned application name `space.cat21.wallet` (matches the NMH manifest)', () => {
    const src = read(join(REPO_ROOT, INSTALL_AGENT));
    expect(src).toMatch(/'space\.cat21\.wallet'/);
  });

  it('installCat21NmhAgent calls lifecycle.ensureConnected() at boot (not a passive factory)', () => {
    // Without the boot-time ensureConnected, the entrypoint could
    // call installCat21NmhAgent and silently have NO connectNative
    // port open: the agent surface would be live in source but
    // dead at runtime. Pin the boot call here.
    const src = read(join(REPO_ROOT, INSTALL_AGENT));
    expect(src).toMatch(/lifecycle\.ensureConnected\(\)/);
  });

  it('background-probe-state.ts filters chrome.storage events to local area (ignores session/sync)', () => {
    const src = read(join(REPO_ROOT, PROBE_STATE));
    expect(src).toMatch(/areaName\s*!==\s*'local'/);
  });

  it("DEFAULT_STATE keeps activeAccountAddress: undefined (boot-race contract with list_cats' empty fallback)", () => {
    const src = read(join(REPO_ROOT, PROBE_STATE));
    expect(src).toMatch(/DEFAULT_STATE[\s\S]{0,300}activeAccountAddress:\s*undefined/);
  });
});

describe('iter 13c: Mint page + home action wire', () => {
  // Without these pins a future refactor that drops the action
  // button or unregisters the route silently strands Path 2's
  // mint flow: the SDK gate + sign-and-broadcast pipeline stays
  // alive in source but unreachable from the wallet UI.

  it('RouteUrls registers Cat21Mint', () => {
    const src = read(join(EXTENSION_ROOT, 'src/shared/route-urls.ts'));
    expect(src).toMatch(/Cat21Mint\s*=\s*'\/cat21-mint'/);
  });

  it('app-routes.tsx registers the Cat21Mint route under AccountGate', () => {
    const src = read(join(EXTENSION_ROOT, 'src/app/routes/app-routes.tsx'));
    expect(src).toMatch(/path=\{RouteUrls\.Cat21Mint\}[\s\S]{0,200}Cat21MintPage/);
  });

  it('account-actions surfaces the Mint cat button (Path 2 entry)', () => {
    const src = read(
      join(
        EXTENSION_ROOT,
        'src/app/pages/home/components/account-actions-current/account-actions.tsx'
      )
    );
    expect(src).toMatch(/data-testid="cat21-mint-home-button"/);
    expect(src).toMatch(/navigate\(RouteUrls\.Cat21Mint\)/);
  });

  it('mint page submit navigates to Cat21MintConfirm with intent in location.state', () => {
    const src = read(join(EXTENSION_ROOT, 'src/app/pages/cat21-mint/cat21-mint-page.tsx'));
    expect(src).toMatch(
      /navigate\(RouteUrls\.Cat21MintConfirm,\s*\{\s*state:\s*\{\s*intent:\s*result\.intent,\s*madeFor,\s*madeIn:\s*currentPageLoad\(\)\s*\},?\s*\}\)/
    );
  });
});

describe('the pages of a bitcoin payment stand behind the password', () => {
  it('the higher fee, and every page of a send', () => {
    const app = liveCode(read(join(EXTENSION_ROOT, 'src/app/routes/app-routes.tsx')));
    expect(app).toMatch(
      /path=\{RouteUrls\.IncreaseBtcFee\}\s*element=\{\s*<AccountGate>\s*<NeedsContent page=\{RouteUrls\.IncreaseBtcFee\}>\s*<IncreaseBtcFeeSheet \/>\s*<\/NeedsContent>\s*<\/AccountGate>/u
    );
    const send = liveCode(
      read(
        join(
          EXTENSION_ROOT,
          'src/app/pages/send/send-crypto-asset-form/send-crypto-asset-form.routes.tsx'
        )
      )
    );
    // The gate stands around all of them, and the pages of bitcoin stand in the container's group.
    expect(send).toMatch(
      /sendCryptoAssetFormRoutes = \(\s*<Route\s*element=\{\s*<AccountGate>\s*<Outlet \/>\s*<\/AccountGate>\s*\}\s*>/u
    );
    const group =
      /<Route element=\{<SendBitcoinAssetContainer \/>\}>([\s\S]*?)\n {4}<\/Route>/u.exec(
        send
      )?.[1] ?? '';
    const pages = [
      'BtcSendForm',
      'BtcChooseFee',
      'BtcSendFormConfirmation',
      'BroadcastError',
      'BtcSentSummary',
    ];
    expect(pages.filter(page => group.includes(`<${page} />`))).toEqual(pages);
    for (const page of pages) expect(send.split(`<${page} />`)).toHaveLength(2);
  });

  it('every page that needs its content is shown through the one check for it', () => {
    const table = liveCode(read(join(EXTENSION_ROOT, 'src/app/routes/start-of-action.ts')));
    const listed = Array.from(table.matchAll(/^ {2}\[(RouteUrls\.\w+)\]/gmu), match => match[1]);
    const routes = [
      'src/app/routes/app-routes.tsx',
      'src/app/pages/send/send-crypto-asset-form/send-crypto-asset-form.routes.tsx',
    ].map(file => liveCode(read(join(EXTENSION_ROOT, file))));
    const checked = routes.flatMap(source =>
      Array.from(
        source.matchAll(/path=\{(RouteUrls\.\w+)\}\s*element=\{[^}]*?<NeedsContent page=\{\1\}>/gu),
        match => match[1]
      )
    );
    expect(listed).toHaveLength(10);
    expect(checked.sort()).toEqual(listed.sort());
  });
});

describe('iter 13de: Transfer + Create-Ask form pages', () => {
  // Mirror of iter-13c's wiring pins for the other two manual flows.

  it('RouteUrls registers Cat21Transfer and Cat21CreateAsk', () => {
    const src = read(join(EXTENSION_ROOT, 'src/shared/route-urls.ts'));
    expect(src).toMatch(/Cat21Transfer\s*=\s*'\/cat21-transfer'/);
    expect(src).toMatch(/Cat21CreateAsk\s*=\s*'\/cat21-create-ask'/);
  });

  it('app-routes.tsx mounts both pages under AccountGate', () => {
    const src = read(join(EXTENSION_ROOT, 'src/app/routes/app-routes.tsx'));
    expect(src).toMatch(/path=\{RouteUrls\.Cat21Transfer\}[\s\S]{0,200}Cat21TransferPage/);
    expect(src).toMatch(/path=\{RouteUrls\.Cat21CreateAsk\}[\s\S]{0,200}Cat21CreateAskPage/);
  });

  it('Transfer page submit navigates to Cat21TransferConfirm with intent in location.state', () => {
    const src = read(join(EXTENSION_ROOT, 'src/app/pages/cat21-transfer/cat21-transfer-page.tsx'));
    expect(src).toMatch(
      /navigate\(RouteUrls\.Cat21TransferConfirm,\s*\{\s*state:\s*\{\s*intent:\s*transferIntentFor\(result,\s*cat\.catId\),\s*catNumber:\s*result\.catNumber,\s*madeFor,\s*madeIn:\s*currentPageLoad\(\),?\s*\},?\s*\}\)/
    );
  });

  it('Create-Ask page submit navigates to Cat21CreateAskConfirm with intent in location.state', () => {
    const src = read(
      join(EXTENSION_ROOT, 'src/app/pages/cat21-create-ask/cat21-create-ask-page.tsx')
    );
    expect(src).toMatch(
      /navigate\(RouteUrls\.Cat21CreateAskConfirm,\s*\{\s*state:\s*\{\s*intent:\s*createAskIntentFor\(result,\s*cat\.catId\),\s*catNumber:\s*result\.catNumber,\s*madeFor,\s*madeIn:\s*currentPageLoad\(\),?\s*\},?\s*\}\)/
    );
  });

  it('Both pages read prefilledCatNumber from location.state for iter-13f deep-linking', () => {
    const transferSrc = read(
      join(EXTENSION_ROOT, 'src/app/pages/cat21-transfer/cat21-transfer-page.tsx')
    );
    const bidSrc = read(
      join(EXTENSION_ROOT, 'src/app/pages/cat21-create-ask/cat21-create-ask-page.tsx')
    );
    expect(transferSrc).toMatch(/prefilledCatNumberOf\(location\.state, madeFor\)/);
    expect(bidSrc).toMatch(/prefilledCatNumberOf\(location\.state, madeFor\)/);
  });
});

describe('iter 13f: My cats list page + per-cat action wire', () => {
  // Without this pin a future refactor that drops the per-cat
  // navigation calls leaves Transfer/Sell reachable only by direct
  // URL, and the natural per-cat entry point disappears.

  const LIST = 'apps/extension/src/app/pages/cat21-list/cat21-list.tsx';

  it('RouteUrls registers Cat21List', () => {
    const src = read(join(EXTENSION_ROOT, 'src/shared/route-urls.ts'));
    expect(src).toMatch(/Cat21List\s*=\s*'\/cat21-list'/);
  });

  it('app-routes.tsx mounts the Cat21List page under AccountGate', () => {
    const src = read(join(EXTENSION_ROOT, 'src/app/routes/app-routes.tsx'));
    expect(src).toMatch(/path=\{RouteUrls\.Cat21List\}[\s\S]{0,200}Cat21ListPage/);
  });

  it('the page and the home tab show the one list of cats', () => {
    expect(read(join(EXTENSION_ROOT, 'src/app/pages/cat21-list/cat21-list-page.tsx'))).toMatch(
      /My cats[\s\S]*<Cat21List emptyText="No cats in this account yet\. Mint your first one from the home screen\." \/>/
    );
    const home = liveCode(read(join(EXTENSION_ROOT, 'src/app/pages/home/home.tsx')));
    // The home screen does not send anybody to the home screen.
    expect(home).toMatch(
      /path=\{RouteUrls\.Collectibles\}\s*element=\{<Cat21List emptyText="No cats in this account yet\." \/>\}/
    );
    expect(home).not.toContain('useAccountCollectibles');
    expect(read(join(EXTENSION_ROOT, 'src/app/pages/home/components/home-tabs.tsx'))).toMatch(
      /label: 'My cats',\s*value: RouteUrls\.Collectibles,/
    );
  });

  it('account-actions surfaces the My cats button', () => {
    const src = read(
      join(
        EXTENSION_ROOT,
        'src/app/pages/home/components/account-actions-current/account-actions.tsx'
      )
    );
    expect(src).toMatch(/data-testid="cat21-list-home-button"/);
    expect(src).toMatch(/navigate\(RouteUrls\.Cat21List\)/);
  });

  it('list page deep-links Transfer with prefilledCatNumber in location.state', () => {
    const src = read(join(REPO_ROOT, LIST));
    expect(src).toMatch(
      /navigate\(RouteUrls\.Cat21Transfer,[\s\S]{0,200}prefilledCatNumber:\s*catNumber,\s*madeFor/
    );
  });

  it('list page deep-links Create-Ask with prefilledCatNumber + prefilledPaymentAddress', () => {
    const src = read(join(REPO_ROOT, LIST));
    expect(src).toMatch(
      /navigate\(RouteUrls\.Cat21CreateAsk,[\s\S]{0,400}prefilledCatNumber:\s*catNumber/
    );
    expect(src).toMatch(/prefilledPaymentAddress:\s*paymentAddress,\s*madeFor/);
  });

  it('list page queries cat21-ord with both addresses of the active account', () => {
    const src = read(join(REPO_ROOT, LIST));
    // The ordinals (Taproot) address, where the wallet receives cats, and the
    // payment address; each query waits for its address.
    expect(src).toMatch(/\[ordinalsAddress, paymentAddress\]\.map\(address =>/);
    expect(src).toMatch(/fetchCatIdsAtAddress\(getCat21OrdApiClient\(\), address\)/);
    expect(src).toMatch(/enabled:\s*address\s*!=\s*null/);
    // Without Taproot keys the ordinals query never runs; the page still
    // lists the payment-address cats instead of waiting for it.
    expect(src).toMatch(
      /const isPending = \(ordinalsAddress != null && ordinalsQuery\.isPending\) \|\| paymentQuery\.isPending;/
    );
    expect(src).toMatch(/if \(paymentAddress == null\) \{/);
    expect(src).toMatch(
      /mergeAccountCats\(ordinalsQuery\.data \?\? \[\], paymentQuery\.data \?\? \[\]\)/
    );
  });
});

describe('iter 13b: wizard form surfaces allowedOperations', () => {
  // Without this pin, a future refactor that drops the checkbox group
  // from the wizard form would leave allowedOperations settable only
  // via direct Redux mutation, and the iter-16b end-to-end wire becomes
  // unreachable for non-engineer users.

  const WIZARD =
    'apps/extension/src/app/pages/cat21-agent-policy-wizard/cat21-agent-policy-wizard.tsx';
  const HELPER =
    'apps/extension/src/app/pages/cat21-agent-policy-wizard/cat21-agent-policy-wizard.helper.ts';
  const STORED_POLICY = 'apps/extension/src/shared/cat21/stored-agent-policy.ts';

  it('wizard renders a checkbox per AGENT_OPERATION_KINDS entry', () => {
    const src = read(join(REPO_ROOT, WIZARD));
    expect(src).toMatch(/AGENT_OPERATION_KINDS\.map\(kind =>/);
    expect(src).toMatch(/name=\{`allowedOperations\.\$\{kind\}`\}/);
  });

  it('one module exposes AGENT_OPERATION_KINDS as the canonical list', () => {
    const src = read(join(REPO_ROOT, STORED_POLICY));
    // Accept either historical syntax: ReadonlyArray<AgentActionKind> or
    // the eslint-canonical `readonly AgentActionKind[]` (typescript-eslint's
    // array-type rule rejects the generic form).
    expect(src).toMatch(
      /AGENT_OPERATION_KINDS:\s*(?:ReadonlyArray<AgentActionKind>|readonly AgentActionKind\[\])/
    );
    expect(src).toMatch(/'cat21_mint'/);
    expect(src).toMatch(/'cat21_transfer'/);
    expect(src).toMatch(/'cat21_create_ask'/);
    expect(src).toMatch(/'cat21_accept_bid'/);
  });

  it('the ticked actions are stored as an explicit list, whatever is ticked', () => {
    const src = read(join(REPO_ROOT, HELPER));
    // The SDK gate reads a missing or empty list as every action. An action
    // the wallet gains later must not be allowed by limits saved before it.
    expect(src).toMatch(
      /const allowedOperations = AGENT_OPERATION_KINDS\.filter\(kind => values\.allowedOperations\[kind\]\);/
    );
    expect(src).toMatch(/\n\s+allowedOperations,\n\s+\},/);
    expect(src).not.toMatch(
      /allowedOperations\?:|allowedOperations: undefined }|\.\.\.\(allowedOperations/
    );
  });

  it('stored limits are read in one place by the popup and the background', () => {
    const readers = [
      'src/background/cat21/agent-limits.ts',
      'src/shared/cat21/agent-limits.ts',
      'src/background/cat21/agent-policy-deps.ts',
      'src/app/pages/cat21-confirm/limits-gate.ts',
      'src/app/pages/cat21-confirm/use-cat21-rpc-deps.ts',
      'src/app/pages/cat21-agent-policy-wizard/cat21-agent-policy-wizard.helper.ts',
    ];
    for (const file of readers) {
      expect(read(join(EXTENSION_ROOT, file)), file).toMatch(/readStoredAgentPolicy\(/);
    }
  });
});

describe('audit C1: telemetry stack is stubbed out (zero bytes ship)', () => {
  // PRIVACY-POLICY.md commits the wallet to zero telemetry. The
  // upstream Leather stack (Sentry + Mixpanel + LaunchDarkly) was
  // shipping balances + xpub-derived identifier + route history when
  // env vars were populated. The stubs replace every vendor SDK at
  // bundle time via webpack `resolve.alias`, so the real packages
  // never reach the production bundle.

  it('webpack aliases @sentry/react and @sentry/browser to the local stub', () => {
    const src = read(join(EXTENSION_ROOT, 'webpack/webpack.config.base.js'));
    expect(src).toMatch(
      /'@sentry\/react\$':\s*path\.resolve\(['"]\.\/src\/shared\/telemetry-stubs\/sentry\.ts/
    );
    expect(src).toMatch(
      /'@sentry\/browser\$':\s*path\.resolve\(['"]\.\/src\/shared\/telemetry-stubs\/sentry\.ts/
    );
  });

  it('webpack aliases mixpanel-browser to the local stub', () => {
    const src = read(join(EXTENSION_ROOT, 'webpack/webpack.config.base.js'));
    expect(src).toMatch(
      /'mixpanel-browser\$':\s*path\.resolve\(['"]\.\/src\/shared\/telemetry-stubs\/mixpanel\.ts/
    );
  });

  it('webpack aliases launchdarkly-react-client-sdk to the local stub', () => {
    const src = read(join(EXTENSION_ROOT, 'webpack/webpack.config.base.js'));
    expect(src).toMatch(/'launchdarkly-react-client-sdk\$'/);
    expect(src).toMatch(/telemetry-stubs\/launchdarkly\.tsx/);
  });

  it('analytics.ts is a no-op shim (no real @sentry/* or mixpanel imports)', () => {
    const src = read(join(EXTENSION_ROOT, 'src/shared/utils/analytics.ts'));
    expect(src).not.toMatch(/from\s+['"]@sentry\//);
    expect(src).not.toMatch(/from\s+['"]mixpanel-browser['"]/);
  });

  it('feature-flags is a no-op shim (no real launchdarkly import)', () => {
    const src = read(join(EXTENSION_ROOT, 'src/app/features/feature-flags/index.tsx'));
    expect(src).not.toMatch(/from\s+['"]launchdarkly-react-client-sdk['"]/);
  });

  it('webpack.config.prod.js does NOT import @sentry/webpack-plugin (no source-map upload)', () => {
    const src = read(join(EXTENSION_ROOT, 'webpack/webpack.config.prod.js'));
    // The IMPORT must be gone; an explanatory HACK comment about the
    // historical block stays as a marker for the upstream sync.
    expect(src).not.toMatch(/^import\s.*sentryWebpackPlugin/m);
    expect(src).not.toMatch(/from\s+['"]@sentry\/webpack-plugin['"]/);
  });
});

describe('audit C1: no telemetry configuration in workflows, scripts or dependencies', () => {
  // The stubs and aliases above stay while inherited code imports the
  // vendor packages. No workflow hands a build a Sentry, Mixpanel or
  // LaunchDarkly value, the Segment CDN script is absent, and
  // apps/extension declares no telemetry package that no file imports.
  const WORKFLOWS = join(REPO_ROOT, '.github/workflows');
  const ABSENT_PACKAGES = [
    '@sentry/browser',
    '@sentry/webpack-plugin',
    'launchdarkly-react-client-sdk',
  ];

  it('no workflow names Sentry, Mixpanel or LaunchDarkly outside a comment', () => {
    // Any live line counts: an env key, a `with:` input, a flow-style
    // map or a `run:` that writes to $GITHUB_ENV.
    const offenders = readdirSync(WORKFLOWS)
      .filter(name => /\.ya?ml$/u.test(name))
      .flatMap(name =>
        read(join(WORKFLOWS, name))
          .split('\n')
          .map(line => line.replace(/(^|\s)#.*$/u, ''))
          .filter(line => /sentry|mixpanel|launch_?darkly/iu.test(line))
          .map(line => `${name}: ${line.trim()}`)
      );
    expect(offenders).toEqual([]);
  });

  it('the Segment CDN script is absent from apps/extension/scripts', () => {
    expect(readdirSync(join(EXTENSION_ROOT, 'scripts'))).not.toContain(
      'dummy-segment-parse-cdn.js'
    );
  });

  it('apps/extension/package.json declares none of the unimported telemetry packages', () => {
    const pkg: unknown = JSON.parse(read(join(EXTENSION_ROOT, 'package.json')));
    const declared =
      typeof pkg === 'object' && pkg !== null
        ? ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap(
            field => {
              const deps: unknown = Reflect.get(pkg, field);
              return typeof deps === 'object' && deps !== null ? Object.keys(deps) : [];
            }
          )
        : [];
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.filter(name => ABSENT_PACKAGES.includes(name))).toEqual([]);
  });
});

describe('audit H1: Path 3 autoconfirm gated on wallet-unlocked state', () => {
  // Without this gate, an AFK user (wallet unlocked earlier in
  // session, then walked away) could be silent-signed by an MCP
  // agent: the keychain still holds keys in memory, signBitcoinTx
  // proceeds. The lock guard never lets the autoconfirm reach a
  // service call while the wallet is not unlocked. On a fresh popup
  // boot the in-memory key derives ASYNC, so the guard WAITS for
  // derivation (session encryptionKey present) rather than false-
  // denying a legitimately-unlockable wallet, and fail-closes with a
  // terminal wallet-locked denial only when genuinely logged out.
  const ROUTE = 'apps/extension/src/app/pages/cat21-confirm/cat21-confirm-route.tsx';

  it('Cat21ConfirmRoute reads useHasActiveInMemoryWalletSecretKey', () => {
    const src = read(join(REPO_ROOT, ROUTE));
    expect(src).toMatch(/useHasActiveInMemoryWalletSecretKey\(\)/);
  });

  it('locked branch WAITS while deriving, then fail-closes wallet-locked only when logged out', () => {
    const src = read(join(REPO_ROOT, ROUTE));
    // Inside `if (!isWalletUnlocked)`: the wait-guard (`hasSessionKey !== false
    // → return`) precedes the terminal agent-disabled / wallet-locked denial,
    // so a still-deriving wallet is never denied.
    expect(src).toMatch(
      /if\s*\(!isWalletUnlocked\)\s*\{[\s\S]{0,1400}if\s*\(hasSessionKey\s*!==\s*false\)\s*return;[\s\S]{0,400}reason:\s*'agent-disabled'[\s\S]{0,120}detail:\s*'wallet-locked'/
    );
  });

  it('autoconfirm effect re-runs on unlock + session-key + funding-query + cat-query + spend-ledger + limits state (no false-deny/false-reject latch)', () => {
    const src = read(join(REPO_ROOT, ROUTE));
    expect(src).toMatch(
      /\}\s*,\s*\[\s*urlRequest\.status,\s*otherOwner,\s*isWalletUnlocked,\s*hasSessionKey,\s*intentNeedsFunding,\s*fundingQueryLoading,\s*fundingUtxos\.readFailed,\s*catIdHint,\s*catQueryLoading,\s*spentToday\.isFetchedAfterMount,\s*spentToday\.isFetching,\s*spentToday\.isError,\s*shownLimits\.state,?\s*\]\)/
    );
  });

  it('waits for the funding UTXO query before a funding-requiring autoconfirm (no empty-set false-reject)', () => {
    const src = read(join(REPO_ROOT, ROUTE));
    // A funding intent (mint/transfer/buy) must not fire the single-shot
    // autoconfirm while the native-segwit UTXO query is still loading, or the
    // funding pick reads an empty spendable set and false-rejects.
    // The set is the one read fresh when the dialog opens; a failed read
    // answers the agent with a typed denial instead.
    expect(src).toMatch(/if\s*\(intentNeedsFunding\s*&&\s*fundingQueryLoading\)\s*return;/);
    expect(src).toMatch(
      /if\s*\(intentNeedsFunding\s*&&\s*fundingUtxos\.readFailed\)\s*\{[\s\S]{0,300}detail:\s*'funding-read-failed/
    );
    expect(src).toMatch(/const\s+fundingQueryLoading\s*=\s*fundingUtxos\.loading/);
  });

  it('waits for the cat-metadata query before a cat-bearing autoconfirm (no cat-data-not-loaded false-reject)', () => {
    const src = read(join(REPO_ROOT, ROUTE));
    // transfer / acceptBid resolve a cat UTXO synchronously in the deps'
    // resolveCatUtxo (backed by the dialog's own /cat/<id> fetch). On a cold NMH boot
    // that fetch may not have landed when the funding gate opens, so the
    // autoconfirm must WAIT for it too; otherwise it fires early and the
    // service rejects with `cat-data-not-loaded`. Regression guard for the bug
    // the autonomous transfer/accept chain-truth specs caught on regtest.
    expect(src).toMatch(/if\s*\(catIdHint\s*!=\s*null\s*&&\s*catQueryLoading\)\s*return;/);
    // The metadata query is held as `catQuery` (its `.data` also draws the cat
    // image on the confirmation); `catQueryLoading` holds until a read of this
    // dialog is in, so an earlier answer under the same key does not count.
    expect(src).toMatch(/const\s+catQuery\s*=\s*useQuery\(/);
    expect(src).toMatch(
      /const\s+catQueryLoading\s*=\s*catIdHint != null && !catQuery\.isFetchedAfterMount && !catReadFailed;/
    );
  });
});

describe('funding-safety notice: the manual pre-approve funding preview', () => {
  const ROUTE = 'apps/extension/src/app/pages/cat21-confirm/cat21-confirm-route.tsx';
  const PREVIEW = 'apps/extension/src/app/pages/cat21-confirm/simulate-funding-preview.ts';
  const CONSENT_OUTLOOK = 'apps/extension/src/app/pages/cat21-confirm/consent-outlook.ts';
  const SERVICE = 'apps/extension/src/background/cat21/cat21-rpc.service.ts';

  it('the confirm route names what sits on the cat UTXO and holds Approve on it', () => {
    // A transfer, ask, buy or accept moves a cat UTXO: the dialog reads it
    // with the rule execute applies (a transfer: everything on the cat's sat
    // moves as one unit; a bid: ord's offer rule against the names it
    // carries, `tradeNamesFor`), shows that in the notice slot and holds
    // Approve while it is read or refused (cat21-cat-unit.model.spec.ts pins
    // the rules themselves).
    const src = read(join(REPO_ROOT, ROUTE));
    expect(src).toMatch(/tradeNamesFor\(ownDeclared, transport, new Cat21RpcService\(deps\)\)/);
    expect(src).toMatch(
      /useCat21CatUnit\(ownDeclared, deps, catQueryLoading, tradeNames, confirmable\)/
    );
    // Only a person's click in this dialog confirms what leaves with a manual
    // transfer's or accept's coin; an autonomous request is read under the
    // strict rule.
    expect(src).toContain('const confirmable = consentConfirmable(ownDeclared);');
    // Every call of the service's transfer and acceptBid in the extension:
    // only the confirm route passes a confirmation, its `confirmedConsents`.
    const serviceCalls = findFiles([join(EXTENSION_ROOT, 'src')], ['.ts', '.tsx'])
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      .flatMap(file =>
        [...read(file).matchAll(/\.(transfer|acceptBid)\(([^;]*?)\);/gu)].map(match => ({
          file: relative(EXTENSION_ROOT, file),
          method: match[1],
          args: match[2],
        }))
      );
    // The enumeration finds the known callers, so a pattern that stopped
    // matching them cannot pass unnoticed.
    expect(serviceCalls.map(call => `${call.file} ${call.method}`).sort()).toEqual(
      [
        'src/app/pages/cat21-confirm/cat21-confirm-route.tsx acceptBid',
        'src/app/pages/cat21-confirm/cat21-confirm-route.tsx transfer',
        'src/background/cat21/background-agent-call.ts acceptBid',
        'src/background/cat21/background-agent-call.ts transfer',
        'src/background/cat21/cat21-dispatcher.ts acceptBid',
        'src/background/cat21/cat21-dispatcher.ts transfer',
      ].sort()
    );
    const consentingCalls = serviceCalls.filter(
      call =>
        topLevelArgs(call.args).length > (call.method === 'transfer' ? 3 : 2) ||
        /consent/iu.test(call.args)
    );
    expect(consentingCalls).toEqual([
      {
        file: 'src/app/pages/cat21-confirm/cat21-confirm-route.tsx',
        method: 'transfer',
        args: 'action.intent, transport, previewCoin, confirmedConsents',
      },
      {
        file: 'src/app/pages/cat21-confirm/cat21-confirm-route.tsx',
        method: 'acceptBid',
        args: 'action.intent, transport, confirmedConsents',
      },
    ]);
    // The confirmation reaches the service only from this dialog's click
    // path: no other caller passes one (the agent call, the dispatcher).
    const agentCall = read(join(EXTENSION_ROOT, 'src/background/cat21/background-agent-call.ts'));
    expect(agentCall).toContain("return service.transfer(declared.intent, 'mcp-nmh');");
    expect(agentCall).toContain("return service.acceptBid(declared.intent, 'mcp-nmh');");
    const dispatcher = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-dispatcher.ts'));
    expect(dispatcher).toContain(
      'result = await this.service.transfer(msg.intent as Cat21TransferIntent, transport);'
    );
    expect(dispatcher).toContain(
      'result = await this.service.acceptBid(msg.intent as Cat21AcceptBidIntent, transport);'
    );
    const hook = read(join(EXTENSION_ROOT, 'src/app/pages/cat21-confirm/use-cat21-cat-unit.ts'));
    expect(hook).toMatch(
      /readCatUnit\(\s*deps\.catUtxoContent,\s*outpoint,\s*coinReadAction\(declared\?\.kind\),\s*tradeNames \?\? undefined\s*\)/
    );
    expect(hook).toMatch(
      /const transferOf = declared\?\.kind === 'transfer' \? declared\.intent\.catId : null;/
    );
    expect(hook).toMatch(
      /readConfirmableCatUnit\(deps\.catUtxoContent, outpoint, \{ transferOf \}\)/
    );
    expect(hook).toMatch(
      /confirmable && declared\?\.kind === 'accept_bid' && tradeNames\?\.source === 'request'\) \{\s*return readConfirmableCatUnit\(deps\.catUtxoContent, outpoint, \{\s*names: tradeNames\.names,?\s*\}\);/
    );
    expect(hook).toMatch(
      /queryKey: \[\s*'cat21-cat-unit',\s*outpoint,\s*deps\.catUtxoContent,\s*tradeNames,\s*confirmable,\s*declared\?\.kind,\s*transferOf,\s*\]/
    );
    expect(src).toMatch(
      /describeCatUnit\(\s*shownCatUnit\(catUnit, consentOutlook, bidRefusal !== null\),\s*fundingViewContext\.linkFor,\s*assetConsentRequest\s*\)/
    );
    // What stays is told beside the notice, and Approve counts its second from it too.
    expect(src).toMatch(/<Cat21InfoLines\s+lines=\{catCoinStays\}/);
    expect(src).toMatch(/shown=\{textOfShown\(\[[^\]]*\n\s*catCoinStays,/);
    // The Cat row names the cat by the number cat21-ord gives for it.
    expect(src).toMatch(/makeCat21ConfirmationCopy\(intent, catQuery\.data\?\.number \?\? null\)/);
    expect(src).toMatch(/<Cat21CatUnitNotice\s+view=\{catUnitView\}/);
    // The confirmation box sits inside the coin's notice, before Approve, and
    // starts from the dialog's own empty state, never from storage.
    expect(src).toContain(
      'const [assetConsents, setAssetConsents] = useState<AssetConsent[]>([]);'
    );
    expect(src).toMatch(
      /<Cat21AssetConsent\s+request=\{assetConsentRequest\}\s+linkFor=\{fundingViewContext\.linkFor\}\s+consents=\{assetConsents\}\s+onChange=\{changeAssetConsents\}/
    );
    // A tick sets the dialog's confirmations (and lets a click's refusal sentence go).
    expect(src).toMatch(
      /function changeAssetConsents\(next: AssetConsent\[\]\) \{\s*setConsentRefusal\(null\);\s*setAssetConsents\(next\);\s*\}/
    );
    expect(src).toMatch(
      /consentBoxShown\(catUnitView, assetConsentRequest\) && assetConsentRequest \? \(/
    );
    // Only a ticked request's token reaches the service.
    expect(src).toMatch(
      /const confirmedConsents =\s*assetConsentRequest && consentGiven\(assetConsentRequest, assetConsents\)\s*\? \[\{ token: assetConsentRequest\.token \}\]\s*: \[\];/
    );
    // The request is the transfer preview's or the accept's own, and nothing
    // else; a transfer's counts only once its preview ran for the dialog's
    // current recipient, cat coin and fee rate.
    expect(src).toMatch(
      /const consentOutlook = consentOutlookOf\(\s*confirmable \? \(declared\?\.kind \?\? null\) : null,\s*fundingState,\s*acceptConsentQuery\.data \?\? null,\s*currentTransferConsentKey\(declared, catUnit\)\s*\);/
    );
    expect(src).toContain('const assetConsentRequest = consentRequestOf(consentOutlook);');
    expect(read(join(REPO_ROOT, CONSENT_OUTLOOK))).toContain(
      "if (fundingState.consentKey !== currentKey) return { status: 'unknown' };"
    );
    expect(read(join(REPO_ROOT, PREVIEW))).toMatch(
      /consentKey: transferConsentKey\(\s*transfer\.recipient,\s*`\$\{cat\.txid\}:\$\{cat\.vout\}`,\s*transfer\.feeRate\s*\)/
    );
    // A refused cat coin funds nothing: its sentence stands alone.
    expect(src).toContain("{catUnitView.kind === 'refused' ? null : fundingBox}");
    expect(src).toMatch(/\|\|\s*catUnitHoldsApprove\(catUnit\)/);
    expect(src).toMatch(
      /consentHoldsApprove\(catUnit, consentOutlook, assetConsents\) \|\| landingRequestOpen/
    );
  });

  it('the confirm route derives the notice AND the CTA gate from ONE preview model', () => {
    // The notice text and the approve-disable must come from the same model so
    // they cannot disagree (a notice with no gate, or a gate with no reason).
    const src = read(join(REPO_ROOT, ROUTE));
    // The preview is held until the funding UTXO query settles (3rd arg), so a
    // funded wallet never caches a wrong `insufficient` from the loading set,
    // and until the cat-metadata query settles (4th arg), because transfer and
    // buy resolve their cat inside the preview. The 5th arg is the coin the
    // person picked, so the notice describes the coin that will be spent.
    expect(src).toMatch(
      /useCat21FundingPreview\(\s*ownIntent,\s*deps,\s*fundingQueryLoading,\s*catQueryLoading,\s*pickedCoin,\s*fundingUtxos\.setKey,\s*fundingUtxos\.readFailed\s*\)/
    );
    expect(src).toMatch(/describeFundingNotice\(fundingState, heldForShortfall\)/);
    // The coin picker comes from the same preview state, never a second source.
    expect(src).toMatch(/describeFundingPicker\(fundingState, fundingViewContext\)/);
    expect(src).toMatch(/<Cat21FundingPicker/);
    expect(src).toMatch(/fundingNotice=\{fundingNotice\}/);
    expect(src).toMatch(/approveDisabled=\{approveDisabled\}/);
    // The CTA gate is `isApproveBlocked(model)`, which holds the button while
    // loading (checking) and on any blocked status, not only insufficient.
    // Before it, the limits have to be read.
    expect(src).toMatch(
      /approveDisabled\s*=\s*shownLimits\.state !== 'read' \|\|\s*isApproveBlocked\(fundingModel\)/
    );
    // The notice shown is the gate's own model, also beside a click's error;
    // the error steps back when the box says the same.
    expect(src).toMatch(/<Cat21FundingNotice\s+model=\{fundingModel\}/);
    expect(src).toMatch(
      /const shownError = errorBesideNotice\(\s*otherOwnerReason === null \? error : null,\s*errorCode,\s*fundingModel,/
    );
    // The dialog funds from a coin set read fresh on open, and the preview
    // re-runs whenever that set changes.
    // The cost line comes from the same preview as the notice, its fiat from
    // the wallet's one BTC price.
    expect(src).toContain('const costLineModel = describeCostLine(intent, fundingState);');
    expect(src).toContain("const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');");
    // Without a BTC price (null) the cost line shows sats alone.
    expect(src).toContain('const fiatOf = fiatAtPrice(btcMarketData?.price ?? null);');
    expect(src).toMatch(
      /<Cat21CostLine\s+model=\{costLineModel\}\s+fiat=\{fiatOf\}\s+onChangeCoin=\{\(\) => setPickerOpen\(true\)\}/
    );
    expect(src).toMatch(
      /const proceedsModel = describeProceedsLine\(\s*intent,\s*catReadFailed \? null : \(catQuery\.data\?\.value \?\? null\),\s*acceptBidProceeds\s*\)/
    );
    // An accept's price and seller input come from the service's own validation.
    expect(src).toContain('new Cat21RpcService(deps).acceptBidProceeds(ownIntent)');
    expect(src).toContain('<Cat21ProceedsLine model={proceedsModel} fiat={fiatOf} />');
    expect(src).toContain('costLine={renderCostLine()}');
    // The button names the action and its amount, or for an accept whose coin
    // cannot be accepted says so; the coin list opens from the cost line's
    // "Change", the notice's action, and on its own when held.
    expect(src).toMatch(
      /const approveLabel =\s*refusedAcceptLabel\(intent, catUnit\) \?\?\s*approveLabelWithAmount\(intent, costLineModel, proceedsModel\) \?\?\s*copy\.approveButtonLabel;/
    );
    expect(src).toContain('copy={{ ...copy, approveButtonLabel: approveLabel }}');
    expect(src).toContain('onChooseCoin={() => setPickerOpen(true)}');
    // An agent's intent says so at the top of the dialog.
    expect(src).toContain("requestedByAgent={transport === 'mcp-nmh'}");
    // Every action waits for its amount, by one rule for all kinds
    // (`isAmountShown`); a mint's tip is read in the same line. The window says why.
    expect(src).toMatch(
      /const amountShown = isAmountShown\(declared, \{\s*costLine: costLineModel,\s*proceeds: proceedsModel/
    );
    expect(src).toMatch(
      /approveHeldReason=\{\s*otherOwnerReason \?\?\s*\(agentLock\s*\? agentWindowLockedSentence\(agentLock\.opensAt\)\s*: \(amountMissing \?\? limitsMissing\)\)/
    );
    // A policy refusal holds Approve too (HARD RULE #12), so does an answer
    // that leaves open whether the transaction went out, and so does a cat
    // UTXO still being read or refused, what was signed with the coins before, and an
    // earlier mint that may have been sent.
    expect(src).toMatch(
      /const approveDisabled =\s*shownLimits\.state !== 'read' \|\|\s*isApproveBlocked\(fundingModel\) \|\|\s*!amountShown \|\|\s*policyRefused \|\|\s*outcomeUnknown \|\|\s*catUnitHoldsApprove\(catUnit\) \|\|\s*signedBefore\.isReading \|\|\s*earlierMint\.holdsSend \|\|\s*consentRequestOpen \|\|\s*otherOwner !== null \|\|\s*agentLock !== null \|\|\s*\(isTickNeeded && !isDayTicked\);/
    );
    expect(src).toMatch(
      /const consentRequestOpen =\s*consentHoldsApprove\(catUnit, consentOutlook, assetConsents\) \|\| landingRequestOpen;/
    );
    // The transaction may have gone out: the hold stays for this dialog, a
    // coin pick never releases it (a second transaction with other coins).
    expect(src).toContain('if (outcomeHoldsApprove(reason)) setOutcomeUnknown(true);');
    expect(src).not.toMatch(/setOutcomeUnknown\(false\)/);
    // New funds clear an older refusal, but not that answer.
    expect(src).toContain('if (!isWaitingForFunds && !outcomeUnknown) {');
    expect(src).toContain('setPolicyRefused(refusalHoldsApprove(reason, detail));');
    // Another coin releases the hold: the fee, and so the spend, can change.
    expect(src).toMatch(/setPickedCoin\(coin\);\s*\/\/[^\n]*\n\s*setPolicyRefused\(false\);/);
    // Where neither "Change" nor the notice action exists, the dialog's own
    // "Choose a coin" keeps the list reachable.
    expect(src).toMatch(
      /coinListOpener\(pickerModel, costLineModel != null, fundingModel\) === 'own' &&\s*!pickerOpen/
    );
    expect(src).toContain('data-testid="cat21-funding-choose-coin"');
    expect(src).toContain('open={pickerOpen || pickerModel.mustChoose}');
    expect(src).toContain('const fundingUtxos = useFreshFundingUtxos();');
    expect(src).toContain('const fundingQueryLoading = fundingUtxos.loading;');
    expect(src).toMatch(/pickedCoin,\s*fundingUtxos\.setKey,\s*fundingUtxos\.readFailed\s*\)/);
    const fresh = read(
      join(EXTENSION_ROOT, 'src/app/pages/cat21-confirm/use-fresh-funding-utxos.ts')
    );
    expect(fresh).toMatch(/useOnMount\(\(\) => \{\s*refetchUtxos\(\)\.then\(/);
    // The set comes from the address scan, which keeps no HTTP cache: the
    // fresh read asks the service directly, and "Try again" makes it a full
    // gap scan (see the block on Leather's API below).
    const queries = join(EXTENSION_ROOT, 'src/app/query/bitcoin/utxos');
    expect(read(join(queries, 'utxos.hooks.ts'))).toContain(
      'const fresh = await readAccountCoins(request)'
    );
    expect(read(join(queries, 'account-coins.ts'))).toContain(
      'await getUtxosService().getAccountUtxos(request, signal)'
    );
    expect(fresh).toContain("loading: read === 'reading' || (isLoading && !isError),");
    expect(fresh).toContain("readFailed: read === 'failed' || (read === 'fresh' && isError),");
    expect(src).toMatch(/model=\{fundingModel\}/);
  });

  it('the preview runs the SAME simulate the execute repeats, per funding action (mint, transfer, buy)', () => {
    // The dialog and the click must agree: each funding action goes through the
    // SDK core with the same inputs its execute uses. A mint tip changes the
    // funding target + coin pick, and a bid's price is part of what the buyer
    // coin must cover, so the preview MUST pass them or the notice/CTA can
    // diverge from what Approve funds. The manual surface threads its topology
    // so an asset coin becomes a notice the human can act on rather than an
    // opaque block.
    const src = read(join(REPO_ROOT, PREVIEW));
    // A mint previews through previewMint, simulateMint's page form: the same
    // plan, with a refusal of the landing sat returned beside the coins.
    expect(src).toMatch(/previewMint\(mintParams, ports\)/);
    expect(src).not.toMatch(/simulateMint\(/);
    expect(src).toMatch(/recipientAddress:\s*mint\.recipient/);
    expect(src).toMatch(/feeRatePerVbyte:\s*mint\.feeRate/);
    expect(src).toMatch(/tip:\s*\n?\s*mint\.tip/);
    expect(src).toMatch(/simulateTransfer\(/);
    expect(src).toMatch(/recipientAddress:\s*transfer\.recipient/);
    expect(src).toMatch(/simulateCreateBid\(/);
    expect(src).toMatch(/priceSats:\s*buy\.bidSats/);
    expect(src).toMatch(/sellerPaymentAddress:\s*buy\.sellerPaymentAddress/);
    // The buy preview reads the BUYER's resolved coin, the one createBid spends.
    expect(src).toMatch(/sim\.buyerFundingUtxo/);
    expect(src).toMatch(/fundingTopology:\s*resolveWalletFundingTopology\(/);
  });

  // Audit step 1.5 (maintainer decision): the agent gets the same funding answer
  // as a person, and the agent policy refuses to SPEND an asset coin, because
  // the owner opt-in for that does not exist (HQ). The gate and its
  // justification are two tests.
  it('GATE: every funding execute takes topology, pin and assetSpend from ONE helper; after-notice only with a previewed coin', () => {
    // Three funding executes exist (executeMint, executeTransfer, the
    // buyer-side createBid). Each spreads the helper's params and passes its
    // options; no `assetSpend:` or `fundingTopology:` literal outside the
    // helper can bypass it. `'after-notice'` (spend the asset coin the human
    // was shown) only on the manual path WITH the previewed coin; every other
    // path is `'refuse'`.
    const src = read(join(REPO_ROOT, SERVICE));
    expect(
      src.match(/const funding = fundingSelection\(mode,\s*accountCtx,\s*selectedFundingUtxo\)/g)
    ).toHaveLength(3);
    expect(src.match(/\.\.\.funding\.params,/g)).toHaveLength(3);
    expect(src.match(/\n\s*funding\.options\n\s*\);/g)).toHaveLength(3);
    expect(src).toMatch(
      /if \(mode === 'manual' && previewCoin != null\) \{\s*return \{\s*params: \{ fundingTopology, selectedFundingUtxo: previewCoin \},\s*options: \{ assetSpend: 'after-notice' \},/
    );
    expect(src).toMatch(
      /params: \{ fundingTopology, selectedFundingUtxo: null \},\s*options: \{ assetSpend: 'refuse' \},/
    );
    // The helper's two returns are the only places a policy is chosen.
    expect(src.match(/assetSpend: '/g)).toHaveLength(2);
  });

  it('JUSTIFICATION: an asset-spend refusal reaches the caller as its own typed reason with the coin and its assets', () => {
    // A refusal that drops the facts would leave an agent unable to see what
    // the notice shows a person, so mapCoreError maps the SDK error by `code`
    // to `asset-spend-not-permitted` carrying its plain-JSON `toJSON()`.
    const src = read(join(REPO_ROOT, SERVICE));
    expect(src).toMatch(
      /if \(isAssetSpendNotPermittedError\(err\)\) \{\s*return deniedAssetSpend\(err\.toJSON\(\)\);/
    );
    expect(src).toMatch(
      /reason: 'asset-spend-not-permitted',[\s\S]{0,80}assetSpendNotPermitted: json/
    );
  });

  it('the confirm route executes the action its route DECLARES, never one inferred from the payload shape (HARD RULE #6)', () => {
    // The background opens the route for the NMH method name and each Path-2
    // page navigates to its own route, so the route is the declaration. The
    // payload is bound to it (`declaredCat21Intent`) and dispatched on the
    // declared kind; a shape that is not the declared action is refused.
    const src = read(join(REPO_ROOT, ROUTE));
    expect(src).toMatch(/cat21ActionForRoute\(location\.pathname\)/);
    expect(src).toMatch(/declaredCat21Intent\(declaredAction,\s*requestedIntent\)/);
    expect(src).toMatch(/switch \(action\.kind\)/);
    expect(src).toMatch(/reason: 'intent-shape-invalid'/);
    // No shape sniffing picks the service method.
    expect(src).not.toMatch(/'(bidSats|priceSats|bidPsbt|catId)' in action/);
  });

  it('the Path-3 autoconfirm signs without a click ONLY for an NMH request declaring mode autonomous (audit T1)', () => {
    // Without this guard the route auto-signs every NMH request, so an agent
    // could move cats or funds silently, agent mode on or off, by omitting
    // `mode`. The predicate is unit-tested (auto-confirm-gate.spec.ts); this pins
    // that the autoconfirm effect consults it before it confirms.
    const src = read(join(REPO_ROOT, ROUTE));
    expect(src).toMatch(
      /\n\s+if \(!mayAutoConfirm\(urlRequest\)\) return;[\s\S]{0,4500}confirm\(declaredRequest\);/
    );
    expect(src.match(/confirm\(declaredRequest\);/g)).toHaveLength(1);
  });

  it('the Path-3 autoconfirm waits for today’s booked spend before it confirms', () => {
    // The caps count from the spend ledger's figure (`spentToday`); an
    // autoconfirm before that read is in is refused for the missing figure,
    // not by the caps. The read is the deps' own query (one read).
    const src = read(join(REPO_ROOT, ROUTE));
    expect(src).toContain('const spentToday = useCat21SpentToday();');
    // A read made for this dialog: a cached or stored figure does not count.
    expect(src).toMatch(
      /if \(!spentToday\.isFetchedAfterMount \|\| spentToday\.isFetching\) return;\s*if \(spentToday\.isError\) \{[\s\S]{0,300}detail: `spend-ledger-not-read: \$\{spentToday\.error\.message\}`[\s\S]{0,120}return;\s*\}\s*(?:\/\/[^\n]*\s*)*if \(typeof spentToday\.data === 'object'\) \{[\s\S]{0,200}agentLockedDetail\(spentToday\.data\.opensAt\)[\s\S]{0,60}return;\s*\}\s*(?:\/\/[^\n]*\s*)*if \(shownLimits\.state === 'checking'\) return;/
    );
    // Then for the limits themselves; a failed read is answered, never confirmed.
    expect(src).toMatch(
      /if \(shownLimits\.state === 'checking'\) return;\s*if \(shownLimits\.state === 'not-read'\) \{[\s\S]{0,300}return;\s*\}\s*autoConfirmedRef\.current = true;\s*confirm\(declaredRequest\);/
    );
    const deps = read(join(EXTENSION_ROOT, 'src/app/pages/cat21-confirm/use-cat21-rpc-deps.ts'));
    expect(deps).toContain('const spentTodayQuery = useCat21SpentToday();');
  });

  it('the confirm route renders a funding-block denial from its structured cause, not the SDK wording', () => {
    // The SDK documents branching on `cause`; the text match in the copy is only
    // the fallback for a denial without it.
    // The route hands the whole denial to `clickRefusalView`, which passes the
    // structured cause on (and keeps the SDK's own sentence for a refusal that
    // asks for a confirmation).
    const src = read(join(REPO_ROOT, ROUTE));
    expect(src).toMatch(/const refusal = clickRefusalView\(result\.value\);/);
    expect(src).toMatch(/setError\(refusal\.error\);/);
    const copy = read(
      join(EXTENSION_ROOT, 'src/app/features/cat21-confirmation/cat21-error-copy.ts')
    );
    expect(copy).toMatch(
      /humanizeCat21Error\(denial\.reason,\s*denial\.detail,\s*denial\.funding\?\.cause\)/
    );
  });

  it('a click refused for its confirmation shows the SDK’s sentence above what goes along, and reads the requests again', () => {
    // The sentence ("Read the list below again ...") stands above the list,
    // and every source of the boxes is read again, so they show the requests
    // as they are now, unticked.
    const src = read(join(REPO_ROOT, ROUTE));
    expect(src).toMatch(/setConsentRefusal\(refusal\.consentRefusal\);/);
    expect(src).toMatch(/if \(refusal\.consentRefusal\) readConsentRequestsAgain\(\);/);
    const reread =
      /function readConsentRequestsAgain\(\) \{([\s\S]*?)\n {2}\}/.exec(src)?.[1] ?? '';
    for (const key of ['cat21-funding-preview', 'cat21-accept-consent-request', 'cat21-cat-unit']) {
      expect(reread).toContain(`['${key}']`);
    }
    expect(reread).toMatch(/resetQueries\(\{ queryKey \}\)/);
    // It follows only the boxes on screen: the cat coin's while its notice shows it.
    expect(src).toMatch(
      /const catCoinBox =\s*catUnitView != null && consentBoxShown\(catUnitView, assetConsentRequest\)/
    );
    expect(src).toMatch(/\[\.\.\.\(catCoinBox \? \[catCoinBox\] : \[\]\), \.\.\.landingBoxes\]/);
    // The sentence comes first in the funding slot, before the list it names.
    expect(src).toMatch(
      /data-testid="cat21-consent-refusal"[\s\S]*?\{shownAssetText\(refusalSentence\)\}[\s\S]*?\{fundingArea\}/
    );
  });

  it('the BTC fee inputs take fractional rates and the replacement fee follows the SDK rules', () => {
    // Code only: an upstream rule kept inside a HACK comment does not count.
    function code(path: string): string {
      return read(join(EXTENSION_ROOT, path)).replace(/\/\*[\s\S]*?\*\//g, '');
    }
    const customFee = code('src/app/components/bitcoin-custom-fee/bitcoin-custom-fee.tsx');
    const customFeeRate = code('src/app/components/bitcoin-custom-fee/custom-fee-rate.ts');
    expect(customFee + customFeeRate).not.toMatch(/\.integer\(/);
    expect(customFee).toMatch(/customFeeRateSchema\(/);
    expect(customFeeRate).toMatch(/test: value => isRelayableFeeRate\(value\)/);
    const rbf = code(
      'src/app/features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts'
    );
    expect(rbf).not.toMatch(/\.integer\(/);
    expect(rbf).toMatch(/const newFee = payload\.feeSats;/);
    // One answer for the line in the dialog and for the signature.
    expect(rbf).toMatch(/const shown = quoteFee\(values\.feeRate\);/);
    expect(rbf).toMatch(/feeSats: shown\.feeSats,/);
    expect(rbf).toMatch(/newTx\.fee !== BigInt\(payload\.feeSats\)/);
    expect(rbf).toMatch(/return quoteReplacementFee\(feeRate, \{/);
    expect(rbf).toMatch(/replacementVsize: replacementVsize\(weight, inputs\.length\),/);
    // The original's real size, and the single change output the increase comes from.
    expect(rbf).toMatch(/const \{ inputs, outputs, weight \} = original;/);
    expect(rbf).toMatch(/change:\s*changeOutputs\.length === 1\s*\?/);
  });

  it('every fee-rate field takes a fractional rate (no browser step of 1)', () => {
    for (const page of [
      'src/app/pages/cat21-mint/cat21-mint-page.tsx',
      'src/app/pages/cat21-transfer/cat21-transfer-page.tsx',
      'src/app/pages/cat21-buy/cat21-buy-page.tsx',
    ]) {
      expect(read(join(EXTENSION_ROOT, page))).toMatch(
        /name="feeRate"\s+type="number"\s+step="any"/
      );
    }
    expect(
      read(
        join(
          EXTENSION_ROOT,
          'src/app/pages/cat21-agent-policy-wizard/cat21-agent-policy-wizard.tsx'
        )
      )
    ).toMatch(/name="maxFeeRateSatPerVbyte"\s+type="number"\s+step="any"/);
  });

  it('every confirm route mounts a fresh dialog, so no pick or state carries into another action', () => {
    const routes = read(join(EXTENSION_ROOT, 'src/app/routes/app-routes.tsx'));
    expect(routes.match(/<Cat21ConfirmDialogRoute \/>/g)).toHaveLength(5);
    expect(routes).not.toMatch(/<Cat21ConfirmRoute \/>/);
    expect(read(join(REPO_ROOT, ROUTE))).toMatch(
      /<Cat21ConfirmRoute key=\{`\$\{location\.key\}\|\$\{location\.pathname\}\$\{location\.search\}`\} \/>/
    );
  });

  it('the confirm route pins the previewed coin into mint, transfer AND place_bid', () => {
    const src = read(join(REPO_ROOT, ROUTE));
    // The coin the preview showed, picked or the SDK's own choice, is pinned,
    // so execution spends the coin the dialog and its cost line name.
    expect(src).toMatch(/const previewCoin = fundingPreviewCoin\(fundingState\)/);
    // The funding pick reads the set fresh, so a pinned coin that vanished
    // since the preview is refused instead of being spent again.
    const deps = read(join(EXTENSION_ROOT, 'src/app/pages/cat21-confirm/use-cat21-rpc-deps.ts'));
    expect(deps).toContain('const utxos = await readFreshUtxosRef.current();');
    expect(src).toMatch(/service\.placeBid\(named\(action\.intent\),\s*transport,\s*previewCoin\)/);
    // An ask or bid from the popup's own forms names what the dialog showed
    // on its coin (`withShownCoinNames`); an agent's request keeps its names.
    expect(src).toMatch(/service\.createAsk\(named\(action\.intent\),\s*transport\)/);
    expect(src).toMatch(/transport === 'popup' \? withShownCoinNames\(bid, catUnit\) : bid/);
    expect(src).toMatch(
      /service\.transfer\(action\.intent,\s*transport,\s*previewCoin,\s*confirmedConsents\)/
    );
    expect(src).toMatch(/service\.acceptBid\(action\.intent,\s*transport,\s*confirmedConsents\)/);
    expect(src).toMatch(
      /service\.mint\(\s*action\.intent,\s*transport,\s*previewCoin,\s*mintLandingConsents\(mintLanding, assetConsents\)\s*\)/
    );
    // A mint's landing holds Approve while a request is open, and its sentence is
    // then the only refusal shown. That a transaction may be out is no refusal and
    // stays beside it.
    expect(src).toContain(
      'const landingRequestOpen = mintLandingHoldsApprove(mintLanding, assetConsents);'
    );
    expect(src).toContain(
      'submitError={(landingRequestOpen || agentLock) && !outcomeUnknown ? null : shownError}'
    );
    expect(src).toMatch(/const isReasonSaid =[^;]*\|\| consentRequestOpen;/);
  });
});

describe('audit H4: cat21-ord query cache keys are NOT persisted to disk', () => {
  // Without this filter the wallet writes a permanent on-disk log of
  // which BTC addresses the user has viewed and which cats live
  // there (cache key starts with the address). The
  // shouldDehydrateQuery predicate is what keeps them out.
  const PERSISTENCE = 'apps/extension/src/app/common/persistence.ts';

  it('persistQueryClient passes dehydrateOptions.shouldDehydrateQuery', () => {
    const src = read(join(REPO_ROOT, PERSISTENCE));
    expect(src).toMatch(/dehydrateOptions:\s*\{[\s\S]{0,200}shouldDehydrateQuery:/);
  });

  it('CAT21_PRIVACY_LEAK_KEY_PREFIXES lists cat21-ord-* (the primary address-shaped key)', () => {
    const src = read(join(REPO_ROOT, PERSISTENCE));
    expect(src).toMatch(/CAT21_PRIVACY_LEAK_KEY_PREFIXES[\s\S]{0,400}'cat21-ord-'/);
    expect(src).toMatch(/CAT21_PRIVACY_LEAK_KEY_PREFIXES[\s\S]{0,400}'http-cat21-ord-'/);
  });

  it('CAT21_PRIVACY_LEAK_KEY_PREFIXES lists cat21-funding-preview (its intent key carries the recipient address)', () => {
    // The funding-safety preview query keys on the intent, whose `recipient` is
    // a destination address. Persisting it would leak who the user pays to disk.
    const src = read(join(REPO_ROOT, PERSISTENCE));
    expect(src).toMatch(/CAT21_PRIVACY_LEAK_KEY_PREFIXES[\s\S]{0,600}'cat21-funding-preview'/);
  });

  it("CAT21_PRIVACY_LEAK_KEY_PREFIXES lists cat21-replacement-descendants (the account's own txid)", () => {
    const src = read(join(REPO_ROOT, PERSISTENCE));
    expect(src).toMatch(
      /CAT21_PRIVACY_LEAK_KEY_PREFIXES[\s\S]{0,1000}'cat21-replacement-descendants'/
    );
  });

  it('CAT21_PRIVACY_LEAK_KEY_PREFIXES lists cat21-agent-limits (its accounts name the wallet)', () => {
    const src = read(join(EXTENSION_ROOT, 'src/app/common/persistence.ts'));
    expect(src).toMatch(/CAT21_PRIVACY_LEAK_KEY_PREFIXES[\s\S]{0,1700}'cat21-agent-limits'/);
  });

  it('CAT21_PRIVACY_LEAK_KEY_PREFIXES lists cat21-spent-today (a stored figure would stand in for today’s)', () => {
    const src = read(join(EXTENSION_ROOT, 'src/app/common/persistence.ts'));
    expect(src).toMatch(/CAT21_PRIVACY_LEAK_KEY_PREFIXES[\s\S]{0,1400}'cat21-spent-today'/);
  });

  it('CAT21_PRIVACY_LEAK_KEY_PREFIXES lists cat21-cat-unit (an outpoint and the cats on it)', () => {
    // The dialog's cat line keys on the cat UTXO's outpoint and holds the cats
    // on it. Persisted, it would log which coin the user moved and could stand
    // in for the fresh read the next dialog's Approve depends on.
    const src = read(join(REPO_ROOT, PERSISTENCE));
    expect(src).toMatch(/CAT21_PRIVACY_LEAK_KEY_PREFIXES[\s\S]{0,800}'cat21-cat-unit'/);
  });
});

describe('audit H2: agentPolicy slice is persisted across MV3 suspend', () => {
  // Without this, `spentToday` resets to `{}` on every service-worker
  // wake; an agent could blow through the daily cap by triggering
  // worker idle. The persist whitelist is the single point that
  // determines what survives suspend.
  it('redux-persist whitelist includes agentPolicy', () => {
    const src = read(join(EXTENSION_ROOT, 'src/shared/storage/redux-persist.ts'));
    expect(src).toMatch(/whitelist:[\s\S]{0,800}'agentPolicy'/);
  });
});

describe('iter 13a: Settings menu surfaces the Cat21 Agent Mode entry', () => {
  // Without this pin, a future refactor that drops the settings link
  // would leave the wizard reachable only by typing the route URL, and
  // the per-account policy (spend caps, fee ceiling, counterparty
  // allowlist, operation allowlist) becomes invisible to users.

  const MENU = 'apps/extension/src/app/pages/settings/menu-buttons.tsx';

  it('settings menu links to RouteUrls.Cat21AgentPolicy', () => {
    const src = read(join(REPO_ROOT, MENU));
    expect(src).toMatch(/navigate\(RouteUrls\.Cat21AgentPolicy\)/);
  });

  it('settings entry carries a stable data-testid for E2E hooks', () => {
    const src = read(join(REPO_ROOT, MENU));
    expect(src).toMatch(/data-testid="cat21-agent-mode-settings-button"/);
  });
});

describe('iter 12g: background.ts wires installCat21NmhAgent at boot', () => {
  // Without these pins, a future refactor that strips the boot call
  // from background.ts leaves Path 3 silently dead: the surface
  // exists in source but no connectNative port ever opens.

  const BACKGROUND = 'apps/extension/src/background/background.ts';

  it('background.ts calls installCat21NmhAgent (Path 3 boot wire)', () => {
    const src = read(join(REPO_ROOT, BACKGROUND));
    expect(src).toMatch(/installCat21NmhAgent\s*\(/);
  });

  it('background.ts bootstraps the probe-state cache before the install (cache.read returns DEFAULT_STATE until then)', () => {
    const src = read(join(REPO_ROOT, BACKGROUND));
    expect(src).toMatch(/makeBackgroundProbeStateCache\s*\(/);
    expect(src).toMatch(/cat21ProbeStateCache\.bootstrap\(\)/);
  });

  it('background.ts hands cat21OrdClient + cache into makeReadOnlyProbeWires', () => {
    const src = read(join(REPO_ROOT, BACKGROUND));
    expect(src).toMatch(/makeReadOnlyProbeWires\s*\(/);
    expect(src).toMatch(/cat21OrdClient:\s*getCat21OrdApiClient\(\)/);
  });

  it('background.ts uses triggerRequestPopupWindowOpen as the popup-open mechanism', () => {
    const src = read(join(REPO_ROOT, BACKGROUND));
    expect(src).toMatch(/triggerPopupOpen:\s*triggerRequestPopupWindowOpen/);
  });
});

describe('iter 16: SDK validateCat21Operation is the single gate (no consumer-side invariants)', () => {
  // The wallet used to have an `invariants/` folder with four
  // per-flow gates and a `Validated<I>` brand. Both were deleted
  // when validateCat21Operation landed in ordpool-sdk. These pins
  // prevent a future commit from quietly bringing them back.

  it('the wallet has NO invariants/ folder (deleted; SDK gate is authority)', () => {
    expect(() =>
      read(join(EXTENSION_ROOT, 'src/background/cat21/invariants/mint-invariants.ts'))
    ).toThrow();
    expect(() =>
      read(join(EXTENSION_ROOT, 'src/background/cat21/invariants/transfer-invariants.ts'))
    ).toThrow();
    expect(() =>
      read(join(EXTENSION_ROOT, 'src/background/cat21/invariants/create-ask-invariants.ts'))
    ).toThrow();
    expect(() =>
      read(join(EXTENSION_ROOT, 'src/background/cat21/invariants/accept-bid-invariants.ts'))
    ).toThrow();
  });

  it('the wallet does not export a Validated<I> brand from types.ts', () => {
    // The phantom Validated<I> brand is gone; the discriminated-union
    // return type from validateCat21Operation IS the runtime witness
    // that the gate ran. A regression that re-adds the brand also
    // re-introduces the layer the gate replaced.
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/types.ts'));
    expect(src).not.toMatch(/export type Validated/);
    expect(src).not.toMatch(/ValidatedBrand/);
  });

  it('cat21-rpc.service.ts imports validateCat21Operation from ordpool-sdk/core', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    expect(src).toMatch(/validateCat21Operation[\s\S]{0,400}from\s+['"]ordpool-sdk\/core['"]/);
  });

  it('every Cat21RpcService method runs the SDK gate before any other work', () => {
    // The contract pin: the SDK gate runs FIRST in every rpc method body.
    // mint, transfer and create_ask go through `openPipeline` (gate, then
    // signing mode). accept_bid and buy go through `gatePipeline` alone,
    // resolve what the policy checks (the bid's validated buyers, the
    // seller's cat address), then `resolvePipelineMode`. Both helpers reach
    // `runGate` through `gatePipeline`. A refactor that inlines or skips the
    // gate breaks these regexes.
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    for (const kind of ['mint', 'transfer', 'create_ask']) {
      expect(src).toMatch(new RegExp(`openPipeline\\(\\s*\\{\\s*kind:\\s*'${kind}'`));
    }
    for (const kind of ['accept_bid', 'place_bid']) {
      expect(src).toMatch(new RegExp(`gatePipeline\\(\\s*\\{\\s*kind:\\s*'${kind}'`));
    }
    // openPipeline gates through gatePipeline, which calls runGate (no
    // slip-around path).
    expect(src).toMatch(/const gated = this\.gatePipeline\(operation\);/);
    expect(src).toMatch(/runGate\(operation,/);
  });

  it('cat21-rpc.service.ts has no `enforce*Invariants` references (no fallback path)', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    expect(src).not.toMatch(/enforce[A-Z]\w+Invariants/);
  });

  it('gateConfig wires ownPaymentAddress + cap defaults (no self-send + fee/price ceilings)', () => {
    // Pin the three pieces of wallet policy the gate config encodes.
    // Without these, an agent could silently mint to the wallet's own
    // change address, run the fee rate above congestion peaks, or
    // create a bid with a fat-finger 21000000000 sats price.
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    expect(src).toMatch(/ownPaymentAddress:\s*accountCtx\.paymentAddress/);
    expect(src).toMatch(/maxFeeRatePerVbyte:\s*1000/);
    expect(src).toMatch(/maxPriceSats:\s*21_000_000_000/);
  });

  it('gateConfig forwards accountCtx.allowedOperations to the SDK gate when set', () => {
    // Pin the iter-16b wire: the per-account agent-policy's
    // operation-kind allowlist must reach the SDK structural gate.
    // Without this, a "mint only" agent policy would be silently
    // ineffective at the structural gate (the agent-policy
    // evaluator might also enforce, but the structural gate runs
    // first and gives the cleanest deny reason).
    const src = read(join(EXTENSION_ROOT, 'src/background/cat21/cat21-rpc.service.ts'));
    expect(src).toMatch(/allowedOperations:\s*accountCtx\.allowedOperations/);
  });

  it('use-cat21-rpc-deps reads allowedOperations from the limits the service worker read and strips the cat21_ prefix', () => {
    const src = read(join(EXTENSION_ROOT, 'src/app/pages/cat21-confirm/use-cat21-rpc-deps.ts'));
    expect(src).toMatch(
      /limitsRef\.current = shownLimits\.state === 'read' \? shownLimits\.limits : 'unreadable';/
    );
    expect(src).toMatch(
      /const policy = readStoredAgentPolicy\(limitsRef\.current\);[\s\S]{0,400}allowedOperations: stripCat21Prefix\(policy\?\.allowedOperations\)/
    );
    // The prefix-strip implementation lives in the sibling helper (unit-tested
    // in cat21-rpc-deps.helper.spec.ts); the hook imports and calls it.
    const helper = read(
      join(EXTENSION_ROOT, 'src/app/pages/cat21-confirm/cat21-rpc-deps.helper.ts')
    );
    expect(helper).toMatch(/'cat21_'\.length/);
  });
});

describe('iter 12g-prep3: decodeWalletProbeState fail-closed contract', () => {
  // The decoder's whole purpose is to fail closed at every step:
  // missing slice, malformed slice, wrong shape → return DEFAULT_STATE.
  // A future "make it strict" refactor would silently break the
  // agent's graceful-degradation contract. These specs pin the
  // structural shape that keeps the decoder defensive.

  const DECODER = 'apps/extension/src/background/cat21/decode-wallet-probe-state.ts';

  it('isRecord guard rejects arrays and null before dereferencing slice fields', () => {
    // Without `!Array.isArray(value)` the decoder would happily treat
    // a top-level array as an object; without `value !== null` it
    // would crash on `outer.networks` for a JSON `null` envelope.
    const src = read(join(REPO_ROOT, DECODER));
    expect(src).toMatch(/value\s*!==\s*null/);
    expect(src).toMatch(/!Array\.isArray\(value\)/);
  });

  it('sliceOf passes on only an object, so a malformed slice cannot crash the whole decode', () => {
    // The slices are stored as objects (redux-persist, serialize: false).
    // Without the guard, one bad slice (e.g. networks: 'malformed{') would
    // be dereferenced and the agent would see "could not read request from
    // storage" instead of DEFAULT_STATE.
    const src = read(join(REPO_ROOT, DECODER));
    expect(src).toMatch(
      /function\s+sliceOf\([\s\S]{0,120}return\s+isRecord\(value\)\s*\?\s*value\s*:\s*undefined/
    );
  });

  it('activeAccountAddress is unconditionally returned as undefined (popup-tied derivation)', () => {
    // Pinning this prevents a well-meaning future commit from
    // accidentally returning '' or a default address; the probe
    // contract relies on undefined to skip the cat21-ord query.
    const src = read(join(REPO_ROOT, DECODER));
    expect(src).toMatch(/activeAccountAddress:\s*undefined/);
  });

  it('network normalisation is binary mainnet-vs-everything-else (regtest, signet, etc. fold to testnet)', () => {
    const src = read(join(REPO_ROOT, DECODER));
    expect(src).toMatch(/id\s*===\s*'mainnet'\s*\?\s*'mainnet'\s*:\s*'testnet'/);
  });
});

describe('Stacks off in cat21-wallet: no path reaches Hiro, BNS v2, Gamma or Sanity', () => {
  // The Stacks plumbing inherited from Leather sends nothing. Two layers: the
  // guard in src/shared/server-guard.ts refuses every server outside the table,
  // those hosts too, in the pages and the service worker, and every caller and
  // surface the wallet renders is switched off at its source, so the guard
  // never has to fire and no Stacks number or link is shown. An upstream
  // Leather sync that restores any of these lines turns this block red.

  /**
   * Code only: an upstream line kept inside a HACK comment does not count.
   * Block comments are removed only where they open a line (`/*` inside a
   * string such as `'https://host/*'` is not a comment), line comments only
   * as whole lines.
   */
  function code(path: string): string {
    return read(join(EXTENSION_ROOT, path))
      .replace(/^\s*(?:\{\s*)?\/\*[\s\S]*?\*\/(?:\s*\})?/gm, '')
      .replace(/^\s*\/\/.*$/gm, '');
  }

  it('the guard refuses the switched-off hosts', () => {
    const hosts = [
      'hiro.so',
      'bnsv2.com',
      'gamma.io',
      'sanity.io',
      'api.leather.io',
      'alexlab.co',
      'alexgo.io',
    ];
    const asked = hosts.flatMap(host => [`https://${host}/x`, `https://api.${host}/x`]);
    expect(asked.filter(url => isListedServer(url))).toEqual([]);
    expect(code('src/shared/server-guard.ts')).toContain('isListedServer(url.href)');
    expect(code('src/shared/stacks-switched-off.ts')).toContain(
      'export const stacksSwitchedOff = true;'
    );
  });

  it.each(['src/app/index.tsx', 'src/background/background.ts'])(
    '%s installs the guard with its first import',
    entry => {
      const firstImport = code(entry).match(/^import .*$/m);
      expect(firstImport?.[0]).toBe("import '@shared/install-server-guard';");
    }
  );

  it('the install module installs the guard', () => {
    expect(code('src/shared/install-server-guard.ts')).toMatch(/^installServerGuard\(\);$/m);
  });

  it('account addresses carry no Stacks address, so the services skip their Stacks half', () => {
    const src = code('src/app/services/accounts/use-account-addresses.ts');
    expect(src).toContain('createAccountAddresses(accountId, accountXpubs);');
    expect(src).not.toContain('useStacksAccount(');
  });

  it.each([
    'src/app/features/errors/app-error-boundary.tsx',
    'src/app/pages/settings/menu-buttons.tsx',
    'src/app/components/connect-account/connect-account.layout.tsx',
    'src/app/components/rpc-transaction-request/transaction-header.tsx',
    'src/app/pages/rpc-send-transfer/rpc-send-transfer.tsx',
  ])('%s leads to no page of Leather', path => {
    expect(code(path)).not.toMatch(/https:\/\/[\w.]*leather|LEATHER_\w+/u);
  });

  it('the line of an account shows no Stacks address', () => {
    expect(code('src/app/components/account/account-addresses.tsx')).not.toMatch(/stacks/iu);
  });

  it('the answer to getAddresses carries no Stacks address', () => {
    expect(code('src/app/pages/rpc-get-addresses/use-get-addresses.ts')).not.toMatch(
      /StacksAccount|StxAddress|stxPublicKey|'STX'/u
    );
  });

  it('both BNS account-name queries are disabled', () => {
    const src = code('src/app/common/hooks/account/use-account-names.ts');
    expect(src.match(/enabled: false,/g)).toHaveLength(2);
  });

  /** Every file a screen is drawn from: the app and the shared components. */
  const surfaceFiles = findFiles(
    [join(EXTENSION_ROOT, 'src/app'), join(REPO_ROOT, 'packages/ui/src')],
    SOURCE_EXTS
  )
    .filter(file => !/\.(?:spec|stories|native)\.tsx?$/u.test(file))
    .map(file => relative(EXTENSION_ROOT, file));

  function surfaceFilesWith(pattern: RegExp) {
    return surfaceFiles.filter(file => pattern.test(code(file)));
  }

  it('no screen has a learn section or asks Sanity for one', () => {
    expect(
      surfaceFilesWith(
        /createLearnSectionQueryConfig|@leather\.io\/cms|\bLearn(?:Layout|Item)\b|getLearnIcon|-learn['"]|>\s*Learn\s*</u
      )
    ).toEqual([]);
    expect(
      existsSync(
        join(EXTENSION_ROOT, 'src/app/features/collectibles/components/collectibles-learn.tsx')
      )
    ).toBe(false);
    expect(code('src/app/pages/cat21-list/cat21-list.tsx')).not.toContain('Learn');
  });

  // Goes with the Stacks removal. The list only shrinks.
  const stacksScreensWithGuide = [
    'src/app/components/fees-row/components/fees-row.layout.tsx',
    'src/app/features/dialogs/edit-nonce-dialog/edit-nonce-dialog.tsx',
  ];

  it('no screen leads to a guide of Leather, except the listed Stacks screens', () => {
    expect(
      surfaceFilesWith(
        /Getting Started with|LEATHER_(?:GUIDES|LEARN|SUPPORT)_URL|LEATHER_GITBOOK|leather\.io\/(?:guides|learn|contact|support)|leather\.gitbook\.io/u
      ).sort()
    ).toEqual(stacksScreensWithGuide);
  });

  it('nothing new of the app asks whether Stacks is switched off', () => {
    // Each switch hides a piece of Stacks that is still there and goes with it, so the list
    // only shrinks. The import counts too.
    const app = findFiles([join(EXTENSION_ROOT, 'src/app')], SOURCE_EXTS)
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      .map(file => relative(EXTENSION_ROOT, file));
    const mentions = app
      .map(file => [file, code(file).match(/\bstacksSwitchedOff\b/gu)?.length ?? 0] as const)
      .filter(([, count]) => count > 0);
    expect(Object.fromEntries(mentions)).toEqual({
      'src/app/components/generic-error/generic-error.layout.tsx': 2,
      'src/app/features/activity-list/activity-list-legacy.tsx': 2,
      'src/app/features/asset-list/token-list.tsx': 4,
      'src/app/features/collectibles/components/collectibles-empty.tsx': 2,
      'src/app/pages/receive/components/receive-collectibles.tsx': 2,
      'src/app/pages/receive/components/receive-tokens.tsx': 2,
      'src/app/query/sbtc/sbtc-deposits.query.ts': 2,
    });
  });

  it('no screen carries an sBTC or Stacking guide', () => {
    expect(
      surfaceFilesWith(
        /LEATHER_(?:SBTC|STACKING)_URL|What is sBTC|Learn more about stacking|leather\.io\/(?:sbtc|stacking)/iu
      )
    ).toEqual([]);
  });

  it('no screen shows a promo card or promotes an app or a channel of Leather', () => {
    expect(
      surfaceFilesWith(
        /\bPromo(?:Banner|Card)|promo-(?:banner|card)|\busePromos\b|LEATHER_(?:APP|EXTENSION_CHROME_STORE)_URL|https:\/\/app\.leather\.io|leather\.io\/wallet|bridge\.stacks\.co|leatherbtc|Mobile app is here|buybitcoinworldwide|fee calculator|faucet/u
      )
    ).toEqual([]);
    expect(code('src/app/pages/home/home.tsx')).not.toContain('stacksSwitchedOff');
  });

  it('the restore lookup decides the account count from both BTC addresses alone', () => {
    const src = code('src/app/store/software-keys/software-key.actions.ts');
    expect(src).toContain('return hasNativeSegwitHistory || hasTaprootHistory;');
    expect(src).not.toContain('getStxAddressBalance');
    expect(src).not.toContain('fetchNamesForAddress');
  });

  it.each([
    // [file, how many Stacks surfaces it gates]
    ['src/app/features/asset-list/token-list.tsx', 3],
    ['src/app/features/collectibles/components/collectibles-empty.tsx', 1],
    ['src/app/components/generic-error/generic-error.layout.tsx', 1],
    ['src/app/pages/receive/components/receive-tokens.tsx', 1],
    ['src/app/pages/receive/components/receive-collectibles.tsx', 1],
  ])('%s gates its Stacks surfaces on the switch', (path, count) => {
    expect(code(path).match(/\{!stacksSwitchedOff &&/g)).toHaveLength(count);
  });

  // The Home action row's one Stacks surface was the Swap button; the swap is
  // deleted, so the row has neither a Swap button nor a Stacks gate.
  it('the Home action row has no Swap button', () => {
    const src = code('src/app/pages/home/components/account-actions-current/account-actions.tsx');
    expect(src).not.toMatch(/Swap/u);
    expect(src).not.toMatch(/stacksSwitchedOff/u);
  });

  it('the legacy activity list gives its Stacks and sBTC queries no address', () => {
    const src = code('src/app/features/activity-list/activity-list-legacy.tsx');
    expect(src).toContain("const stxAddress = stacksSwitchedOff ? '' : currentStxAddress;");
  });

  it('the sBTC deposits never fetch their Stacks list', () => {
    expect(code('src/app/query/sbtc/sbtc-deposits.query.ts')).toContain(
      'enabled: !stacksSwitchedOff,'
    );
  });

  /**
   * A read of ALEX: its package or a file of it, or a name of ALEX in a file
   * that takes something from a package of the repository.
   */
  function readsAlex(source: string) {
    if (!/alex/iu.test(source)) return false;
    const names: string[] = [];
    const modules: string[] = [];
    function visit(node: ts.Node) {
      if (ts.isIdentifier(node)) names.push(node.text);
      if (ts.isStringLiteralLike(node)) modules.push(node.text);
      ts.forEachChild(node, visit);
    }
    visit(ts.createSourceFile('a.tsx', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX));
    return (
      modules.some(name => /(?:^|\/)alex-sdk(?:\/|$)/u.test(name)) ||
      (modules.some(name => name.startsWith('@leather.io/')) &&
        [...names, ...modules].some(name => /alex/iu.test(name)))
    );
  }

  it.each([
    "import { alex } from '@leather.io/query';",
    "import {\n  alex,\n  other,\n} from '@leather.io/query';",
    "import {\n  other,\n  type AlexThing as Thing,\n} from\n  '@leather.io/query';",
    "export { alex } from '@leather.io/query';",
    "import * as q from '@leather.io/query';\nq.alex();",
    "import * as q from '@leather.io/query';\nq['alex']();",
    "const { alex } = await import('@leather.io/query');",
    'const q = await import(`@leather.io/query`);\nq.alex();',
    "import { AlexSDK } from 'alex-sdk';",
    "await import('alex-sdk');",
    'await import(`alex-sdk`);',
    "import '../query/common/alex-sdk/a';",
  ])('knows a read of ALEX: %s', source => {
    expect(readsAlex(source)).toBe(true);
  });

  it.each([
    "import { a } from './alex';\nimport { b } from './b';",
    "// alex\nimport { b } from '@leather.io/query';",
  ])('knows what reads nothing of ALEX: %s', source => {
    expect(readsAlex(source)).toBe(false);
  });

  it('no source of the extension reads the list or the prices of ALEX', () => {
    const readers = findFiles([join(EXTENSION_ROOT, 'src')], SOURCE_EXTS)
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      .filter(file => readsAlex(read(file)))
      .map(file => relative(EXTENSION_ROOT, file));
    expect(readers).toEqual([]);
  });

  it('the BTC price comes from ordpool’s API only, no price vendor is asked', () => {
    const hooks = code('src/app/query/common/market-data/market-data.hooks.ts');
    expect(hooks).toContain('const { data: ordpool } = useOrdpoolMarketDataQuery(currency);');
    expect(hooks).toContain('{ result: ordpool, selector: selectOrdpoolUsdPrice },');
    expect(hooks).not.toMatch(/useCoinGeckoMarketDataQuery|useBinanceMarketDataQuery/);
    for (const vendor of ['binance', 'coingecko']) {
      // The upstream vendor files are kept, wholly commented out.
      expect(
        code(`src/app/query/common/market-data/vendors/${vendor}-market-data.query.ts`).trim()
      ).toBe('');
    }
    expect(
      read(join(REPO_ROOT, 'packages/services/src/infrastructure/api/ordpool/ordpool-prices.ts'))
    ).toContain("const ordpoolPricesUrl = requireServerFor('price', 'mainnet');");
    expect(serverFor('price', 'mainnet')).toBe('https://api.ordpool.space/api/v1/prices');
    expect(code('src/app/query/common/market-data/vendors/ordpool-market-data.query.ts')).toContain(
      'queryFn: () => fetchOrdpoolPrices(),'
    );
  });

  it('the balance and the service worker take the BTC price from the same ordpool source', () => {
    const service = read(join(REPO_ROOT, 'packages/services/src/market/market-data.service.ts'));
    expect(service.match(/await fetchOrdpoolPrices\(\)/g)).toHaveLength(2);
    expect(code('src/background/monitors/address-monitors/bitcoin-transaction-monitor.ts')).toMatch(
      /fetchOrdpoolPrices\(\)\s*\.then\(prices =>\s*sendNotification\(title, `\$\{text\} \(\$\$\{\(btcValue \* prices\.USD\)\.toFixed\(2\)\}\)`\)/
    );
    expect(
      code('src/background/monitors/address-monitors/bitcoin-transaction-monitor.ts')
    ).not.toContain('readMempooWsBtcPriceUsd');
  });

  it('the wallet config is bundled: nothing is fetched from Leather’s GitHub', () => {
    // The remote config can put text into the wallet (in-app messages) and
    // switch BTC send off; the wallet serves its bundled values instead.
    const src = code('src/app/query/common/remote-config/remote-config.query.ts');
    expect(src).toMatch(
      /function fetchLeatherConfig\(\): Promise<RemoteConfig> \{\s*return Promise\.resolve\(cat21WalletConfig\);\s*\}/
    );
    expect(src).toContain('queryFn: () => fetchLeatherConfig(),');
    expect(src).not.toContain('githubusercontent');
    expect(src).not.toMatch(/^import axios/m);
  });

  it('the manifest asks for no Hiro host permission', async () => {
    const { default: generateManifest } = await import('../../scripts/generate-manifest.js');
    expect(generateManifest('0.0.0').host_permissions).toEqual([
      'https://api.ordpool.space/*',
      'https://ord.ordpool.space/*',
      'https://ord.cat21.space/*',
      'https://backend2.cat21.space/*',
      'https://mempool.space/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
    ]);
  });

  it('MEMPOOL_BASE_URL is joined only with a test-network path, so no request or link reaches mempool on mainnet', () => {
    // The family guard (scripts/check-mempool-space.sh) reads host names in the
    // text; a URL built from this constant names none, so this check reads the
    // path each live use appends. Upstream lines kept in a HACK comment do not count.
    const files = findFiles(
      [join(REPO_ROOT, 'apps/extension/src'), join(REPO_ROOT, 'packages')],
      SOURCE_EXTS
    ).filter(f => !/\.spec\.tsx?$/u.test(f));
    const offenders: string[] = [];
    for (const file of files) {
      const src = read(file)
        .replace(/^\s*(?:\{\s*)?\/\*[\s\S]*?\*\/(?:\s*\})?/gm, '')
        .replace(/^\s*\/\/.*$/gm, '');
      // Every other mention of the name must be its import or its definition,
      // so a form this check cannot read (`href={MEMPOOL_BASE_URL}`,
      // `MEMPOOL_BASE_URL + '/api'`, `new URL(p, MEMPOOL_BASE_URL)`) fails too.
      const rest = src
        .replace(/^import[^;]*?\bfrom\s+'[^']+';/gmsu, '')
        .replace(/^export const MEMPOOL_BASE_URL = /mu, '')
        .replace(/\$\{MEMPOOL_BASE_URL\}\/(?:testnet4|testnet|signet)\//gu, '');
      for (const m of rest.matchAll(/.{0,30}\bMEMPOOL_BASE_URL\b.{0,30}/gu)) {
        offenders.push(`${relative(REPO_ROOT, file)}: ${m[0].trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the regtest preset of the network form takes the built-in regtest network, not a test network', () => {
    const src = read(
      join(EXTENSION_ROOT, 'src/app/pages/network/components/network-form-fields.tsx')
    ).replace(/^\s*(?:\{\s*)?\/\*[\s\S]*?\*\/(?:\s*\})?/gm, '');
    expect(src).toMatch(
      /case 'regtest':\s*setStacksUrl\([^)]*\);\s*setBitcoinUrl\(\s*defaultNetworksKeyedById\[WalletDefaultNetworkConfigurationIds\.regtest\]\s*\.chain\s*\.bitcoin\s*\.bitcoinUrl\s*\);/u
    );
  });

  it('the e2e fixture fails a test whose run hit the guard, in a page or the service worker', () => {
    const src = code('tests/fixtures/fixtures.ts');
    expect(src).toContain('text.startsWith(serverRefusedLogPrefix)');
    expect(src).toContain('for (const worker of context.serviceWorkers()) {');
    expect(src).toMatch(/worker\.evaluate\([\s\S]*?serverRefusalsKey/);
    expect(src).toContain('if (refusedServers.length > 0) {');
  });
});

describe('an agent request reaches signing only through the popup relay', () => {
  // A native-host message goes to attachNativeHostToPopupRelay, which opens the
  // popup where a person or the agent policy approves it; nothing hands it to
  // the dispatcher directly, and one predicate reads the mutating envelope.
  const background = join(EXTENSION_ROOT, 'src/background');
  function sources() {
    return findFiles([background], ['.ts']).filter(f => !f.endsWith('.spec.ts'));
  }

  it('no background source attaches a native-host port to the dispatcher', () => {
    const hits = sources().filter(f =>
      /\b(attachNativeHostToDispatcher|connectToNativeHost)\b/.test(read(f))
    );
    expect(hits).toEqual([]);
  });

  it('no background source but its own factory imports the dispatcher', () => {
    const hits = sources()
      .filter(f => /from '\.\/(cat21-dispatcher|wire-cat21-dispatcher)'/.test(read(f)))
      .map(f => f.slice(background.length + 1));
    expect(hits).toEqual(['cat21/wire-cat21-dispatcher.ts']);
  });

  it('one predicate reads the mutating NMH envelope, in the popup relay attach', () => {
    const hits = sources()
      .filter(f => /function isNmhMutatingRequest\(/.test(read(f)))
      .map(f => f.slice(background.length + 1));
    expect(hits).toEqual(['cat21/attach-native-host-to-popup-relay.ts']);
  });
});

describe('a page request names its document, or it is dropped', () => {
  // LRPC-16c: the content-script port listener drops a request whose sender
  // has no document, frame or tab before any handler runs (originatingFrameOf).
  it('the background port listener gates on originatingFrameOf', () => {
    const src = read(join(EXTENSION_ROOT, 'src/background/background.ts'));
    expect(src).toMatch(
      /port\.onMessage\.addListener\([\s\S]*?\n {4}if \(!originatingFrameOf\(port\.sender\)\)\n {6}return logger\.error\(/
    );
  });
});

describe('a CAT-21 broadcast goes to the bitcoin API only', () => {
  // The wallet holds no Slipstream token, and a transaction the node refuses
  // as non-standard is answered as not sent; nothing routes a signed
  // transaction to a third-party miner service.
  it('no wallet source uses the SDK broadcast dispatcher or its Slipstream client', () => {
    const roots = [
      join(EXTENSION_ROOT, 'src'),
      join(EXTENSION_ROOT, 'scripts'),
      join(REPO_ROOT, 'packages'),
      join(REPO_ROOT, 'tools/src'),
    ];
    for (const root of roots) expect(statSync(root).isDirectory()).toBe(true);
    const hits = findFiles(roots, ['.ts', '.tsx', '.js'])
      .filter(f => !f.endsWith('architecture.spec.ts'))
      .filter(f =>
        /\b(broadcastCat21|decideBroadcastChannel|submitToSlipstream|forceChannel)\b|slipstream\.mara\.com/.test(
          read(f)
        )
      );
    expect(hits).toEqual([]);
  });
});

describe('CLAUDE.md still pins the rules these specs encode', () => {
  it('lists every HARD RULE referenced by these specs', () => {
    const claude = read(join(REPO_ROOT, 'CLAUDE.md'));
    for (let i = 1; i <= 10; i++) {
      expect(claude).toMatch(new RegExp(`HARD RULE #${i}:`));
    }
  });

  it('records the Cat21 RPC method names verbatim', () => {
    const claude = read(join(REPO_ROOT, 'CLAUDE.md'));
    expect(claude).toMatch(/cat21_mint/);
    expect(claude).toMatch(/cat21_transfer/);
    expect(claude).toMatch(/cat21_create_ask/);
    expect(claude).toMatch(/cat21_accept_bid/);
  });
});

describe('B-31: key access is the one place in the background that reaches the seed', () => {
  const SRC = join(EXTENSION_ROOT, 'src');
  const files = findFiles([SRC], SOURCE_EXTS).filter(f => !/\.spec\.tsx?$/u.test(f));
  function rel(f: string) {
    return relative(SRC, f);
  }
  // The seed decryption, under its own name or an alias.
  const DECRYPTION =
    /import\s*\{[^}]*\bdecryptMnemonic\b[^}]*\}\s*from '(?:@stacks\/encryption|@shared\/crypto\/mnemonic-encryption)'/u;

  it('only these modules import the seed decryption: the popup unlock and session restore, the way to the Secret Key of a window, and key access', () => {
    const importers = files
      .filter(f => DECRYPTION.test(liveCode(read(f))))
      .map(rel)
      .sort();
    expect(importers).toEqual([
      // For the page alone, with the password asked each time.
      'app/features/container/secret-key-of-window.tsx',
      'app/store/session-restore.ts',
      'app/store/software-keys/software-key.actions.ts',
      'background/cat21/key-access.ts',
      'shared/crypto/mnemonic-encryption.ts',
    ]);
  });

  it('no background module but key access loads @stacks/encryption, in any import form', () => {
    const loading = files
      .filter(f => rel(f).startsWith('background/'))
      .filter(f =>
        /(?:from|import\(|require\()\s*['"]@stacks\/encryption['"]/u.test(liveCode(read(f)))
      )
      .map(rel);
    expect(loading).toEqual(['background/cat21/key-access.ts']);
  });

  it('no background module but key access names the session key', () => {
    const naming = files
      .filter(f => rel(f).startsWith('background/'))
      .filter(f => liveCode(read(f)).includes('encryptionKey'))
      .map(rel);
    expect(naming).toEqual(['background/cat21/key-access.ts']);
  });

  it('key access is imported only by the background signer (the read API is its other caller to come)', () => {
    const importers = files
      .filter(f => /['"][^'"]*\/key-access['"]/u.test(liveCode(read(f))))
      .map(rel);
    expect(importers).toEqual(['background/cat21/background-signer.ts']);
  });

  it('only background.ts builds key access (keyAccessOn), and only the signer opens the keys', () => {
    const building = files
      .filter(f => rel(f) !== 'background/cat21/background-signer.ts')
      .filter(f => /\bkeyAccessOn\(/u.test(liveCode(read(f))))
      .map(rel);
    expect(building).toEqual(['background/background.ts']);
    const opening = files
      .filter(
        f =>
          rel(f) !== 'background/cat21/background-signer.ts' &&
          rel(f) !== 'background/cat21/key-access.ts'
      )
      .filter(f =>
        /\.(withAccountKeys|readAccountPublic|signOrdinalsMessage)\(/u.test(liveCode(read(f)))
      )
      .map(rel);
    expect(opening).toEqual([]);
  });

  it('the background signer hands key access only an explicit list of inputs, never all', () => {
    const signer = liveCode(read(join(SRC, 'background/cat21/background-signer.ts')));
    expect(signer).toMatch(/keys\.signInputs\(psbt, p\.indexes\)/u);
    const keyAccess = liveCode(read(join(SRC, 'background/cat21/key-access.ts')));
    expect(keyAccess).toMatch(
      /signInputs\(psbt: Uint8Array, inputIndexes: number\[\]\): btc\.Transaction;/u
    );
  });

  it('chrome.storage.session keeps its default access level (trusted contexts): nothing calls setAccessLevel', () => {
    const calling = files.filter(f => liveCode(read(f)).includes('setAccessLevel')).map(rel);
    expect(calling).toEqual([]);
  });
});

describe('the coins of this wallet’s transactions have one keeper, the service worker', () => {
  const SRC = join(EXTENSION_ROOT, 'src');
  const code = findFiles([SRC], SOURCE_EXTS)
    .filter(f => !/\.spec\.tsx?$/u.test(f))
    .map(f => ({ file: relative(SRC, f), text: liveCode(read(f)) }));

  it('createSpentCoins is called once, at the top level of the background, so every check and note shares one queue', () => {
    const calls = code
      .filter(({ file }) => file !== 'background/cat21/spent-coins.ts')
      .flatMap(({ file, text }) => text.split('\n').map(line => ({ file, line })))
      .filter(({ line }) => /\bcreateSpentCoins\(/u.test(line));
    expect(calls).toEqual([
      { file: 'background/background.ts', line: 'const spentCoins = createSpentCoins({' },
    ]);
  });

  it('what it sent is kept beside them, in one queue with the notes, and goes with its wallet', () => {
    const main = code.find(({ file }) => file === 'background/background.ts')?.text ?? '';
    expect(main).toMatch(
      /const sentTransactions = createSentTransactions\(\{\s*area: chrome\.storage\.session,\s*inTurn: sessionRecordsInTurn,\s*readWalletId: storedWalletId,/u
    );
    for (const entry of ['cat21:sent-transactions', 'cat21:own-sends', 'cat21:send-again']) {
      expect(goesWithWallet.isOfSession(entry)).toBe(true);
    }
    expect(goesWithWallet.isOfSession('cat21:spent-coins')).toBe(false);
    expect(main).toContain('sent: sentTransactions,');
    const naming = code.filter(({ text }) => text.includes('cat21:sent-transactions'));
    expect(naming.map(({ file }) => file)).toEqual(['shared/storage/sent-transactions-key.ts']);
  });

  it('every use of chrome.storage.session is known, so each of its notes was held against the privacy policy', () => {
    const uses = code
      .map(({ file, text }) => ({
        file,
        count: Array.from(text.matchAll(/\bstorage\s*(?:\??\.\s*session\b|\[['"]session)/gu))
          .length,
      }))
      .filter(({ count }) => count > 0)
      .sort((a, b) => (a.file < b.file ? -1 : 1));
    expect(
      uses.map(({ file, count }) => [file, count]),
      'chrome.storage.session is used in a new place. If something new is stored there, check that PRIVACY-POLICY.md ("What stays on your computer") is still true with it, name it in session-notes.spec.ts, then count the place here.'
    ).toEqual([
      ['app/debug.ts', 1],
      ['app/features/popup-send-form-restoration/use-restore-form-state.ts', 3],
      ['app/features/popup-send-form-restoration/use-update-persisted-send-form-values.ts', 5],
      ['app/pages/cat21-confirm/use-cat21-request-from-url.ts', 3],
      ['app/store/session-restore.ts', 2],
      ['app/store/unlock-id.ts', 1],
      ['background/background.ts', 7],
      ['background/messaging/answer-closed-request.ts', 1],
      ['background/messaging/internal-methods/message-handler.ts', 1],
      ['background/messaging/undelivered-answers.ts', 5],
      ['shared/messaging/answer-on-window-close.ts', 9],
      ['shared/storage/goes-with-wallet.ts', 1],
      ['shared/storage/wallet-of-window.ts', 5],
    ]);
  });

  it('only that module names their storage entry', () => {
    const naming = code.filter(({ text }) => text.includes('cat21:spent-coins'));
    expect(naming.map(({ file }) => file)).toEqual(['background/cat21/spent-coins.ts']);
  });

  it('the sends of this wallet stand in one list, kept in the queue of the notes', () => {
    function naming(key: RegExp) {
      return code
        .filter(({ text }) => key.test(text))
        .map(({ file }) => file)
        .sort();
    }
    expect(naming(/cat21:own-sends/u)).toEqual(['shared/storage/own-sends-keys.ts']);
    // The hook of Home only listens for a change of it.
    expect(naming(/\bOWN_SENDS_KEY\b/u)).toEqual([
      'app/query/bitcoin/transaction/use-own-sends.ts',
      'background/cat21/own-sends.ts',
      'shared/storage/goes-with-wallet.ts',
      'shared/storage/own-sends-keys.ts',
    ]);
    // The signed transaction: one module writes and reads it; it goes with the unlock and
    // with the wallet.
    expect(naming(/cat21:send-again/u)).toEqual(['shared/storage/own-sends-keys.ts']);
    expect(naming(/\bSEND_AGAIN_KEY\b/u)).toEqual([
      'app/store/session-restore.ts',
      'background/cat21/own-sends.ts',
      'shared/storage/goes-with-wallet.ts',
      'shared/storage/own-sends-keys.ts',
    ]);
    expect(naming(/\bcreateOwnSends\(\{/u)).toEqual(['background/background.ts']);
    const main = code.find(({ file }) => file === 'background/background.ts')?.text ?? '';
    for (const keeper of ['ownSends = createOwnSends', 'spentCoins = createSpentCoins']) {
      const deps = main.split(`const ${keeper}({`)[1]?.split('\n});')[0];
      expect(deps).toContain('inTurn: sessionRecordsInTurn,');
    }
  });

  /**
   * What a function waits for after the call named `from` (from its start without one)
   * up to the call named `to`, in the order of the source.
   */
  function waitsBetween(text: string, from: string | null, to: string): string[] {
    const source = ts.createSourceFile(
      'a.tsx',
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX
    );
    const waits: { at: number; name: string }[] = [];
    let start = -1;
    let end = -1;
    function calleeOf(node: ts.Expression) {
      return ts.isCallExpression(node) ? node.expression.getText(source) : node.getText(source);
    }
    function visit(node: ts.Node) {
      if (ts.isAwaitExpression(node)) waits.push({ at: node.pos, name: calleeOf(node.expression) });
      if (ts.isCallExpression(node)) {
        const name = calleeOf(node);
        if (/\.then$/u.test(name)) waits.push({ at: node.pos, name });
        if (name === from && start === -1) start = node.end;
        else if (name === to && end === -1 && (from === null || start !== -1)) end = node.pos;
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (end === -1 || (from !== null && start === -1)) throw new Error(`no ${from} before ${to}`);
    if (from === null) {
      let scope: ts.Node = source;
      let inner: ts.Node | undefined = source;
      while (inner) {
        if (ts.isFunctionLike(inner)) scope = inner;
        inner = ts.forEachChild(inner, node =>
          node.pos <= end && node.end > end ? node : undefined
        );
      }
      start = scope.pos;
    }
    return waits.filter(({ at }) => at >= start && at < end).map(({ name }) => name);
  }

  it('no window waits for a server between a signature and the message that sends', () => {
    // Every wait here is for the person, for this wallet's own service worker, or the sending itself.
    const between: Record<string, [from: string | null, to: string, waits: string[]][]> = {
      'app/features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts': [
        ['signTransaction', 'broadcastTx', ['broadcastTx']],
      ],
      'app/pages/rpc-send-transfer/use-rpc-send-transfer-actions.tsx': [
        ['signTransaction', 'broadcastTx', ['approved.signedNotSent', 'broadcastTx']],
      ],
      'app/pages/rpc-sign-psbt/use-rpc-sign-psbt.tsx': [
        [
          'signDescriptorPsbt',
          'broadcastSignedPsbtTx',
          [
            'noteTransaction',
            'assertSignedForOwnWallet',
            'approved.signedNotSent',
            'broadcastSignedPsbtTx',
          ],
        ],
        // The notes and the answer are for a site that gets the transaction, and end there.
        [
          'signPsbt',
          'broadcastSignedPsbtTx',
          [
            'noteTransaction',
            'assertSignedForOwnWallet',
            'approved.succeed',
            'approved.signedNotSent',
            'broadcastSignedPsbtTx',
          ],
        ],
        [null, 'broadcastTx', ['broadcastTx']],
      ],
      'app/pages/send/send-crypto-asset-form/form/btc/btc-send-form-confirmation.tsx': [
        [null, 'broadcastTx', ['broadcastTx']],
      ],
      'app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction.ts': [
        [
          null,
          'sendTransaction',
          ['checkIfInputsIncludeTaproot', 'onBeforeSending', 'sendTransaction'],
        ],
      ],
    };
    // The cat actions sign and send in Cat21RpcService; its spec holds the same rule.
    const windows = code.filter(
      ({ file, text }) =>
        file.startsWith('app/') &&
        /\buse(?:BitcoinBroadcastTransaction|BroadcastWithoutCoinRead|SendTransaction)\(\);/u.test(
          text
        )
    );
    expect(windows.map(({ file }) => file).sort()).toEqual(
      [...Object.keys(between), 'app/pages/cat21-confirm/use-cat21-rpc-deps.ts'].sort()
    );
    for (const { file, text } of windows) {
      for (const [from, to, waits] of between[file] ?? []) {
        expect({ file, from, waits: waitsBetween(text, from, to) }).toEqual({ file, from, waits });
      }
    }
    // The check of the taproot coins reads the coins the window has and asks the person.
    const taproot =
      code.find(({ file }) => file.endsWith('/use-check-taproot-utxos.ts'))?.text ?? '';
    expect(taproot.match(/\bawait\b[^;]*?\(/gu)).toEqual([
      'await TaprootUtxoWarningDialog.call(',
      'await TaprootUtxoWarningDialog.call(',
    ]);
    expect(taproot).not.toMatch(/\bfetch\w*\(|\brefetch\w*\(|\.then\(/u);
  });

  it('only "Increase fee" sends a transaction in place of another', () => {
    const named = code
      .filter(({ file }) => !file.startsWith('background/'))
      .filter(({ text }) => /\breplacedTxid: (?!string|null\b)/u.test(text));
    expect(named.map(({ file }) => file)).toEqual([
      'app/features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts',
    ]);
  });

  it('the worker sends in one function, which notes the coins first', () => {
    const background = code.filter(({ file }) => file.startsWith('background/'));
    function filesWith(pattern: RegExp) {
      return background.filter(({ text }) => pattern.test(text)).map(({ file }) => file);
    }
    // The only POST of a transaction, and the only module that is handed it.
    expect(filesWith(/\/tx`|\bbroadcastTransaction\b|\bbroadcastViaBitcoinApi\(/u)).toEqual([
      'background/cat21/post-transaction.ts',
    ]);
    expect(filesWith(/\bpostTransaction\b/u)).toEqual([
      'background/background.ts',
      'background/cat21/post-transaction.ts',
    ]);
    const main = background.find(({ file }) => file === 'background/background.ts')?.text ?? '';
    expect(main.match(/\bpostTransaction\b/gu)).toHaveLength(2);
    expect(main.match(/\bcreateSendTransaction\(/gu)).toHaveLength(1);
    expect(main).toMatch(
      /const sendDeps = \{\s*coins: spentCoins,[\s\S]{0,400}?assertOrderInUse\(/u
    );
    expect(main).toMatch(
      /const sendTransaction = createSendTransaction\(\{\s*\.\.\.sendDeps,\s*ownSends,\s*post: postTransaction,\s*keepSent: \(attempt, rawTx\) => sentTransactions\.keep\(attempt, rawTx\),\s*\}\);/u
    );
    expect(main).toContain('const noteTransaction = createNoteTransaction(sendDeps);');
  });

  it('only what a site gets may share a coin with a transaction not known to be out', () => {
    const src = join(EXTENSION_ROOT, 'src');
    const naming = findFiles([src], SOURCE_EXTS)
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      .flatMap(file =>
        Array.from(liveCode(read(file)).matchAll(/\bmayShareUnclear: (true|false)\b/gu), found => [
          relative(src, file),
          found[1],
        ])
      );
    expect(naming.sort()).toEqual([
      ['app/pages/cat21-confirm/use-cat21-rpc-deps.ts', 'false'],
      ['app/pages/rpc-sign-psbt/use-rpc-sign-psbt.tsx', 'true'],
      ['app/pages/rpc-sign-psbt/use-rpc-sign-psbt.tsx', 'true'],
      ['background/cat21/background-agent-call.ts', 'false'],
    ]);
  });
});

describe('B-31: the spend ledger has one writer, the service worker', () => {
  const SRC = join(EXTENSION_ROOT, 'src');
  const files = findFiles([SRC], SOURCE_EXTS).filter(f => !/\.spec\.tsx?$/u.test(f));
  function rel(f: string) {
    return relative(SRC, f);
  }

  it('no content-script or inpage module names the ledger or its key', () => {
    const contentScriptFiles = files.filter(
      f => rel(f).startsWith('content-scripts/') || rel(f).startsWith('inpage/')
    );
    const naming = contentScriptFiles
      .filter(f => /cat21:spend-ledger|spend-ledger/u.test(liveCode(read(f))))
      .map(rel);
    expect(contentScriptFiles.length).toBeGreaterThan(0);
    expect(naming).toEqual([]);
  });

  it('no popup module imports the ledger: the popup books through the service worker', () => {
    const importing = files
      .filter(f => rel(f).startsWith('app/'))
      .filter(f => /['"][^'"]*\/spend-ledger['"]/u.test(liveCode(read(f))))
      .map(rel);
    expect(importing).toEqual([]);
  });

  it('createSpendLedger is called at most once, at the top level of a background module, so all bookings share one queue', () => {
    const calls = files
      .filter(f => rel(f) !== 'background/cat21/spend-ledger.ts')
      .flatMap(f =>
        liveCode(read(f))
          .split('\n')
          .filter(line => /\bcreateSpendLedger\(/u.test(line))
          .map(line => ({ file: rel(f), line }))
      );
    expect(calls.length).toBeLessThanOrEqual(1);
    for (const call of calls) {
      expect(call.file.startsWith('background/')).toBe(true);
      expect(call.line).toMatch(/^(export )?const \w+ = createSpendLedger\(/u);
    }
  });

  it('only the background signer books into the ledger', () => {
    const booking = files
      .filter(f => rel(f) !== 'background/cat21/spend-ledger.ts')
      .filter(f => /\.(bookIfAllowed|book)\(/u.test(liveCode(read(f))))
      .map(rel);
    expect(booking).toEqual(['background/cat21/background-signer.ts']);
  });

  it('the popup books only through the service worker, which answers only its own extension pages', () => {
    const hook = liveCode(read(join(SRC, 'app/pages/cat21-confirm/use-cat21-rpc-deps.ts')));
    expect(hook).toMatch(/kind: 'book-manual'/u);
    // Every signature in the hook follows a booking, and the booking throws on
    // any refusal (bookOrRefuse, cat21-spend-messages.spec.ts).
    const signatures = hook.match(/(?<!use)signBitcoinTx\(/gu) ?? [];
    const bookings = hook.match(/await bookBeforeSigning\(psbt, inputIndexes\);/gu) ?? [];
    expect(signatures.length).toBeGreaterThan(0);
    expect(bookings.length).toBe(signatures.length);
    expect(hook).toMatch(
      /async function bookBeforeSigning\([^)]*\) \{\s*await assertSigningOwnWallet\(signedFor\);\s*await agentPolicy\.assertStillAllowed\(\);\s*await requestGateRef\.current\.assertOpen\(\);\s*await bookOrRefuse\(/u
    );
    // Each popup signer compares the transaction with what the window shows and
    // books it, before anything is signed.
    for (const signer of ['signWithConfirmation', 'signSilently', 'signBidInputs']) {
      expect(hook).toMatch(
        new RegExp(
          `${signer}: async \\([^)]*\\) => \\{\\s*assertAsShown\\(psbt\\);\\s*await bookBeforeSigning\\(psbt, inputIndexes\\);`,
          'u'
        )
      );
    }
    const background = liveCode(read(join(SRC, 'background/background.ts')));
    expect(background).toMatch(
      /port\.name !== CAT21_SPEND_PORT[\s\S]{0,120}answerCat21SpendPort\(port, \{\s*isOwnPage: s => isOwnExtensionPageSender\(/u
    );
    // Over their own port: a broadcast runtime message is answered by every
    // open extension page too, and their empty answer can win.
    expect(hook).not.toMatch(/chrome\.runtime\.sendMessage/u);
    const answer = liveCode(read(join(SRC, 'background/cat21/manual-spend-booking.ts')));
    expect(answer).toMatch(
      /if \(!wires\.isOwnPage\(sender\)\) return refused\('sender-refused'\);/u
    );
    expect(answer).toMatch(/answerCat21SpendRequest\(message, port\.sender, wires\)/u);
  });

  it('only the service worker listens on the spend port; the session tracker skips it', () => {
    const listening = files
      .filter(f => /port\.name !== CAT21_SPEND_PORT\)/u.test(liveCode(read(f))))
      .map(rel);
    expect(listening).toEqual(['background/background.ts']);
    const naming = files
      .filter(f => /\bCAT21_SPEND_PORT\b/u.test(liveCode(read(f))))
      .map(rel)
      .sort();
    expect(naming).toEqual([
      'background/background.ts',
      'shared/analytics/session-duration-tracking.ts',
      'shared/cat21-spend-messages.ts',
    ]);
    const tracker = liveCode(read(join(SRC, 'shared/analytics/session-duration-tracking.ts')));
    expect(tracker).toMatch(/if \(port\.name === CAT21_SPEND_PORT/u);
  });

  it('only the service worker listens on the port for sending; the session tracker skips it', () => {
    const naming = files
      .filter(f => /\bSEND_PORT\b/u.test(liveCode(read(f))))
      .map(rel)
      .sort();
    expect(naming).toEqual([
      'background/background.ts',
      'shared/analytics/session-duration-tracking.ts',
      'shared/cat21/send-messages.ts',
    ]);
    const background = liveCode(read(join(SRC, 'background/background.ts')));
    expect(background).toMatch(
      /port\.name !== SEND_PORT[\s\S]{0,120}answerSendPort\(port, \{\s*isOwnPage: s => isOwnExtensionPageSender\(/u
    );
    const tracker = liveCode(read(join(SRC, 'shared/analytics/session-duration-tracking.ts')));
    expect(tracker).toMatch(/port\.name === CAT21_SPEND_PORT \|\| port\.name === SEND_PORT/u);
  });

  /** The ways a module can send a bitcoin transaction by itself. */
  const OWN_WAYS_TO_SEND = {
    // Any mention, so also one taken by destructuring or through another variable.
    client: /\bbroadcastTransaction\b/u,
    post: /\bpostTransaction\b/u,
    // The module of the request, however it is named and imported.
    module: /['"`][^'"`\n]*\bpost-transaction(?:\.[jt]sx?)?['"`]/u,
    url: /\/tx['"`]/u,
    // `fetch` takes the method in any case.
    request: /\bmethod['"]?\s*[:=]\s*['"`]POST['"`]|\.post\s*(?:<[^>]*>)?\(/iu,
    sdk: /\b(?:broadcast(?:CommitAndReveal|Signed|SignedPsbt)|(?:inscribe\w*|mergeParentSig)AndBroadcast)\b/u,
    port: /['"`]cat21-send['"`]/u,
  };
  type OwnWay = keyof typeof OWN_WAYS_TO_SEND;

  function ownWaysOf(text: string): string[] {
    return Object.entries(OWN_WAYS_TO_SEND)
      .filter(([, pattern]) => pattern.test(text))
      .map(([way]) => way);
  }

  it.each<[string, string, OwnWay[]]>([
    [
      'the method taken from the client',
      'const { broadcastTransaction } = useBitcoinClient().transactionsApi;',
      ['client'],
    ],
    [
      'the client in another variable',
      'const api = client.transactionsApi; await api.broadcastTransaction(tx);',
      ['client'],
    ],
    [
      'a request of its own',
      "await fetch(`${bitcoinUrl}/tx`, { method: 'POST', body: tx });",
      ['url', 'request'],
    ],
    [
      'the request of the service worker',
      "import { postTransaction } from '@background/cat21/post-transaction';",
      ['post', 'module'],
    ],
    [
      'that request by another name',
      "import * as wire from '@background/cat21/post-transaction';",
      ['module'],
    ],
    [
      'that request imported while it runs',
      "const wire = await import('../../background/cat21/post-transaction.ts');",
      ['module'],
    ],
    ['that request handed on', "export * from './post-transaction';", ['module']],
    [
      'a method in small letters',
      "await fetch(target, { method: 'post', body: tx });",
      ['request'],
    ],
    ['a method set later', "init.method = 'Post';", ['request']],
    [
      'a function of the SDK',
      "import { broadcastSignedPsbt as pass } from 'ordpool-sdk/core';",
      ['sdk'],
    ],
    ['the port by its name', "chrome.runtime.connect({ name: 'cat21-send' });", ['port']],
  ])('knows a module that sends by itself: %s', (_label, text, ways) => {
    expect(ownWaysOf(text)).toEqual(ways);
  });

  it('knows every function of the SDK that broadcasts', () => {
    const dist = join(EXTENSION_ROOT, 'node_modules/ordpool-sdk/dist');
    const declared = findFiles([dist], ['.d.ts']).flatMap(file =>
      [...read(file).matchAll(/^export declare (?:function|const) (\w*[bB]roadcast\w*)/gmu)].map(
        ([, name]) => name
      )
    );
    // The first gets its request handed in, and one module names it (below). The other reads an answer.
    expect(declared.filter(name => !OWN_WAYS_TO_SEND.sdk.test(name)).sort()).toEqual([
      'broadcastVia',
      'txidFromBroadcastResponse',
    ]);
    expect(declared).toContain('broadcastSignedPsbt');
  });

  it('no module but the one of the service worker can send a bitcoin transaction', () => {
    const found = files
      .map(f => ({ file: rel(f), ways: ownWaysOf(liveCode(read(f))) }))
      .filter(({ ways }) => ways.length > 0)
      .sort((a, b) => a.file.localeCompare(b.file));
    expect(found).toEqual([
      { file: 'app/common/cat21-orderbook/cat21-orderbook-client.ts', ways: ['request'] },
      // The Stacks method of the same name (@stacks/transactions), here and below.
      { file: 'app/common/hooks/use-submit-stx-transaction.ts', ways: ['client'] },
      {
        file: 'app/features/stacks-transaction-request/hooks/use-legacy-stacks-broadcast-transaction.tsx',
        ways: ['client'],
      },
      { file: 'background/background.ts', ways: ['post', 'module'] },
      { file: 'background/cat21/post-transaction.ts', ways: ['post', 'url', 'request'] },
      { file: 'shared/cat21/send-messages.ts', ways: ['port'] },
    ]);
    // A Stacks transaction goes out through that package, not through the bitcoin client.
    const stacks = found.filter(({ ways }) => ways.includes('client'));
    for (const { file } of stacks) {
      const text = read(join(SRC, file));
      expect({ file, isStacks: /@stacks\/transactions/u.test(text) }).toEqual({
        file,
        isStacks: true,
      });
      expect(text).not.toMatch(/\btransactionsApi\b/u);
    }
  });

  it('a window sends a bitcoin transaction only through the service worker', () => {
    const windows = files.map(f => ({ file: rel(f), text: liveCode(read(f)) }));
    function filesWith(pattern: RegExp) {
      return windows
        .filter(({ text }) => pattern.test(text))
        .map(({ file }) => file)
        .sort();
    }
    expect(filesWith(/\btransactionsApi\s*\.\s*broadcastTransaction\b/u)).toEqual([]);
    expect(filesWith(/\bbroadcastVia\b/u)).toEqual(['background/cat21/send-transaction.ts']);
    expect(filesWith(/\bsendOverPort\b/u)).toEqual([
      'app/query/bitcoin/transaction/use-send-transaction.ts',
      'shared/cat21/send-messages.ts',
    ]);
    expect(filesWith(/\buseSendTransaction\(/u)).toEqual([
      'app/pages/cat21-confirm/use-cat21-rpc-deps.ts',
      'app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction.ts',
      'app/query/bitcoin/transaction/use-send-transaction.ts',
    ]);
  });

  it('a window notes each transaction it sends, before it leaves', () => {
    const file = 'app/query/bitcoin/transaction/use-send-transaction.ts';
    const text = liveCode(read(join(EXTENSION_ROOT, 'src', file)));
    expect(text).toMatch(/sendNoted\(order, \(\) =>\s*sendOverPort\(/u);
    expect(text.match(/\bsendOverPort\(/gu)).toHaveLength(1);
  });

  it('who asked for a manual spend is read from the kept request, in the service worker', () => {
    const background = liveCode(read(join(SRC, 'background/background.ts')));
    expect(background).toMatch(
      /transportOf: async requestId =>\s*\(await fetchCat21Request\(chrome\.storage\.session, requestId\)\)\?\.transport \?\? null,/u
    );
    const messages = liveCode(read(join(SRC, 'shared/cat21-spend-messages.ts')));
    expect(messages).not.toMatch(/transport|agent/iu);
  });

  it('outside the ledger, only sign-out names its key, and it never writes it', () => {
    const naming = files
      .filter(f => !rel(f).startsWith('background/cat21/spend-ledger'))
      .filter(f => /\bSPEND_LEDGER_(?:DAMAGED_)?KEY\b|cat21:spend-ledger/u.test(liveCode(read(f))))
      .map(rel)
      .filter(f => f !== 'shared/storage/spend-ledger-key.ts');
    expect(naming).toEqual(['shared/storage/goes-with-wallet.ts']);
  });
});

describe('a refused form submit leaves the cat21 form usable', () => {
  // Formik keeps isSubmitting true after a synchronous onSubmit; a refusal
  // that does not reset it leaves the submit button disabled for good.
  it.each([
    'src/app/pages/cat21-mint/cat21-mint-page.tsx',
    'src/app/pages/cat21-transfer/cat21-transfer-page.tsx',
    'src/app/pages/cat21-create-ask/cat21-create-ask-page.tsx',
    'src/app/pages/cat21-agent-policy-wizard/cat21-agent-policy-wizard.tsx',
    'src/app/pages/cat21-buy/cat21-buy-page.tsx',
  ])('%s resets isSubmitting before it returns on a refusal', file => {
    const src = read(join(EXTENSION_ROOT, file));
    expect(src).toMatch(
      /setGlobalError\('Please fix the highlighted fields\.'\);[\s\S]{0,160}setSubmitting\(false\);\s*return;/
    );
  });

  it.each([
    ['src/app/pages/cat21-mint/cat21-mint-page.tsx', '!validation\\.ok'],
    ['src/app/pages/cat21-transfer/cat21-transfer-page.tsx', '!validation\\.ok'],
    // The sell form also refuses another payout address (`payoutError`).
    [
      'src/app/pages/cat21-create-ask/cat21-create-ask-page.tsx',
      '\\(fieldErrors \\|\\| payoutError\\)',
    ],
    ['src/app/pages/cat21-agent-policy-wizard/cat21-agent-policy-wizard.tsx', '!validation\\.ok'],
    ['src/app/pages/cat21-buy/cat21-buy-page.tsx', '!validation\\.ok'],
  ])('%s shows the general note only while its submit would refuse', (file, condition) => {
    const src = read(join(EXTENSION_ROOT, file));
    expect(src).toMatch(new RegExp(`\\{globalError && ${condition} \\?\\s*\\(?\\s*<ErrorLabel>`));
    expect(src).not.toMatch(/\{globalError \? <ErrorLabel>/);
  });
});

/**
 * An amount in sats is read in one place, `src/app/common/sat-amount-input.ts`:
 * whole digits with spaces, everything else refused with one sentence. It needs
 * the text as typed, so a sats field is a text field: `type="number"` lets the
 * browser and Formik change the text before a form sees it.
 */
describe('cat forms: every number field is read by its one reader', () => {
  // The readers themselves: a cat number is checked for digits first, a fee rate has a floor.
  const READERS = [
    'src/app/pages/cat21-shared/cat-number-field.ts',
    'src/app/pages/cat21-shared/fee-rate-field.ts',
  ];
  const NUMBER_READ =
    /\b(?:Number|BigInt|BigNumber|parseInt|parseFloat)\s*\(|\bNumber\.parse|\.valueAsNumber\b/u;
  const pages = join(EXTENSION_ROOT, 'src/app/pages');
  const formDirs = readdirSync(pages).filter(
    dir => dir.startsWith('cat21-') && dir !== 'cat21-confirm'
  );
  const files = findFiles(
    formDirs.map(dir => join(pages, dir)),
    ['.ts', '.tsx']
  ).filter(file => !/\.spec\.tsx?$/u.test(file));
  /** Each form field's own source, from `<Cat21FormField` to its end. */
  const fields = files.flatMap(file =>
    Array.from(read(file).matchAll(/<Cat21FormField\b[\s\S]*?\n\s*\/>/gu), m => ({
      file,
      src: m[0],
    }))
  );
  function isSatsField(src: string) {
    return /label="[^"]*\(sat[,)]/u.test(src);
  }

  it('no cat form turns text into a number itself', () => {
    const own = files
      .map(file => relative(EXTENSION_ROOT, file))
      .filter(file => !READERS.includes(file));
    expect(own.length).toBeGreaterThan(10);
    expect(own.filter(file => NUMBER_READ.test(read(join(EXTENSION_ROOT, file))))).toEqual([]);
  });

  it('a sats field is a text field, and only a fee rate is a number field', () => {
    const sats = fields.filter(({ src }) => isSatsField(src));
    expect(sats.map(({ src }) => /name="(\w+)"/u.exec(src)?.[1]).sort()).toEqual([
      'bidSats',
      'dailyCapSats',
      'floorPriceSatsPerCat',
      'maxSpendPerActionSats',
      'priceSats',
      'tipValueSats',
    ]);
    const numberFields = fields.filter(({ src }) => /type="number"/u.test(src));
    expect(numberFields.length).toBeGreaterThan(0);
    expect(numberFields.filter(({ src }) => !/label="[^"]*\(sat\/vB\)"/u.test(src))).toEqual([]);
  });

  it('every helper of a sats field reads it with parseSatAmountInput', () => {
    for (const helper of [
      'cat21-mint/cat21-mint-form.helper.ts',
      'cat21-create-ask/cat21-create-ask-form.helper.ts',
      'cat21-buy/cat21-buy-form.helper.ts',
      'cat21-agent-policy-wizard/cat21-agent-policy-wizard.helper.ts',
    ]) {
      expect(read(join(pages, helper)), helper).toMatch(/= parseSatAmountInput\(/u);
    }
  });
});

/**
 * A cat is not an inscription: its id is its mint txid (`CatId`). cat21-ord
 * keys a cat `<txid>i0`, and the extension converts between the two in one
 * module only, `src/shared/cat21/cat21-ord-cats.ts`. Every other module asks
 * cat21-ord for cats through it, so no cat id is ever formed, stripped or
 * shown as cat21-ord's key elsewhere.
 */
describe('cat ids: one conversion point to cat21-ord’s keys', () => {
  const BOUNDARY = 'src/shared/cat21/cat21-ord-cats.ts';
  // The read-only probe wires pass the client's reads through their request
  // gate unchanged (`args.cat21OrdClient.fetchCat21(...call)`); the cats
  // themselves are read through the boundary.
  const GATE_WRAPPER = 'src/background/cat21/make-read-only-probe-wires.ts';
  const sources = findFiles([join(EXTENSION_ROOT, 'src')], ['.ts', '.tsx']).filter(
    file => !/\.spec\.tsx?$/.test(file) && !file.includes('__architecture__')
  );
  function rel(file: string) {
    return relative(EXTENSION_ROOT, file);
  }

  it('the cat21-ord cat reads are called only in the boundary (and passed through by the gate wrapper)', () => {
    const offenders = sources
      .filter(file => ![BOUNDARY, GATE_WRAPPER].includes(rel(file)))
      .filter(file => /\.(fetchCat21|fetchAddressCat21s|fetchOutput)\(/.test(read(file)))
      .map(rel);
    expect(offenders).toEqual([]);
    expect(read(join(EXTENSION_ROOT, GATE_WRAPPER))).toMatch(/fetchCatById|fetchCatIdsAtAddress/);
  });

  it('only the boundary converts with the SDK’s key helpers', () => {
    const offenders = sources
      .filter(file => rel(file) !== BOUNDARY)
      .filter(file => /\b(cat21OrdKeyOfCat|catIdOfCat21OrdKey)\b/.test(read(file)))
      .map(rel);
    expect(offenders).toEqual([]);
    expect(read(join(EXTENSION_ROOT, BOUNDARY))).toMatch(/cat21OrdKeyOfCat\(catId\)/);
  });

  it('no other module spells cat21-ord’s key: no `}i0`, no stripping of an `i<n>` suffix from a cat id', () => {
    // The one strip outside is `txidOfInscriptionId`, for a real ord
    // inscription's link (`kind === 'inscription'`), never for a cat.
    const INSCRIPTION_LINK = 'src/app/features/cat21-confirmation/cat21-funding-notice.model.ts';
    const offenders = sources
      .filter(file => ![BOUNDARY, INSCRIPTION_LINK].includes(rel(file)))
      .filter(file => /\}i0\b|['"`]i0['"`]|i\\d\+?\$|\[0-9a-f\]\{64\}i/.test(read(file)))
      .map(rel);
    expect(offenders).toEqual([]);
  });
});

describe('apps/mobile is not released until it meets HARD RULE #2', () => {
  // apps/mobile has none of the extension's coin safety. Known gaps:
  // `send-transfer.tsx:98` (plain send over every coin), `psbt-signer.tsx:141`
  // (signPsbt names nothing), `btc-loader.tsx:62` (coin set with assets),
  // and swap. Until they are closed, no workflow may build or publish it
  // automatically, and no extension build may carry it along.
  const MOBILE_GAPS =
    'apps/mobile lacks the coin safety of HARD RULE #2: send-transfer.tsx:98, ' +
    'psbt-signer.tsx:141, btc-loader.tsx:62, and swap.';
  const WORKFLOWS = join(REPO_ROOT, '.github/workflows');
  const workflowFiles = readdirSync(WORKFLOWS).filter(name => /\.ya?ml$/u.test(name));

  /** A workflow that builds or publishes apps/mobile. */
  function buildsMobile(src: string): boolean {
    return /build:mobile|apps\/mobile|@leather\.io\/mobile|\bexpo\b|\beas (build|submit)|fastlane/u.test(
      src
    );
  }

  /**
   * The steps that build over the whole repository or name mobile: an
   * unfiltered `pnpm build` or `turbo build` run from the repository root (no
   * step `working-directory`, or `pnpm -w`), or any build naming mobile.
   */
  function wholeRepoOrMobileBuilds(src: string): string[] {
    const steps = src.split(/\n(?=\s*- )/u);
    return steps.filter(step => {
      const run = /run:\s*\|?\s*([\s\S]*)/u.exec(step)?.[1] ?? '';
      if (/build:mobile|--filter[= ]["']?[^\s"']*mobile/u.test(run)) return true;
      const inSubdir = /working-directory:\s*(?!\.\/?\s*$)\S/mu.test(step);
      const atRoot = !inSubdir || /pnpm -w\b/u.test(run);
      const unfiltered =
        /\b(pnpm( -w)?( run)? build|turbo( run)? build)\b(?![:\w-])(?![^\n]*--filter)/u.test(run);
      return atRoot && unfiltered;
    });
  }

  it('a workflow that builds or publishes apps/mobile runs only by hand', () => {
    const offenders = workflowFiles
      .map(name => ({ name, src: liveYaml(read(join(WORKFLOWS, name))) }))
      .filter(({ src }) => buildsMobile(src))
      .filter(({ src }) => triggers(src).some(trigger => trigger !== 'workflow_dispatch'))
      .map(({ name }) => name);
    expect(offenders, MOBILE_GAPS).toEqual([]);
  });

  it('no extension build or release workflow builds apps/mobile along', () => {
    const offenders = workflowFiles
      .filter(name => name.startsWith('extension:'))
      .map(name => ({ name, src: liveYaml(read(join(WORKFLOWS, name))) }))
      .filter(({ src }) => wholeRepoOrMobileBuilds(src).length > 0)
      .map(({ name }) => name);
    expect(offenders, MOBILE_GAPS).toEqual([]);
  });

  it('apps/mobile/package.json still says its asset safety is missing', () => {
    const pkg: unknown = JSON.parse(read(join(REPO_ROOT, 'apps/mobile/package.json')));
    const marker =
      typeof pkg === 'object' && pkg !== null && 'cat21AssetSafety' in pkg
        ? pkg.cat21AssetSafety
        : null;
    expect(marker, MOBILE_GAPS).toBe('missing');
  });

  it('the guards catch what they are for', () => {
    expect(triggers('on: workflow_dispatch\n')).toEqual(['workflow_dispatch']);
    expect(triggers('on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n')).toEqual([
      'push',
      'workflow_dispatch',
    ]);
    expect(buildsMobile('      - run: pnpm -w build:mobile\n')).toBe(true);
    expect(
      wholeRepoOrMobileBuilds('    steps:\n      - name: b\n        run: pnpm build\n')
    ).toHaveLength(1);
    expect(
      wholeRepoOrMobileBuilds(
        '    steps:\n      - name: b\n        working-directory: apps/extension\n        run: pnpm build\n'
      )
    ).toHaveLength(0);
    expect(
      wholeRepoOrMobileBuilds(
        '    steps:\n      - run: pnpm turbo build --filter=@leather.io/mobile\n'
      )
    ).toHaveLength(1);
    expect(wholeRepoOrMobileBuilds('    steps:\n      - run: pnpm build:extension\n')).toHaveLength(
      0
    );
    expect(
      wholeRepoOrMobileBuilds(
        '    steps:\n      - run: pnpm turbo build --filter=@leather.io/extension^...\n'
      )
    ).toHaveLength(0);
    expect(liveYaml('  # run: pnpm build\n  run: x')).not.toMatch(/pnpm build/u);
  });
});

describe('audit C1: a web or mobile deploy runs only by hand and carries the telemetry rule', () => {
  // apps/web and apps/mobile still depend on Sentry, Mixpanel and
  // LaunchDarkly; only the extension resolves them to stubs. Each workflow
  // that deploys or publishes one of them starts only by hand and states the
  // rule that such a build ships only with the extension's telemetry state.
  // Whether that state holds is not checked here.
  const WORKFLOWS = join(REPO_ROOT, '.github/workflows');
  /**
   * The web and mobile workflows that deploy or publish: web:deploy (Cloudflare
   * production), web:staging-build (a Cloudflare preview version upload),
   * mobile:deploy-production (App Store and Play Store submit). The others
   * (code checks, lingui, integration tests, security headers) deploy nothing.
   */
  const DEPLOYS = ['mobile:deploy-production.yml', 'web:deploy.yml', 'web:staging-build.yml'];
  const MARKER =
    /^\s*# HACK -- Cat21 \(audit C1\): a web or mobile build ships only once its telemetry is in the extension's state\b/mu;

  /** A workflow that deploys or publishes: a Cloudflare, Pages, Netlify or Vercel deploy, a package publish, a store submit. */
  function deploysOrPublishes(src: string): boolean {
    return /\bwrangler\b|\bfastlane\b|\beas (build|submit|update)\b|\bp?npm( run)?( --filter[= ]\S+)? (deploy|publish)\b|deploy-pages|\bnetlify\b|\bvercel\b/u.test(
      src
    );
  }

  /** A workflow that is about apps/web or apps/mobile: by its name or by what it builds. */
  function namesWebOrMobile(name: string, src: string): boolean {
    return (
      /^(web|mobile):/u.test(name) ||
      /apps\/(web|mobile)\b|@leather\.io\/(web|mobile)\b|build:(web|mobile)\b/u.test(src)
    );
  }

  it('each web or mobile deploy workflow is triggered by workflow_dispatch alone', () => {
    const offenders = DEPLOYS.map(name => ({
      name,
      on: triggers(liveYaml(read(join(WORKFLOWS, name)))),
    })).filter(({ on }) => on.length !== 1 || on[0] !== 'workflow_dispatch');
    expect(offenders).toEqual([]);
  });

  it('each web or mobile deploy workflow carries the extension-telemetry HACK marker', () => {
    const missing = DEPLOYS.filter(name => !MARKER.test(read(join(WORKFLOWS, name))));
    expect(missing).toEqual([]);
  });

  it('the deploy list names every workflow that deploys or publishes apps/web or apps/mobile', () => {
    const found = readdirSync(WORKFLOWS)
      .filter(name => /\.ya?ml$/u.test(name))
      .filter(name => {
        const src = liveYaml(read(join(WORKFLOWS, name)));
        return namesWebOrMobile(name, src) && deploysOrPublishes(src);
      })
      .sort();
    expect(found).toEqual(DEPLOYS);
  });
});

describe('a mint’s own addresses come from the account, never from an intent', () => {
  // The SDK's `ownAddresses` turns every confirmation for what lands there
  // into information. It is the signing account's payment and ordinals
  // addresses, read from the account context the wallet builds, and nothing a
  // request or a person types.
  const SERVICE = 'apps/extension/src/background/cat21/cat21-rpc.service.ts';
  const PREVIEW = 'apps/extension/src/app/pages/cat21-confirm/simulate-funding-preview.ts';
  const OWN = 'apps/extension/src/background/cat21/account-own-addresses.ts';

  it('every ownAddresses the mint passes is accountOwnAddresses of the account context', () => {
    const service = read(join(REPO_ROOT, SERVICE));
    const preview = read(join(REPO_ROOT, PREVIEW));
    expect(service.match(/ownAddresses:[^\n]*/gu)).toEqual([
      'ownAddresses: accountOwnAddresses(accountCtx),',
    ]);
    expect(preview.match(/ownAddresses:[^\n]*/gu)).toEqual([
      'ownAddresses: accountOwnAddresses(ctx),',
    ]);
    // Both contexts are the wallet's: the pipeline's and getAccountContext().
    expect(service).toContain('const { mode, accountCtx } = opened;');
    expect(preview).toContain('const ctx = deps.getAccountContext();');
  });

  it('accountOwnAddresses reads the account’s payment and ordinals addresses, and nothing else', () => {
    const src = read(join(REPO_ROOT, OWN));
    expect(src).toContain("return [account.paymentAddress, account.ordinalsAddress ?? ''].filter(");
    expect(
      src
        .match(/account\.\w+/gu)
        ?.slice()
        .sort()
    ).toEqual(['account.ordinalsAddress', 'account.paymentAddress']);
  });
});

describe('no request reaches Leather’s API: coins and history come address by address from the network’s Esplora', () => {
  // No descriptor, xpub or client id leaves the wallet. It derives its
  // addresses itself and asks the network's own Esplora API one address per
  // request
  // (packages/services/src/infrastructure/api/esplora/); the guard refuses
  // Leather's API hosts, as every server outside the table (src/shared/server-guard.ts).

  it('the manifest host list carries no leather.io host', async () => {
    const { default: generateManifest } = await import('../../scripts/generate-manifest.js');
    expect(
      generateManifest('0.0.0').host_permissions.filter((host: string) =>
        host.includes('leather.io')
      )
    ).toEqual([]);
  });

  it('the guard refuses api.leather.io and its subdomains', () => {
    const asked = ['https://api.leather.io/v1/x', 'https://staging.api.leather.io/v1/x'];
    expect(asked.filter(url => isListedServer(url))).toEqual([]);
  });

  it.each([
    'packages/services/src/utxos/utxos.service.ts',
    'packages/services/src/transactions/bitcoin-transactions.service.ts',
    'packages/services/src/balances/btc-balances.service.ts',
    'packages/services/src/coin-selection/bitcoin-coin-selection.service.ts',
    'packages/services/src/fees/bitcoin-transaction-fees.service.ts',
    'packages/queries/src/fees/bitcoin-fee-rates.query-config.ts',
    'apps/extension/src/background/background.ts',
  ])('%s imports no LeatherApiClient', path => {
    const src = liveCode(read(join(REPO_ROOT, path)));
    expect(src).not.toMatch(/\bLeatherApiClient\b|\bgetLeatherApiClient\b/u);
  });

  it.todo(
    'market-data imports no LeatherApiClient (its STX, SIP-10 and fiat branches go with the Leather-only specs, on the maintainer’s yes)'
  );

  it('market-data has no fiat branch: no USD exchange rate from Leather', () => {
    const marketData = liveCode(
      read(join(REPO_ROOT, 'packages/services/src/market/market-data.service.ts'))
    );
    expect(marketData).not.toContain('fetchUsdExchangeRates');
    expect(marketData).toContain('the wallet quotes in USD');
    const client = liveCode(
      read(
        join(REPO_ROOT, 'packages/services/src/infrastructure/api/leather/leather-api.client.ts')
      )
    );
    expect(client).not.toContain('fiat-rates');
  });

  it('market-history reads no price history from Leather: BTC from ordpool, others none', () => {
    const history = liveCode(
      read(join(REPO_ROOT, 'packages/services/src/market/market-history.service.ts'))
    );
    expect(history).not.toMatch(/\bLeatherApiClient\b|leather-api/u);
    expect(history).toContain('fetchOrdpoolUsdPriceAt');
    const client = liveCode(
      read(
        join(REPO_ROOT, 'packages/services/src/infrastructure/api/leather/leather-api.client.ts')
      )
    );
    expect(client).not.toMatch(/\/history'/u);
  });

  it('no services source keeps the yield providers or the notifications service', () => {
    const services = join(REPO_ROOT, 'packages/services/src');
    const offenders = findFiles([services], SOURCE_EXTS)
      .filter(f => /^(yield|notifications)\//u.test(relative(services, f)))
      .map(f => relative(REPO_ROOT, f));
    expect(offenders).toEqual([]);
    const wiring = ['index.ts', 'inversify.config.ts']
      .map(file => liveCode(read(join(services, file))))
      .join('\n');
    expect(wiring).not.toMatch(/\.\/(yield|notifications)\/|YieldService|NotificationsService/u);
    // The scan reaches the services sources: the address scan is among them.
    expect(findFiles([services], SOURCE_EXTS)).toContain(
      join(services, 'infrastructure/api/esplora/address-scan.ts')
    );
  });

  it('CLAUDE.md names no server of Leather, and its Network surfaces rows are the hosts of the table', () => {
    const claude = read(join(REPO_ROOT, 'CLAUDE.md'));
    expect(claude).not.toContain('api.leather.io');
    const section = claude.slice(claude.indexOf('\n## Network surfaces\n') + 1).split('\n## ')[0];
    const rows = [...section.matchAll(/^\| `([^`]+)`/gmu)].map(row => new URL(row[1]).hostname);
    const listed = walletServers
      .map(server => new URL(server.url).hostname)
      .filter(host => !ownComputerHosts.includes(host));
    expect(rows.toSorted()).toEqual([...new Set(listed)].toSorted());
    expect(section).toContain(
      'Every query goes through one function, which refuses a host, path or network the table does not name.'
    );
    expect(claude).toContain(
      "UTXOs and history: the network's bitcoin API, one derived address per request; no descriptor leaves the wallet"
    );
    // HARD RULE #10 names both SDK pins, which the HARD RULE #10 block above enforces.
    expect(claude).toContain(
      '- SDK is SHA-pinned, with the same full sha, in apps/extension/package.json and packages/services/package.json;'
    );
  });

  it('no source in packages/services/src sends an X-Client-ID', () => {
    const offenders = findFiles([join(REPO_ROOT, 'packages/services/src')], SOURCE_EXTS)
      .filter(f => !/\.spec\.tsx?$/u.test(f))
      .filter(f => /x-client-id/iu.test(read(f)))
      .map(f => relative(REPO_ROOT, f));
    expect(offenders).toEqual([]);
  });

  it('the coin read drops no Leather cache keys, and "Try again" makes the next scan a full one', () => {
    const hooks = read(join(EXTENSION_ROOT, 'src/app/query/bitcoin/utxos/utxos.hooks.ts'));
    expect(liveCode(hooks)).not.toContain('leather-api');
    expect(liveCode(hooks)).toContain('retry: () => retryFailedBtcReads(query),');
    const balance = read(
      join(EXTENSION_ROOT, 'src/app/query/bitcoin/balance/btc-balance.hooks.ts')
    );
    expect(liveCode(balance)).toContain('retry: () => retryFailedBtcReads(query),');
    const retry = read(
      join(EXTENSION_ROOT, 'src/app/query/common/account-balance/retry-failed-btc-reads.ts')
    );
    expect(retry).toMatch(
      /retryFailedBtcReads\(shown: ShownRead\): void \{\s*forgetAddressScanFrontiers\(\);\s*void queryClient\.refetchQueries\(/u
    );
    const keys = read(join(EXTENSION_ROOT, 'src/app/common/hooks/use-key-actions.ts'));
    expect(keys).toMatch(
      /unlockWallet\(password: string\) \{\s*void runAndGoOn\('address scan', forgetAddressScanFrontiers\);/u
    );
    expect(keys).toMatch(
      /switchAccount\(accountId: AccountId\) \{\s*forgetAddressScanFrontiers\(\);/u
    );
  });

  it('only the reads that leave out the coins in use ask for the coins of an account', () => {
    const src = join(EXTENSION_ROOT, 'src');
    const reading = findFiles([src], SOURCE_EXTS)
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      .filter(file => /\bgetUtxosService\b/u.test(liveCode(read(file))))
      .map(file => relative(src, file));
    expect(reading.sort()).toEqual([
      'app/query/bitcoin/utxos/account-coins.ts',
      'background/background.ts',
    ]);
    // The worker's one read, whose users ask for the notes themselves.
    const worker = liveCode(read(join(src, 'background/background.ts')));
    expect(worker.match(/getUtxosService\(\)/gu)).toHaveLength(1);
    expect(worker.match(/availableUtxos: readAvailableUtxos,/gu)).toHaveLength(1);
    expect(worker).toContain(
      'return { choice: catFundingCoins(utxos), outbound: utxos.outbound };'
    );
    // `wallet_status` sorts the coins by the check of the choice.
    expect(worker).toContain('classifyOutpointOn(network, outpoint, signal),');
    expect(worker).toContain('checksSignal: () => agentCheckSignals.forCall(),');
    expect(worker.match(/touchedAmong: outpoints => spentCoins\.touchedAmong\(/gu)).toHaveLength(2);
  });

  it('the worker hears of a change of the wallet and asks the network about a coin', () => {
    const worker = liveCode(read(join(EXTENSION_ROOT, 'src/background/background.ts')));
    expect(worker).toMatch(
      /const walletChangeMark = createWalletChangeMark\(\{\s*onChanged: chrome\.storage\.onChanged,\s*limitsChanges: \(\) => agentLimits\.changeCount\(\),\s*\}\);/u
    );
    expect(worker.match(/\bchangeMark: walletChangeMark,/gu)).toHaveLength(1);
    // Each coin and each payment at the server it was sent to, and at no built-in one instead.
    expect(worker).toContain(
      'const { readSpend, readWhereabouts, readTransaction } = readsWhereItWasSent(readStoredNetwork);'
    );
    expect(worker.match(/\breadSpend\b/gu)).toHaveLength(2);
    expect(worker.match(/\bdefaultNetworksKeyedById\b/gu)).toBeNull();
  });

  it('the agent reads its coins through the 30 s cache that never serves a failed read', () => {
    const src = liveCode(read(join(EXTENSION_ROOT, 'src/background/background.ts')));
    expect(src).toContain('const utxos = await agentUtxoCache.get({ fingerprint, descriptor });');
    expect(src).not.toMatch(
      /readAvailableUtxos[\s\S]{0,200}getUtxosService\(\)\.getDescriptorUtxos\(fingerprint, descriptor\);\s*return/u
    );
  });
});

describe('the recipient list shows what BTC the active account can pay only on the Bitcoin form', () => {
  it('each send form mounts its own list: BTC the Bitcoin one, STX and SIP-10 the Stacks one', () => {
    // The route decides, not the form's symbol: a SIP-10 token names itself.
    const src = liveCode(
      read(
        join(
          EXTENSION_ROOT,
          'src/app/pages/send/send-crypto-asset-form/send-crypto-asset-form.routes.tsx'
        )
      )
    );
    let form = '';
    const mounted: [string, string][] = [];
    for (const [, path, sheet] of src.matchAll(
      /path=\{(RouteUrls\.\w+(?:\.replace\(':symbol', '\w+'\))?)\}|\{(\w*[rR]ecipientAccountsSheetRoute)\}/gu
    )) {
      if (path) form = path;
      if (sheet) mounted.push([form, sheet]);
    }
    expect(mounted).toEqual([
      [
        "RouteUrls.SendCryptoAssetForm.replace(':symbol', 'btc')",
        'bitcoinRecipientAccountsSheetRoute',
      ],
      [
        "RouteUrls.SendCryptoAssetForm.replace(':symbol', 'stx')",
        'stacksRecipientAccountsSheetRoute',
      ],
      ['RouteUrls.SendSip10Form', 'stacksRecipientAccountsSheetRoute'],
    ]);
    expect(src).toMatch(
      /const bitcoinRecipientAccountsSheetRoute = \([\s\S]{0,120}<RecipientAccountsSheet isBitcoinSend \/>/u
    );
    expect(src).toMatch(
      /const stacksRecipientAccountsSheetRoute = \([\s\S]{0,120}<RecipientAccountsSheet isBitcoinSend=\{false\} \/>/u
    );
  });
});

describe('a site request reaches the signer only through the signing gate', () => {
  const APP = join(EXTENSION_ROOT, 'src/app');

  it('each caller of the raw bitcoin signer is known', () => {
    // A new caller states here how it knows which coins it signs.
    const callers = findFiles([APP], ['.ts', '.tsx'])
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      .filter(file => /= useSignBitcoinTx\(\)/u.test(liveCode(read(file))))
      .map(file => relative(APP, file))
      .sort();
    expect(callers).toEqual([
      'common/cat21-orderbook/use-cat21-session-signer.ts',
      'features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts',
      'features/psbt-signer/hooks/use-psbt-signer.tsx',
      'pages/cat21-confirm/use-cat21-rpc-deps.ts',
      'pages/rpc-send-transfer/use-rpc-send-transfer-actions.tsx',
      'pages/rpc-sign-bip322-message/use-sign-bip322-message.ts',
      'pages/send/send-crypto-asset-form/form/btc/use-btc-send-transaction.ts',
    ]);
  });

  it('a plain send is signed for the fee page and the review page only', () => {
    const callers = findFiles([APP], ['.ts', '.tsx'])
      .filter(file => !/\.spec\.tsx?$/u.test(file))
      .filter(file => /import[^;]*\buseBtcSendTransaction\b/u.test(liveCode(read(file))))
      .map(file => relative(APP, file))
      .sort();
    expect(callers).toEqual([
      'pages/send/send-crypto-asset-form/form/btc/use-btc-choose-fee.tsx',
      'pages/send/send-crypto-asset-form/form/btc/use-confirm-reviewed-send.ts',
    ]);
  });

  it('the service worker answers closed requests from its start, before its boot code', () => {
    const src = liveCode(read(join(EXTENSION_ROOT, 'src/background/background.ts')));
    const start = src.search(/^answerClosedRequests\(\);$/mu);
    expect(start).toBeGreaterThan(-1);
    expect(src.indexOf('installCat21NmhAgent(')).toBeGreaterThan(start);
  });

  it('what is stored for a site depends on the lock as key access reads it', () => {
    const src = liveCode(read(join(EXTENSION_ROOT, 'src/background/background.ts')));
    expect(src).toMatch(/^askLockWith\(\(\) => keyAccess\.isUnlocked\(\)\);$/mu);
  });

  it('a page keeps the window of its request before it shows a route', () => {
    const src = liveCode(read(join(APP, 'index.tsx')));
    const kept = src.search(/^keepWindowOfPage\(\);$/mu);
    expect(kept).toBeGreaterThan(-1);
    expect(src.search(/^persistAndRenderApp\(/mu)).toBeGreaterThan(kept);
  });

  it('the window of a request that ends in a signature opens only once the request is kept', () => {
    const handlers = {
      'rpc-methods/sign-psbt.ts': 'RpcSignPsbt',
      'rpc-methods/send-transfer.ts': 'RpcSendTransfer',
    };
    for (const [file, route] of Object.entries(handlers)) {
      const src = liveCode(read(join(EXTENSION_ROOT, 'src/background/messaging', file)));
      expect(src, file).toMatch(
        new RegExp(`await openRequestToApprove\\(\\{\\s*path: RouteUrls\\.${route},`, 'u')
      );
      expect(src, file).not.toContain('triggerRequestPopupWindowOpen');
    }
  });

  it('every site request opens a window of its own', () => {
    const popup = liveCode(read(join(EXTENSION_ROOT, 'src/background/popup.ts')));
    expect(popup).toContain('await chrome.windows.create({');
    const utils = liveCode(
      read(join(EXTENSION_ROOT, 'src/background/messaging/rpc-request-utils.ts'))
    );
    expect(utils).toContain('return popup({ url: `/popup.html#');
    // A site hears it when the browser opens none.
    for (const file of ['get-addresses.ts', 'open.ts', 'sign-message.ts']) {
      const src = liveCode(
        read(join(EXTENSION_ROOT, 'src/background/messaging/rpc-methods', file))
      );
      expect(src, file).toContain('await openRequestWindow({');
      expect(src, file).not.toContain('triggerRequestPopupWindowOpen');
    }
    // No open window is led to another page.
    for (const src of [popup, utils]) expect(src).not.toMatch(/(?:tabs|windows)\.update/u);
  });

  it('a site request is signed and sent only with its approval', () => {
    const approval = 'const approved = await answers.approve();';
    const signatures = {
      'pages/rpc-sign-psbt/use-rpc-sign-psbt.tsx': /await (?:signDescriptorPsbt|signPsbt)\(/gu,
      'pages/rpc-send-transfer/use-rpc-send-transfer-actions.tsx': /await signTransaction\(/gu,
    };
    for (const [file, signature] of Object.entries(signatures)) {
      const src = liveCode(read(join(APP, file)));
      // Each signature has an approval of its own between it and the one before.
      const beforeEach = src.split(signature).slice(0, -1);
      expect(beforeEach.length, file).toBeGreaterThan(0);
      expect(
        beforeEach.map(part => part.includes(approval)),
        file
      ).toEqual(beforeEach.map(() => true));
      expect(src, file).toContain('onBeforeSending: () => approved.sending(');
    }
  });

  it('the gate stands before the signature on every way in', () => {
    function expectOrder(file: string, gate: string, signature: string) {
      const src = liveCode(read(join(APP, file)));
      expect(src.indexOf(gate), `${file}: ${gate}`).toBeGreaterThan(-1);
      expect(src.indexOf(signature), `${file}: ${signature}`).toBeGreaterThan(src.indexOf(gate));
    }
    expectOrder(
      'features/psbt-signer/hooks/use-psbt-signer.tsx',
      'await passSigningGate(',
      'await signBitcoinTx('
    );
    // What was signed goes on only when it is what the dialog showed.
    expectOrder(
      'features/psbt-signer/hooks/use-psbt-signer.tsx',
      'await signBitcoinTx(',
      'assertSignedAsShown('
    );
    expectOrder(
      'pages/rpc-sign-psbt/descriptor-psbt.hooks.ts',
      'await listenForBitcoinTxLedgerSigning(',
      'assertSignedAsShown('
    );
    expectOrder(
      'pages/rpc-sign-psbt/descriptor-psbt.hooks.ts',
      'await passSigningGate(',
      'await listenForBitcoinTxLedgerSigning('
    );
    expectOrder(
      'pages/rpc-send-transfer/use-rpc-send-transfer-actions.tsx',
      'await assertPickedCoinsOnNetwork(',
      'await signTransaction('
    );
  });

  it('every page that sends reads there what it says when the outcome is unknown', () => {
    const app = join(EXTENSION_ROOT, 'src/app');
    const senders = findFiles([app], ['.ts', '.tsx'])
      .filter(
        file =>
          !file.includes('.spec.') &&
          /= use(?:BitcoinBroadcastTransaction|BroadcastWithoutCoinRead)\(\)/u.test(
            liveCode(read(file))
          )
      )
      .map(file => relative(app, file))
      .sort();
    // Each page that sends, with the file that says how the sending ended.
    const toldBy: Record<string, string> = {
      'features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts':
        'features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts',
      'pages/rpc-send-transfer/use-rpc-send-transfer-actions.tsx':
        'pages/rpc-send-transfer/use-rpc-send-transfer-actions.tsx',
      'pages/rpc-sign-psbt/use-rpc-sign-psbt.tsx': 'pages/rpc-sign-psbt/use-rpc-sign-psbt.tsx',
      'pages/send/send-crypto-asset-form/form/btc/btc-send-form-confirmation.tsx':
        'pages/send/send-crypto-asset-form/hooks/use-send-form-navigate.ts',
    };
    expect(senders).toEqual(Object.keys(toldBy));
    for (const file of Object.values(toldBy))
      expect(read(join(app, file)), file).toContain("from '@shared/cat21/outcome-unknown'");
  });
});

describe('a stored wallet stays until the person removes it or another one is stored whole', () => {
  const SRC = join(EXTENSION_ROOT, 'src');
  const sources = findFiles([SRC], ['.ts', '.tsx'])
    .filter(file => !file.includes('.spec.'))
    .map(file => ({ file: relative(SRC, file), code: liveCode(read(file)) }));
  function filesWith(pattern: RegExp) {
    return sources
      .filter(({ code }) => pattern.test(code))
      .map(({ file }) => file)
      .sort();
  }
  const owner = 'shared/storage/wallet-of-window.ts';
  const making = 'app/store/software-keys/software-key.actions.ts';

  it('one file writes and removes the stored state, always inside its lock', () => {
    expect(filesWith(/['"`]cat21-stored-wallet['"`]/u)).toEqual([owner]);
    // The others write and remove entries of their own beside the wallet.
    expect(filesWith(/storage\s*\.local\s*\.(?:set|remove|clear)\(/u)).toEqual([
      'app/common/persistence.ts',
      'background/messaging/internal-methods/connect-site.ts',
      'background/monitors/address-monitor.ts',
      'shared/storage/appended-lists.ts',
      owner,
    ]);
    expect(filesWith(/\[(?:ROOT_KEY|['"`]persist:root['"`])\]:|remove\(\[ROOT_KEY/u)).toEqual([
      owner,
    ]);
    const code = liveCode(read(join(SRC, owner)));
    expect(code.match(/navigator\.locks/gu)).toHaveLength(1);
    // Each step that writes takes its turn, and every one of them ends in time but the one
    // that stores the state of the window. The read a window opens with has no end either: it
    // writes nothing, and the window says that it is late.
    expect(code.match(/\binTurn\(async/gu)).toHaveLength(3);
    expect(code).toMatch(
      /function openStoredWallet\(\)[^{]*\{(?:(?!\n\}).)*\breturn untilLate\(\s*inTurn\(async/su
    );
    expect(code.match(/\binTurnWithin\(CHANGE_LIMIT_MS, async/gu)).toHaveLength(7);
  });

  it('every place that names the stored state is known, and only the owner writes it', () => {
    expect(filesWith(/['"`]persist:root['"`]/u)).toEqual([
      'background/background.ts',
      'background/cat21/agent-limits.ts',
      'background/cat21/background-probe-state.ts',
      'background/cat21/key-access.ts',
      'background/cat21/spend-ledger.ts',
      'background/cat21/wallet-change-mark.ts',
      'shared/storage/get-root-state.ts',
      'shared/storage/migrations/migrate-0-1.ts',
      owner,
    ]);
  });

  it('every way to store, replace and remove a wallet has one caller', () => {
    expect(filesWith(/\bcreateStoredWallet\(/u)).toEqual([making, owner]);
    expect(filesWith(/\breplaceStoredWallet\(/u)).toEqual([making, owner]);
    expect(filesWith(/\bwriteOwnState\(/u)).toEqual(['shared/storage/storage-driver.ts', owner]);
    expect(filesWith(/\bremoveStoredWallet\(/u)).toEqual([
      'shared/storage/goes-with-wallet.ts',
      owner,
    ]);
    expect(filesWith(/\bclearChromeStorage\(/u)).toEqual([
      'app/debug.ts',
      'background/messaging/internal-methods/end-wallet.ts',
      'shared/storage/goes-with-wallet.ts',
    ]);
    expect(filesWith(/\baskToRemoveWallet\(/u)).toEqual(['app/common/ask-worker.ts']);
    // A damaged wallet has one way out, and the service worker looks for itself.
    expect(filesWith(/\baskToRemoveDamagedWallet\(/u)).toEqual([
      'app/common/ask-worker.ts',
      'app/features/container/damaged-wallet.tsx',
    ]);
    expect(filesWith(/\bremoveDamagedWallet\(/u)).toEqual([
      'background/messaging/internal-methods/end-wallet.ts',
      'background/messaging/internal-methods/message-handler.ts',
    ]);
    // It is handed to the step that takes the window's own wallet out.
    expect(filesWith(/\bremoveOwnWallet\(askToRemoveWallet\)/u)).toEqual([
      'app/common/hooks/use-key-actions.ts',
      'app/debug.ts',
    ]);
    expect(filesWith(/\bsignOut\(\)/u)).toEqual([
      'app/common/hooks/use-key-actions.ts',
      'app/features/settings/sign-out/sign-out-confirm.tsx',
    ]);
  });

  it('every action that empties or changes the keys in a window is dispatched in a known place', () => {
    expect(filesWith(/\bresetWallet\(\)/u)).toEqual([
      'app/common/hooks/use-key-actions.ts',
      making,
    ]);
    expect(filesWith(/\buserRemovesWallet\(/u)).toEqual([
      'app/features/ledger/hooks/use-ledger-fingerprint-migration.ts',
      'app/store/active/active.actions.ts',
      making,
    ]);
    // Without a caller: a page that removes one wallet of several does not exist.
    expect(filesWith(/\bremoveWalletAndUpdateActive\b/u)).toEqual([
      'app/store/active/active.actions.ts',
    ]);
    expect(filesWith(/\bcreateSoftwareWalletComplete\(/u)).toEqual([
      making,
      'app/store/software-keys/software-key.slice.ts',
    ]);
    expect(filesWith(/\baddNewWallet\b/u)).toEqual([
      'app/store/software-keys/software-key.slice.ts',
    ]);
  });

  it('another window closes one only with the wallet that one shows', () => {
    const container = liveCode(read(join(SRC, 'app/features/container/container.tsx')));
    expect(container).toMatch(
      /useOnWalletLock\(walletId => void lockWindow\(walletId\)\);\s+useOnSignOut\(walletId => void leaveAfterRemoval\(walletId\)\);/u
    );
    expect(filesWith(/\bcloseWith(?:Locked|Removed)\(/u)).toEqual([
      'app/common/after-other-window.ts',
      'app/common/close-with-wallet.ts',
    ]);
    expect(filesWith(/\buse(?:OnWalletLock|OnSignOut)\(/u)).toEqual([
      'app/features/container/container.tsx',
      'app/routes/hooks/use-on-sign-out.ts',
      'app/routes/hooks/use-on-wallet-lock.ts',
    ]);
    const closing = liveCode(read(join(SRC, 'app/common/close-with-wallet.ts')));
    expect(closing.match(/closeWindow\(\)/gu)).toHaveLength(1);
  });

  it('every message a window listens to is known, and what it does with it', () => {
    // A listener of a window can close it or change what it shows, so each one is tied to the
    // wallet it is meant for: nothing takes a Secret Key off the screen that is stored nowhere.
    // An answer on a port that a page opened itself is not covered by the pattern below.
    const windowMessages: Record<string, string[]> = {
      // To the account, when the wallet of the window has it (`follow-account-switch.ts`).
      'app/routes/hooks/use-on-change-account.ts': ['InternalMethods.AccountChanged'],
      // Closes the window with the removed wallet, when none is stored any more.
      'app/routes/hooks/use-on-sign-out.ts': ['resetWallet.type'],
      // Closes the page of a request whose tab is closed.
      'app/routes/hooks/use-on-tab-closed.ts': ['InternalMethods.OriginatingTabClosed'],
      // Closes the window with the locked wallet, when it is the stored one.
      'app/routes/hooks/use-on-wallet-lock.ts': ['inMemoryKeyActions.lockWallet.type'],
      // Reads the limits again after a change, and says on their page that agent mode is off.
      'app/store/agent-policy/use-agent-limits.ts': [],
      // Reads the connected sites again after a change.
      'app/pages/connected-sites/connected-sites.tsx': [],
      // Reads its own transactions again after a change of their records.
      'app/query/bitcoin/transaction/use-own-sends.ts': [],
      // Follows the id of the unlock, which no page shows.
      'app/store/unlock-id.ts': [],
      // Says that the wallet of the window is not the stored one any more; it stays open.
      'shared/storage/wallet-of-window.ts': [],
    };
    const inWindows = sources.filter(({ file }) => /^(?:app|shared)\//u.test(file));
    const listening = inWindows.filter(({ code }) =>
      /runtime\s*\??\.\s*(?:onMessage|onMessageExternal|onConnect)\b|\bstorage\s*\??\.\s*(?:(?:local|session|sync)\s*\??\.\s*)?onChanged\b|\bBroadcastChannel\b|EventListener\(\s*['"`](?:storage|message)['"`]|\bonstorage\b/u.test(
        code
      )
    );
    const own = [
      // The port of the service worker that counts how long a window is open.
      'shared/analytics/session-duration-tracking.ts',
      // The worker of the password, which a window starts itself.
      'shared/crypto/generate-encryption-key.ts',
      'shared/workers/decryption-worker.ts',
    ];
    const found = listening.filter(({ file }) => !own.includes(file));
    expect(
      Object.fromEntries(
        found.map(({ file, code }) => [
          file,
          [...code.matchAll(/\bmethod\s*[!=]==?\s*([\w.]+)/gu)].map(([, name]) => name),
        ])
      )
    ).toEqual(windowMessages);
    // Each file has the listener of its one message, and none beside it. The limits have two.
    for (const { file, code } of found) {
      const listeners = file === 'app/store/agent-policy/use-agent-limits.ts' ? 2 : 1;
      expect(code.match(/\.addListener\(/gu), file).toHaveLength(listeners);
    }
    const container = liveCode(read(join(SRC, 'app/features/container/container.tsx')));
    expect(container).toContain('useOnChangeAccount(followAccountSwitch);');
    expect(filesWith(/\buseOnChangeAccount\(/u)).toEqual([
      'app/features/container/container.tsx',
      'app/routes/hooks/use-on-change-account.ts',
    ]);
  });

  it('no page answers for the service worker, which says whether a wallet is gone', () => {
    expect(filesWith(/\bsendResponse\(/u)).toEqual([
      'background/messaging/internal-methods/message-handler.ts',
    ]);
    // The page of a request hears its own message alone.
    expect(liveCode(read(join(SRC, 'app/routes/hooks/use-on-tab-closed.ts')))).toMatch(
      /if \(message\.method !== InternalMethods\.OriginatingTabClosed\) return;/u
    );
  });
});

describe('the password page (app/routes/to-unlock.tsx)', () => {
  const SRC = join(EXTENSION_ROOT, 'src');
  const toUnlock = 'app/routes/to-unlock.tsx';
  const lock = 'app/routes/hooks/use-lock.ts';
  const told = 'app/routes/page-after-unlock.ts';
  const sources = findFiles([SRC], ['.ts', '.tsx'])
    .filter(file => !file.includes('.spec.'))
    .map(file => ({ file: relative(SRC, file), code: liveCode(read(file)) }));
  function filesWith(pattern: RegExp) {
    return sources
      .filter(({ code }) => pattern.test(code))
      .map(({ file }) => file)
      .sort();
  }

  it('is opened in two places, each in the place of the page that was open', () => {
    expect(filesWith(/RouteUrls\.Unlock\b|['"`]\/?unlock['"`]/u)).toEqual([
      'app/routes/app-routes.tsx',
      lock,
      told,
      toUnlock,
      'shared/route-urls.ts',
    ]);
    expect(liveCode(read(join(SRC, toUnlock)))).toMatch(
      /<Navigate to=\{RouteUrls\.Unlock\} replace state=\{state\} \/>/u
    );
    expect(liveCode(read(join(SRC, lock)))).toContain(
      'navigate(RouteUrls.Unlock, { replace: true, state })'
    );
  });

  it('is told of the open page only what one file names, which no page goes around', () => {
    expect(filesWith(/\bstateForUnlock\(/u)).toEqual([told, toUnlock]);
    expect(filesWith(/\bpageFromUnlockState\(/u)).toEqual([told, toUnlock]);
    expect(filesWith(/\bfunction shownWallet\(/u)).toEqual([told]);
    expect(liveCode(read(join(SRC, told))).match(/\bsha256\(/gu)).toHaveLength(1);
  });

  it('asks whether the wallet is open where the gates ask it, and leads on by itself', () => {
    expect(filesWith(/\buseWalletDoor\(/u)).toEqual([
      // Shows the result of a send while the wallet is open.
      'app/features/toasts/kept-toast.tsx',
      'app/pages/unlock.tsx',
      'app/routes/account-gate.tsx',
      'app/routes/hooks/use-wallet-door.ts',
      'app/routes/onboarding-gate.tsx',
    ]);
    expect(liveCode(read(join(SRC, 'app/pages/unlock.tsx')))).not.toMatch(/navigate|onSuccess/iu);
  });

  /** The page the browser reloads reads it again, so it holds no payment and no word of one. */
  it('keeps something in the storage of its window in one file only', () => {
    expect(filesWith(/\bsessionStorage\b/u)).toEqual([
      'app/features/toasts/kept-messages-storage.ts',
    ]);
  });

  /**
   * By the time a send is over, another page may be open, so a relative address leads elsewhere.
   * The files named here say why they may.
   */
  it('has no page behind a gate go to a relative address after a send', () => {
    const relativeAddress =
      /navigate\(\s*(?:['"`](?!\/)|`\$\{location|RouteUrls\.BroadcastError\b|-\d)|relative: 'path'/u;
    const senders = sources.filter(({ code }) =>
      /\b(?:Cat21RpcService|broadcastTx|broadcastTransaction\w*|toErrorPage|useSendTransaction|sendOverPort)\b/u.test(
        code
      )
    );
    expect(senders.length).toBeGreaterThan(5);
    const allowed = [
      // Back from the dialog itself, whose result does not wait behind the password page.
      'app/pages/cat21-confirm/cat21-confirm-route.tsx',
      // No click leads to a send of Stacks.
      'app/features/stacks-transaction-request/hooks/use-legacy-stacks-broadcast-transaction.tsx',
      // From the form of such a send to its confirmation, before anything is sent.
      'app/pages/send/send-crypto-asset-form/hooks/use-send-form-navigate.ts',
    ];
    expect(
      senders
        .filter(({ code }) => relativeAddress.test(code))
        .map(({ file }) => file)
        .sort()
    ).toEqual([...allowed].sort());
    // That file sends the person to the page of the result as well, by its whole address.
    const { code } = sources.find(({ file }) => file === allowed[2]) ?? { code: '' };
    expect(code).toMatch(
      /toErrorPage\([^)]*\) \{[^}]*?return navigate\(RouteUrls\.SendBtcError, \{/u
    );
  });
});

describe('a window writes only the wallet it was opened with', () => {
  const SRC = join(EXTENSION_ROOT, 'src');
  const sources = findFiles([SRC], ['.ts', '.tsx'])
    .filter(file => !file.includes('.spec.'))
    .map(file => ({ file: relative(SRC, file), code: liveCode(read(file)) }));
  function filesWith(pattern: RegExp) {
    return sources
      .filter(({ code }) => pattern.test(code))
      .map(({ file }) => file)
      .sort();
  }
  const owner = 'shared/storage/wallet-of-window.ts';
  /** How often each file reaches for the local storage. */
  const LOCAL_ACCESSES = {
    // REACT_QUERY_OFFLINE_CACHE: emptied.
    'app/common/persistence.ts': 3,
    // cat21:spend-ledger: kept. The limits begin anew. persist:root: replaced, read three times.
    'background/background.ts': 6,
    // cat21:connected-sites: emptied, read in `shared/connected-sites.ts`.
    'background/messaging/internal-methods/connect-site.ts': 1,
    // addressMonitorStore: emptied.
    'background/monitors/address-monitor.ts': 2,
    // cat21LeatherNoticeHidden: emptied.
    'content-scripts/content-script.ts': 1,
    'shared/connected-sites.ts': 1,
    // logs: emptied.
    'shared/logger-storage.ts': 1,
    // logs, backgroundAnalyticsRequests: emptied.
    'shared/storage/appended-lists.ts': 5,
    // persist:root: replaced, read here.
    'shared/storage/get-root-state.ts': 1,
    'shared/storage/migrations/migrate-0-1.ts': 1,
    // persist:root: replaced. The limits begin anew.
    [owner]: 11,
  };

  it('one file has the lock of the stored wallet', () => {
    expect(filesWith(/['"`]cat21-stored-wallet['"`]/u)).toEqual([owner]);
    const code = liveCode(read(join(SRC, owner)));
    expect(code.match(/navigator\.locks/gu)).toHaveLength(1);
  });

  it('every write to the local storage is a known one, and none beside the owner names the state', () => {
    // Whoever writes under another key does it beside the wallet, or in turn (see each file).
    expect(filesWith(/storage\.local\.(?:set|remove|clear)\(/u)).toEqual([
      'app/common/persistence.ts',
      'background/messaging/internal-methods/connect-site.ts',
      'background/monitors/address-monitor.ts',
      'shared/storage/appended-lists.ts',
      owner,
    ]);
    const persistence = liveCode(read(join(SRC, 'app/common/persistence.ts')));
    const beforeSets = persistence.split('chrome.storage.local.set(').slice(0, -1);
    expect(beforeSets.length).toBeGreaterThan(0);
    for (const before of beforeSets) expect(before).toMatch(/whileOwnWallet\(\(\) => $/u);
  });

  it('every entry of the local storage is known, with what becomes of it for another wallet', () => {
    // `replaceStoredWallet` empties each entry in the step that stores another wallet, but
    // for those `goesWithWallet` keeps. So whoever reads one takes `null` for no entry. A
    // new access turns this red: look at that, and count it here with the entry it is for.
    const accesses = Object.fromEntries(
      sources
        .map(({ file, code }) => [file, code.match(/storage\.local\b/gu)?.length ?? 0] as const)
        .filter(([, count]) => count > 0)
    );
    expect(accesses).toEqual(LOCAL_ACCESSES);
    expect(goesWithWallet.keep).toEqual([SPEND_LEDGER_KEY, SPEND_LEDGER_DAMAGED_KEY]);
    expect(Object.keys(goesWithWallet.fresh())).toEqual([AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY]);
  });

  it('no step inside the lock sends a message or asks for another lock', () => {
    const code = liveCode(read(join(SRC, owner)));
    expect(code).not.toMatch(/sendMessage|fetch\(|runtime\./u);
    expect(Array.from(code.matchAll(/^import .* from '([^']+)'/gmu), m => m[1])).toEqual([
      '@noble/hashes/sha256',
      '@noble/hashes/utils',
    ]);
  });

  it('no page answers for the service worker', () => {
    expect(filesWith(/\bsendResponse\(/u)).toEqual([
      'background/messaging/internal-methods/message-handler.ts',
    ]);
  });

  it('every page waits behind the start of the window, which one place ends as loaded', () => {
    const app = liveCode(read(join(SRC, 'app/app.tsx')));
    expect(app).toMatch(
      /<StoredState>\s*<PersistGate[\s\S]*<ConnectedApp \/>[\s\S]*<\/PersistGate>\s*<\/StoredState>/u
    );
    expect(app.match(/<ConnectedApp/gu)).toHaveLength(1);
    expect(filesWith(/endStart\('loaded'\)/u)).toEqual(['app/store/index.ts']);
    expect(filesWith(/\bbootstrapped\b/u)).toEqual([]);
  });

  it('a late window opens in one place, and follows its start before the app begins', () => {
    expect(filesWith(/\bopenWindow\(\)/u)).toEqual([
      'app/store/index.ts',
      'app/store/late-start.ts',
    ]);
    const src = liveCode(read(join(SRC, 'app/index.tsx')));
    const follows = src.search(/^openLateWindow\(\);$/mu);
    expect(follows).toBeGreaterThan(-1);
    expect(src.search(/^persistAndRenderApp\(/mu)).toBeGreaterThan(follows);
  });

  it('every request of a site runs in the step that tells an unreadable state', () => {
    const code = liveCode(read(join(SRC, 'background/messaging/rpc-message-handler.ts')));
    expect(code.match(/\bhandler\(request, port\)/gu)).toHaveLength(1);
    expect(code.replaceAll(/\s+/gu, ' ')).toContain(
      'answerUnreadableState(request, port, () => answerUnconnected(request, port, () => handler(request, port)) )'
    );
  });

  it('a site is stored only from the window that opens after its origin was looked at', () => {
    expect(filesWith(/\bInternalMethods\.ConnectSite\b/u)).toEqual([
      'app/common/ask-worker.ts',
      'background/messaging/internal-methods/message-handler.ts',
      'shared/messages.ts',
    ]);
    expect(filesWith(/\baskToConnectSite\(/u)).toEqual([
      'app/common/ask-worker.ts',
      'app/pages/rpc-get-addresses/use-get-addresses.ts',
    ]);
    expect(filesWith(/\bpath: RouteUrls\.RpcGetAddresses\b/u)).toEqual([
      'background/messaging/rpc-methods/get-addresses.ts',
    ]);
  });

  it('the two sentences without an outcome are said only where a call begins', () => {
    // The agent's: the read tools, the lookup of the bid to accept, and the booking before
    // a signature, which answers with a reason instead.
    expect(filesWith(/\breadKnownRoot\(/u)).toEqual([
      'background/background.ts',
      'background/cat21/make-read-only-probe-wires.ts',
      'background/cat21/manual-spend-booking.ts',
      'background/cat21/stored-root.ts',
    ]);
    expect(filesWith(/new StateUnreadableError\(/u)).toEqual(['background/cat21/stored-root.ts']);
    // The site's: the connection read before a window opens.
    expect(filesWith(/\bgetRootState\(/u)).toEqual([
      'background/messaging/connected-sites.ts',
      'shared/storage/get-root-state.ts',
    ]);
    expect(filesWith(/\bconnectionOf\(/u)).toEqual([
      'background/messaging/answer-unconnected.ts',
      'background/messaging/connected-sites.ts',
      'background/messaging/rpc-request-utils.ts',
    ]);
  });

  it('what a page made goes on to the next one with its account and network', () => {
    const confirmations = 'Cat21(?:Mint|Transfer|Buy|CreateAsk|AcceptBid)Confirm';
    const withWhom = sources.flatMap(({ file, code }) =>
      [...code.matchAll(new RegExp(`navigate\\(RouteUrls\\.${confirmations},[^;]*;`, 'gu'))].map(
        ([call]) => ({ file, isNamed: /\bmadeFor\b/u.test(call) })
      )
    );
    expect(withWhom).toEqual(
      ['buy', 'create-ask', 'mint', 'transfer'].map(form => ({
        file: `app/pages/cat21-${form}/cat21-${form}-page.tsx`,
        isNamed: true,
      }))
    );
    // Who compares it, and what is signed with what is stored.
    expect(filesWith(/\bownerChange\(/u)).toEqual([
      'app/pages/cat21-confirm/cat21-confirm-route.tsx',
      'app/pages/cat21-shared/prefilled-cat-number.ts',
      'app/pages/send/send-crypto-asset-form/form/btc/btc-choose-fee.tsx',
      'app/pages/send/send-crypto-asset-form/form/btc/use-confirm-reviewed-send.ts',
      'shared/cat21/signed-for.ts',
    ]);
    expect(filesWith(/\bchangeInRoot\(/u)).toEqual([
      'app/common/assert-signing-own-wallet.ts',
      'background/cat21/change-in-root.ts',
      'background/cat21/order-in-use.ts',
    ]);
  });

  it('every reload, every closing and every sentence that asks for one is known', () => {
    // A window whose wallet is not the stored one, or with a Secret Key that is stored
    // nowhere, can be the only place that shows it. For a new entry: can it stand in such a
    // window? Then the way to the Secret Key comes before it.
    function countsOf(pattern: RegExp) {
      return Object.fromEntries(
        sources
          .map(({ file, code }) => [file, code.match(pattern)?.length ?? 0] as const)
          .filter(([, count]) => count > 0)
      );
    }
    expect(
      countsOf(/\breloadWindow\}|\breloadWindow\(\)|\blocation\.reload\(|\btabs\.reload\(/gu)
    ).toEqual({
      // The person locks the wallet; the page of an old window has no button for it.
      'app/common/hooks/use-key-actions.ts': 1,
      'app/common/reload-window.ts': 2,
      // "Open it", in a window without a wallet.
      'app/common/stored-wallet-notice.tsx': 1,
      // Below "View Secret Key", and not in the window of a request.
      'app/features/container/old-window.tsx': 1,
      // The window never opened a wallet.
      'app/features/container/damaged-wallet.tsx': 1,
      'app/features/container/stored-state.tsx': 1,
      // Below "View Secret Key".
      'app/features/errors/app-error-boundary.tsx': 1,
      // After an unlock, for the request of a site. An old window says so in its place.
      'app/routes/to-unlock.tsx': 1,
      // Pages of the web, not windows of the wallet.
      'app/store/onboarding/onboarding.hooks.ts': 1,
    });
    expect(filesWith(/\b(?:runtime\.reload|windows\.remove|tabs\.remove)\b/u)).toEqual([]);

    // Every other closing goes through `closeWindow`, which leaves an old window open.
    expect(filesWith(/\bwindow\.close\(/u)).toEqual(['shared/utils.ts']);
    expect(countsOf(/\bcloseWindowAsAsked\b/gu)).toEqual({
      'app/features/container/old-window.tsx': 3,
      'shared/utils.ts': 2,
    });
    expect(liveCode(read(join(SRC, 'shared/utils.ts')))).toContain(
      "if (oldWindow() !== 'changed') closeWindowAsAsked();"
    );

    expect(
      countsOf(
        /\breload\b(?![(-])|\brestart the\b|\bclose (?:this|the) (?:window|tab|browser)\b|\breopen\b/giu
      )
    ).toEqual({
      // Below: pages of a request or an action, which an old window does not show.
      'app/common/nothing-signed.ts': 1,
      'app/features/cat21-confirmation/cat21-error-copy.ts': 1,
      'app/features/psbt-signer/request-ended-error.ts': 2,
      'app/pages/cat21-confirm/amount-shown.ts': 2,
      'app/pages/cat21-confirm/cat21-orderbook-publish-status.tsx': 2,
      'shared/cat21/send-messages.ts': 1,
      // Each with the windows it is for beside it.
      'app/common/wallet-change-texts.ts': 13,
      'app/features/container/old-window.tsx': 1,
      'app/features/container/stored-state.tsx': 1,
      'app/features/errors/app-error-boundary.tsx': 1,
    });
  });

  it('the way to the Secret Key of a window only decrypts and shows it', () => {
    const { code = '' } =
      sources.find(({ file }) => file === 'app/features/container/secret-key-of-window.tsx') ?? {};
    // No signing, no storing, no logging and no message: a new module here needs a look.
    expect([...code.matchAll(/ from '([^']+)'/gu)].map(([, module]) => module)).toEqual([
      'react',
      'react-redux',
      'leather-styles/jsx',
      '@leather.io/ui',
      '@shared/crypto/mnemonic-encryption',
      '@app/common/after-other-window',
      '@app/common/as-typed',
      // Sentences alone: it logs nothing.
      '@app/common/not-opened-text',
      '@app/common/phrase-on-screen',
      '@app/components/error-label',
      '@app/pages/onboarding/set-password/components/unsaved-secret-key',
      '@app/store/in-memory-key/in-memory-key.selectors',
      '@app/store/software-keys/software-key.selectors',
      './or-not-shown',
    ]);
    expect(code).toContain("import { useSelector } from 'react-redux';");
    expect(code).not.toMatch(/\b(?:chrome|console|localStorage|sessionStorage|import\()/u);

    expect(liveCode(read(join(SRC, 'app/common/not-opened-text.ts')))).not.toMatch(
      /\b(?:chrome|console|logger|localStorage|sessionStorage|import\()/u
    );

    // The same for a Secret Key that is stored nowhere. It reads whether a wallet is stored.
    const { code: unstored = '' } =
      sources.find(({ file }) => file === 'app/features/container/unstored-secret-key.tsx') ?? {};
    expect([...unstored.matchAll(/ from '([^']+)'/gu)].map(([, module]) => module)).toEqual([
      'react',
      'leather-styles/jsx',
      '@leather.io/ui',
      '@shared/storage/wallet-of-window',
      '@app/common/phrase-on-screen',
      '@app/common/wallet-change-texts',
      '@app/pages/onboarding/set-password/components/unsaved-secret-key',
      './or-not-shown',
    ]);
    expect(unstored).toContain(
      "import { holdsWallet, lookAtStoredWallet } from '@shared/storage/wallet-of-window';"
    );
    expect(unstored).not.toMatch(/\b(?:chrome|console|localStorage|sessionStorage|import\()/u);
    expect(filesWith(/<UnstoredSecretKey\b/u)).toEqual([
      'app/features/container/old-window.tsx',
      'app/pages/onboarding/set-password/set-password.tsx',
    ]);
  });

  it('everything drawn outside its page closes with the page', () => {
    const ui = join(EXTENSION_ROOT, '../../packages/ui/src');
    const code = [
      ...sources,
      ...findFiles([ui], ['.ts', '.tsx'])
        .filter(file => !/\.(?:spec|native)\./u.test(file))
        .map(file => ({ file: `ui/${relative(ui, file)}`, code: liveCode(read(file)) })),
    ];
    function placesOf(pattern: RegExp) {
      return code.flatMap(({ file, code: text }) =>
        [...text.matchAll(pattern)].map(([found]) => `${file}: ${found}`)
      );
    }
    // Every portal of a library goes through `closablePortal`, see ClosedOverlays.
    expect(
      placesOf(
        /(?<!closablePortal\()\b(?!(?:DropdownMenu|HoverCard|Popover|Select|Tooltip)\.)\w+\.Portal\b/gu
      )
    ).toEqual([]);
    // Those names are ours: a library is imported under another one, and no portal alone.
    expect(
      placesOf(
        /import \{[^}]*\b(?:DropdownMenu|HoverCard|Popover|Portal|Select|Tooltip)\b(?! as)[^}]*\} from '@?radix-ui[^']*'/gu
      )
    ).toEqual([]);
    expect(placesOf(/\bclosablePortal\(\w+\.Portal\)/gu).sort()).toEqual([
      'app/ui/components/tooltip/tooltip.tsx: closablePortal(RadixTooltip.Portal)',
      'ui/components/dropdown-menu/dropdown-menu.web.tsx: closablePortal(RadixDropdownMenu.Portal)',
      'ui/components/hover-card/hover-card.web.tsx: closablePortal(RadixHoverCard.Portal)',
      'ui/components/popover/popover.web.tsx: closablePortal(RadixPopover.Portal)',
      'ui/components/select/select.web.tsx: closablePortal(RadixSelect.Portal)',
      'ui/components/sheet/sheet.web.tsx: closablePortal(RadixDialog.Portal)',
      'ui/components/tooltip/tooltip.web.tsx: closablePortal(RadixTooltip.Portal)',
    ]);
    expect(placesOf(/\b(?:createPortal|renderIntoPortal)\(/gu).sort()).toEqual([
      'ui/components/callout/callout.web.tsx: renderIntoPortal(',
      'ui/utils/render-into-portal.web.ts: createPortal(',
      'ui/utils/render-into-portal.web.ts: renderIntoPortal(',
    ]);
    // Short messages without a button; the kept one stands above the page and covers nothing.
    expect(placesOf(/<Toast\.Viewport\b/gu)).toEqual([
      'app/features/toasts/toasts-provider.tsx: <Toast.Viewport',
    ]);
  });

  it('every page that stays below the notice of an old window is known', () => {
    // It stays for the Secret Key on it, so it shows no address, no QR code and no way to
    // copy one: nobody pays to a wallet that may be gone.
    const pages = [
      'app/common/stored-wallet-notice.tsx',
      'app/features/errors/app-error-boundary.tsx',
      'app/pages/onboarding/back-up-secret-key/back-up-secret-key.tsx',
      'app/pages/onboarding/set-password/set-password.tsx',
      'app/pages/onboarding/sign-in/enter-mnemonic.tsx',
      'app/pages/onboarding/sign-in/mnemonic-form.tsx',
      'app/pages/view-secret-key/unlocked-view-secret-key.tsx',
    ];
    // The hook for typed words is of the same module as the one it calls.
    expect(filesWith(/\b(?:usePhraseOnScreen\('(?:unsaved|stored)'|useTypedPhrase\()/u)).toEqual([
      'app/common/phrase-on-screen.ts',
      ...pages,
    ]);
    for (const page of pages) {
      expect({
        page,
        shown: sources
          .find(({ file }) => file === page)
          ?.code.match(/\b\w*(?:Address|Receive|QrCode)\w*\b/gu),
      }).toEqual({ page, shown: null });
    }
  });

  it('each page with the Secret Key asks for the lock, but for the one of a wallet not stored yet', () => {
    expect(filesWith(/<SecretKey\b[^>]*\bmayGive=\{mayShowStoredKey\}/u)).toEqual([
      'app/pages/view-secret-key/unlocked-view-secret-key.tsx',
    ]);
    expect(filesWith(/<SecretKey\b/u)).toEqual([
      'app/pages/onboarding/back-up-secret-key/back-up-secret-key.tsx',
      'app/pages/view-secret-key/unlocked-view-secret-key.tsx',
    ]);
  });

  it('every signature asks for the own wallet', () => {
    expect(filesWith(/await assertSigningOwnWallet\(signedFor\)/u)).toEqual([
      'app/common/assert-signing-own-wallet.ts',
      'app/features/psbt-signer/hooks/use-psbt-signing-gate.ts',
      'app/pages/cat21-confirm/use-cat21-rpc-deps.ts',
      'app/store/accounts/blockchain/bitcoin/bitcoin.hooks.ts',
    ]);
    // The check of a finished signature has sentences of its own.
    expect(filesWith(/await assertSignedForOwnWallet\(signedFor, unlock\)/u)).toEqual([
      'app/common/assert-signing-own-wallet.ts',
      'app/common/cat21-orderbook/use-cat21-session-signer.ts',
      'app/pages/rpc-sign-bip322-message/use-sign-bip322-message.ts',
      'app/pages/rpc-sign-psbt/descriptor-psbt.hooks.ts',
      'app/pages/rpc-sign-psbt/use-rpc-sign-psbt.tsx',
      'app/store/accounts/blockchain/bitcoin/bitcoin.hooks.ts',
    ]);
    // Each file that signs with a key of a window goes through the check before and after.
    expect(filesWith(/\bsignWhileUnlocked\(signedFor, /u)).toEqual([
      'app/store/transactions/transaction.hooks.ts',
    ]);
  });

  it('a private key and a signer reach only the files that are known', () => {
    // By what hands them out, so a new user of a key of a window needs a look here.
    expect(filesWith(/\buseBitcoinSoftwareSignerLookup\b/u)).toEqual([
      'app/store/accounts/blockchain/bitcoin/bitcoin-keychain.ts',
      'app/store/accounts/blockchain/bitcoin/bitcoin.hooks.ts',
    ]);
    expect(filesWith(/\buseMessageSignerStacksSoftwareWallet\b/u)).toEqual([]);
    expect(filesWith(/\bmakeAuthResponse\b/u)).toEqual([]);
    expect(filesWith(/\b(?:stxPrivateKey|dataPrivateKey|appsKey)\b/u)).toEqual([
      'app/store/accounts/blockchain/stacks/stacks-account.models.ts',
      'app/store/accounts/blockchain/stacks/stacks-account.selectors.ts',
      'app/store/transactions/transaction.hooks.ts',
    ]);
    expect(filesWith(/\bprivateKey\b/u)).toEqual([
      'app/store/accounts/blockchain/bitcoin/bitcoin-keychain.ts',
      'app/store/accounts/blockchain/stacks/stacks-account.selectors.ts',
      'background/cat21/key-access.ts',
    ]);
    expect(filesWith(/\bselectRootKeychains?\b/u)).toEqual([
      'app/store/accounts/blockchain/bitcoin/bitcoin-keychain.ts',
      'app/store/accounts/blockchain/stacks/stacks-account.selectors.ts',
      'app/store/chains/stx-chain.actions.ts',
      'app/store/in-memory-key/in-memory-key.selectors.ts',
    ]);
  });
});
