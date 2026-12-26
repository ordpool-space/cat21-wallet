/**
 * What approves something for a site or an agent is an `ApproveButton`, which
 * takes a deliberate press only. Every other element that takes a press in a
 * window that asks for an approval stands in the list below, with what it does.
 *
 * The rule reads the syntax tree of the windows' components and of everything of
 * the app they import, so a new element is seen wherever it is added.
 *
 * Not seen: a handler inside `{...props}` on anything but a button, a handler
 * under another name than the ones in `takesPress`, and the elements inside the
 * components of `packages/ui`, whose handlers come from the app.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const EXTENSION_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const APP = join(EXTENSION_ROOT, 'src/app');

/** The windows a site or an agent opens, by route, and the component of each. */
const windows: Record<string, string> = {
  Cat21AcceptBidConfirm: 'pages/cat21-confirm/cat21-confirm-route.tsx',
  Cat21BuyConfirm: 'pages/cat21-confirm/cat21-confirm-route.tsx',
  Cat21CreateAskConfirm: 'pages/cat21-confirm/cat21-confirm-route.tsx',
  Cat21MintConfirm: 'pages/cat21-confirm/cat21-confirm-route.tsx',
  Cat21TransferConfirm: 'pages/cat21-confirm/cat21-confirm-route.tsx',
  ChooseAccount: 'pages/legacy-account-auth/legacy-account-auth.tsx',
  PsbtRequest: 'pages/psbt-request/psbt-request.tsx',
  RpcGetAddresses: 'pages/rpc-get-addresses/rpc-get-addresses.tsx',
  RpcSendTransfer: 'pages/rpc-send-transfer/rpc-send-transfer.routes.tsx',
  RpcSignBip322Message: 'pages/rpc-sign-bip322-message/rpc-sign-bip322-message.tsx',
  RpcSignPsbt: 'pages/rpc-sign-psbt/rpc-sign-psbt.tsx',
  RpcStacksSignature: 'pages/rpc-sign-stacks-message/rpc-sign-stacks-message.tsx',
  RpcStxCallContract: 'pages/rpc-stx-call-contract/rpc-stx-call-contract.routes.tsx',
  RpcStxDeployContract: 'pages/rpc-stx-deploy-contract/rpc-stx-deploy-contract.routes.tsx',
  RpcStxSignTransaction: 'pages/rpc-stx-sign-transaction/rpc-stx-sign-transaction.routes.tsx',
  RpcStxTransferSip10Ft: 'pages/rpc-stx-transfer-sip10-ft/rpc-stx-transfer-sip10-ft.routes.tsx',
  RpcStxTransferSip9Nft: 'pages/rpc-stx-transfer-sip9-nft/rpc-stx-transfer-sip9-nft.routes.tsx',
  RpcStxTransferStx: 'pages/rpc-stx-transfer-stx/rpc-stx-transfer-stx.routes.tsx',
  SignatureRequest: 'pages/sign-stacks-message-request/sign-stacks-message-request.tsx',
  TransactionRequest: 'pages/transaction-request/transaction-request.tsx',
};
/** `open` shows the wallet's home page to a site that asks for it, and approves nothing. */
const windowsWithoutApproval = ['Home'];

/** What the background opens a window from. */
const openers = [
  'background/cat21/popup-bridge.ts',
  'background/messaging/legacy/legacy-external-message-handler.ts',
  ...[
    'get-addresses',
    'open',
    'send-transfer',
    'sign-message',
    'sign-psbt',
    'sign-stacks-message',
    'stx-call-contract',
    'stx-deploy-contract',
    'stx-sign-transaction',
    'stx-transfer-sip10-ft',
    'stx-transfer-sip9-nft',
    'stx-transfer-stx',
  ].map(name => `background/messaging/rpc-methods/${name}.ts`),
];

/** The route files, whose sheets and Ledger steps open over a window, and the dialog of app.tsx. */
const overWindows = [
  'routes/rpc-routes.tsx',
  'routes/request-routes.tsx',
  'features/dialogs/taproot-utxo-warning-dialog/taproot-utxo-warning-dialog.tsx',
];

/** The files with a button that approves. The own send form has the guard without the button. */
const approving = [
  'components/connect-account/connect-account.layout.tsx',
  'components/rpc-transaction-request/get-transaction-actions.tsx',
  'features/cat21-confirmation/cat21-confirmation-dialog.tsx',
  'features/dialogs/taproot-utxo-warning-dialog/taproot-utxo-warning-dialog.tsx',
  'features/message-signer/stacks-sign-message-action.tsx',
  'features/psbt-signer/psbt-signer.tsx',
  'features/stacks-high-fee-warning/stacks-high-fee-dialog.tsx',
  'features/stacks-transaction-request/submit-action.tsx',
];

/** By what it does: per file, the elements that take a press and approve nothing. */
const notApproving: Record<string, Record<string, string[]>> = {
  'is the button itself, or is off': {
    'components/rpc-transaction-request/get-transaction-actions.tsx': ['Button', 'Button'],
    'features/shown-fee/approve-button.tsx': ['Button'],
  },
  'hands the press on to the listed place that uses it': {
    'components/info-card/info-card.tsx': ['onClick'],
    'features/fee-editor/components/fee-item-button.tsx': ['onClick'],
    'features/psbt-signer/components/psbt-inputs-outputs-totals/components/psbt-address-total-item.tsx':
      ['valueAction'],
    'features/stacks-transaction-request/contract-preview.tsx': ['onClick'],
    'features/stacks-transaction-request/legacy-contract-deploy-details/contract-deploy-details.tsx':
      ['styled.button'],
  },
  'copies a text': {
    'components/layout/card/components/summary-footer.tsx': ['onClickCopy'],
    'features/psbt-signer/components/psbt-inputs-and-outputs/components/psbt-input-output-item.layout.tsx':
      ['onCopy'],
    'features/psbt-signer/components/psbt-inputs-outputs-totals/components/psbt-address-total-item.tsx':
      ['onCopy'],
    'pages/rpc-sign-psbt/rpc-sign-psbt-summary.tsx': ['onClickCopy'],
  },
  'refuses, goes back or closes': {
    'components/balance/btc-balance-not-known.tsx': ['() => onReject()'],
    'components/broadcast-error-dialog/broadcast-error-dialog.tsx': ["() => navigate('..')"],
    'components/connect-account/connect-account.layout.tsx': ['() => void userDenies()'],
    'components/rpc-transaction-request/get-transaction-actions.tsx': ['onCancel'],
    'features/cat21-confirmation/cat21-confirmation-dialog.tsx': ['onReject'],
    'features/dialogs/edit-nonce-dialog/components/edit-nonce-form.tsx': ['onClose'],
    'features/dialogs/taproot-utxo-warning-dialog/taproot-utxo-warning-dialog.tsx': [
      '() => call.end({ userAcceptedRisk: false })',
    ],
    'features/fee-editor/fee-editor.tsx': ['onCancel'],
    'features/ledger/generic-steps/broadcast-error/broadcast-error.layout.tsx': ['onClose'],
    'features/ledger/generic-steps/invalid-payload/device-invalid-payload.layout.tsx': ['onClose'],
    'features/ledger/generic-steps/ledger-disconnected/ledger-disconnected.layout.tsx': ['onClose'],
    'features/ledger/generic-steps/operation-rejected/operation-rejected.layout.tsx': ['onClose'],
    'features/ledger/generic-steps/outdated-stacks-app-warning/outdated-stacks-app-warning-base.tsx':
      ["() => navigate('../../')"],
    'features/ledger/generic-steps/public-key-mismatch/public-key-mismatch.layout.tsx': ['onClose'],
    'features/message-signer/stacks-sign-message-action.tsx': ['onSignMessageCancel'],
    'features/nonce-editor/nonce-editor.tsx': ['onCancel'],
    'features/plain-send-coins/plain-send-coins-notice.tsx': ['() => onReject()'],
    'features/psbt-signer/psbt-signer.tsx': ['onCancelClick'],
    'features/stacks-high-fee-warning/stacks-high-fee-dialog.tsx': [
      '() => setShowHighFeeWarningSheet(false)',
    ],
    'pages/cat21-confirm/cat21-confirm-route.tsx': ['() => void leave()'],
    'pages/cat21-confirm/cat21-orderbook-publish-status.tsx': ['onClose', 'onClose'],
  },
  'reads something again': {
    'components/balance/balance-not-known-line.tsx': ['() => onRetry()'],
    'components/balance/btc-balance-not-known.tsx': ['() => balance.retry()'],
    'components/balance/unchecked-coins-line.tsx': ['() => retry()'],
    'components/crypto-asset-item/crypto-asset-item-error.tsx': ['onRefetch'],
    'features/cat21-confirmation/cat21-cat-unit-notice.tsx': ['onTryAgain'],
    'features/cat21-confirmation/cat21-confirmation-dialog.tsx': ['onTryAgain'],
    'features/cat21-confirmation/cat21-funding-notice.tsx': ['onTryAgain'],
    'features/cat21-confirmation/cat21-funding-picker.tsx': ['onScan'],
    'features/plain-send-coins/plain-send-coins-notice.tsx': [
      '() => coins.retryScans()',
      '() => coinsUnknown.retry()',
    ],
    'features/plain-send-coins/psbt-signed-inputs-content.tsx': ['onRetry'],
    'features/psbt-signer/components/psbt-spent-not-checked.tsx': ['onTryAgain'],
    'features/psbt-signer/components/psbt-what-can-change.tsx': ['onTryAgain'],
    'features/psbt-signer/psbt-request-network.tsx': ['onReadAgain'],
    'pages/rpc-send-transfer/rpc-send-transfer.tsx': ['buildAgain'],
  },
  'goes on with the Ledger, which asks on the device': {
    'features/ledger/generic-steps/connect-device/connect-ledger-error.layout.tsx': ['onTryAgain'],
    'features/ledger/generic-steps/connect-device/connect-ledger.tsx': [
      'onConnectLedger || connectBitcoin',
      'onConnectLedger || connectStacks',
    ],
    'features/ledger/generic-steps/ledger-disconnected/ledger-disconnected.layout.tsx': [
      'onConnectAgain',
    ],
    'features/ledger/generic-steps/outdated-stacks-app-warning/outdated-stacks-app-warning-base.tsx':
      ['onTryAgain'],
    'features/ledger/generic-steps/public-key-mismatch/public-key-mismatch.layout.tsx': [
      'onTryAgain',
    ],
  },
  'opens a page or the tab of the site': {
    'components/connect-account/connect-account.layout.tsx': [
      'e => { e.preventDefault(); onClickRequestedByLink(); }',
    ],
    'components/disclaimer.tsx': ['() => openInNewTab(learnMoreUrl)'],
    'components/fees-row/components/fees-row.layout.tsx': ['() => openInNewTab(url)'],
    'components/layout/card/components/summary-footer.tsx': ['onClickLink'],
    'components/rpc-transaction-request/transaction-header.tsx': ['onPressRequestedByLink'],
    'features/cat21-confirmation/cat21-cat-unit-notice.tsx': ['() => openInNewTab(href)'],
    'features/cat21-confirmation/cat21-coin-content-line.tsx': ['() => openInNewTab(href)'],
    'features/dialogs/edit-nonce-dialog/edit-nonce-dialog.tsx': ['() => openInNewTab(url)'],
    'features/psbt-signer/components/psbt-inputs-and-outputs/components/psbt-input-output-item.layout.tsx':
      ["() => handleOpenTxLink({ txid: txIdHoverLabel ?? '', })"],
    'features/rpc-stacks-transaction-request/rpc-transaction-request.layout.tsx': [
      'e => { e.preventDefault(); onClickRequestedByLink(method); }',
    ],
    'features/rpc-stacks-transaction-request/stacks/contract-call/contract-call-details.layout.tsx':
      ['onClickContractAddress'],
    'features/rpc-stacks-transaction-request/stacks/contract-call/function-arguments/function-argument-item.tsx':
      [
        "() => openInNewTab( getStacksExplorerLink({ mode: networkMode, type: 'address', value, isNakamoto: isNakamotoTestnet, }) )",
      ],
    'features/stacks-high-fee-warning/stacks-high-fee-dialog.tsx': [
      '() => openInNewTab(learnMoreUrl)',
    ],
    'features/stacks-transaction-request/legacy-contract-call-details/contract-call-details.tsx': [
      '() => handleOpenStacksTxLink({ txid: formatContractId(contractAddress, contractName), })',
    ],
    'features/stacks-transaction-request/legacy-transaction-error/error-messages.tsx': ['onGetStx'],
    'features/stacks-transaction-request/principal-value.tsx': [
      "() => openInNewTab( getStacksExplorerLink({ mode: chain.stacks.chainId === ChainId.Mainnet ? 'mainnet' : 'testnet', type: 'address', value: address, isNakamoto: isNakamotoTestnet, }) )",
    ],
    'pages/legacy-account-auth/legacy-account-auth.tsx': ['() => openInNewTab(url.origin)'],
    'pages/rpc-get-addresses/rpc-get-addresses.tsx': ['focusInitiatingTab'],
    'pages/rpc-send-transfer/rpc-send-transfer.tsx': [
      "e => { e.preventDefault(); analytics.track('user_clicked_requested_by_link', { endpoint: 'sendTransfer', }); focusTabAndWindow(tabId); }",
    ],
    'pages/rpc-sign-psbt/rpc-sign-psbt-summary.tsx': ['onClickLink'],
    'routes/late-result.tsx': ['() => navigate(RouteUrls.Home)'],
  },
  'shows more or less': {
    'components/privacy/private-text.layout.tsx': ['canShowValue ? onShowValue : undefined'],
    'features/cat21-confirmation/cat21-confirmation-dialog.tsx': [
      '() => setOpen(!open)',
      '() => setShown(true)',
      'onOpenLimits',
    ],
    'features/cat21-confirmation/cat21-cost-line.tsx': ['() => setOpen(!open)', 'onChangeCoin'],
    'features/cat21-confirmation/cat21-funding-notice.tsx': ['onChooseCoin'],
    'features/cat21-confirmation/cat21-proceeds-line.tsx': ['() => setOpen(!open)'],
    'features/container/headers/popup.header.tsx': [
      'isSwitchAccountOff ? undefined : () => setIsShowingSwitchAccount(!isShowingSwitchAccount)',
    ],
    'features/fee-editor/components/selected-fee-item.tsx': ['onEditFee'],
    'features/message-signer/hash-drawer.tsx': [
      "() => { setDisplayHash(showHash ? '' : hash); setShowHash(!showHash); }",
    ],
    'features/nonce-editor/nonce-item.tsx': ['onEditNonce'],
    'features/psbt-signer/components/psbt-request-details-section-header.tsx': [
      '() => onSetShowDetails(!showDetails)',
    ],
    'features/psbt-signer/components/shortened-text.tsx': ['() => setIsOpen(!isOpen)'],
    'features/rpc-stacks-transaction-request/stacks/contract-call/function-arguments/function-argument-item.tsx':
      ['() => setIsExpanded(!isExpanded)'],
    'features/stacks-transaction-request/legacy-contract-deploy-details/contract-deploy-details.tsx':
      ["() => setTab('code')", "() => setTab('details')"],
    'features/stacks-transaction-request/legacy-transaction-error/error-messages.tsx': [
      '() => setIsShowingSwitchAccount(true)',
    ],
    'pages/cat21-confirm/cat21-confirm-route.tsx': ['() => setPickerOpen(true)'],
    'pages/transaction-request/transaction-request.tsx': ['() => navigate(RouteUrls.EditNonce)'],
  },
  'changes what is asked for, which the approval then shows': {
    'components/account/account-list-item.layout.tsx': [
      '() => onSelectAccount({ fingerprint, accountIndex })',
    ],
    'components/fees-row/components/fee-estimate-item.tsx': [
      '() => !disableFeeSelection && onSelectItem(index)',
    ],
    'components/fees-row/fees-row.tsx': [
      '() => handleSelectFeeEstimateOrCustomField(FeeTypes.Custom)',
    ],
    'features/cat21-confirmation/cat21-funding-picker.tsx': ['() => onPick(card.outpoint)'],
    'features/dialogs/edit-nonce-dialog/components/edit-nonce-form.tsx': ['onSubmit'],
    'features/dialogs/edit-nonce-dialog/edit-nonce-dialog.tsx': ['onSubmit'],
    'features/dialogs/switch-account-sheet/switch-account-sheet.tsx': ['onCreateAccount'],
    'features/fee-editor/components/custom-fee-item.tsx': ['() => onSetSelectedFee(fee)'],
    'features/fee-editor/components/fee-item.tsx': [
      '() => { setIsTouched(true); onSetSelectedFee(fee); }',
    ],
    'features/fee-editor/fee-editor.tsx': ['onSave'],
    'features/nonce-editor/nonce-editor.tsx': ['onSave'],
  },
  'runs from an ApproveButton': {
    'pages/transaction-request/transaction-request.tsx': ['onSubmit'],
  },
};

/** The names under which an element of the app takes a press. */
const takesPress =
  /^on(?:Click|DoubleClick|Press|Mouse(?:Down|Up)|Pointer(?:Down|Up)|Touch(?:Start|End)|Key(?:Down|Up|Press)|Submit)/u;

function parse(path: string, source: string): ts.SourceFile {
  const kind = path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
}

function nodesOf(file: ts.SourceFile): ts.Node[] {
  const found: ts.Node[] = [];
  function visit(node: ts.Node) {
    found.push(node);
    ts.forEachChild(node, visit);
  }
  visit(file);
  return found;
}

/** The file of the extension a module name stands for; none for a package. */
function fileOfModule(module: string, path: string): string[] {
  const named = /^@(?:app|shared)\//u.test(module)
    ? join(EXTENSION_ROOT, 'src', module.slice(1))
    : null;
  const base = module.startsWith('.') ? join(dirname(path), module) : named;
  if (!base) return [];
  return ['.ts', '.tsx', '/index.ts', '/index.tsx']
    .map(end => `${base}${end}`)
    .filter(name => existsSync(name));
}

/** The module a node loads: an import, an export from, or `import()`. */
function moduleOf(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node)) {
    return node.importClause?.isTypeOnly ? undefined : node.moduleSpecifier;
  }
  if (ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    return node.arguments.at(0);
  }
  return undefined;
}

function modulesOf(file: ts.SourceFile): string[] {
  return nodesOf(file)
    .map(moduleOf)
    .flatMap(module => (module && ts.isStringLiteralLike(module) ? [module.text] : []));
}

/** `starts` and every file of the extension they load. The router stands above the windows. */
function filesReachedFrom(starts: string[]): Map<string, ts.SourceFile> {
  const router = join(APP, 'routes/app-routes.tsx');
  const files = new Map<string, ts.SourceFile>();
  const open = starts.map(path => join(APP, path));
  for (let path = open.pop(); path; path = open.pop()) {
    if (files.has(path) || path === router) continue;
    const file = parse(path, readFileSync(path, 'utf8'));
    files.set(path, file);
    for (const module of modulesOf(file)) open.push(...fileOfModule(module, path));
  }
  return files;
}

function isElement(node: ts.Node): node is ts.JsxOpeningElement | ts.JsxSelfClosingElement {
  return ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node);
}

/** The elements that take a press, each as its handlers, or as its name when a button has none. */
function pressesIn(file: ts.SourceFile): string[] {
  return nodesOf(file)
    .filter(isElement)
    .flatMap(element => {
      const name = element.tagName.getText();
      if (name === 'ApproveButton') return [];
      const handlers = element.attributes.properties
        .filter(ts.isJsxAttribute)
        .filter(attribute => takesPress.test(attribute.name.getText()))
        .map(attribute => {
          const value = attribute.initializer;
          const code = value && ts.isJsxExpression(value) ? value.expression : value;
          return (code?.getText() ?? '').replace(/\s+/gu, ' ');
        });
      if (handlers.length > 0) return handlers;
      return /^(?:styled\.)?[bB]utton$/u.test(name) ? [name] : [];
    });
}

function hasApproveButton(file: ts.SourceFile): boolean {
  return nodesOf(file).some(node => isElement(node) && node.tagName.getText() === 'ApproveButton');
}

function nameOf(path: string): string {
  return relative(APP, path);
}

const reached = filesReachedFrom([...Object.values(windows), ...overWindows]);

describe('an approval for a site or an agent', () => {
  it('is asked for in the windows the background opens, all of them listed', () => {
    const opened = openers.flatMap(path => {
      const file = parse(path, readFileSync(join(EXTENSION_ROOT, 'src', path), 'utf8'));
      return nodesOf(file)
        .filter(ts.isPropertyAccessExpression)
        .filter(node => node.expression.getText() === 'RouteUrls')
        .map(node => node.name.text);
    });
    expect([...new Set(opened)].sort()).toEqual(
      [...Object.keys(windows), ...windowsWithoutApproval].sort()
    );
  });

  it.each(Object.entries(windows))('in %s has a button of its own kind', (_, path) => {
    const files = [...filesReachedFrom([path]).values()];
    expect(files.some(hasApproveButton)).toBe(true);
  });

  it('is given by an ApproveButton in the listed files, and each of them has one', () => {
    const files = [...reached].filter(([, file]) => hasApproveButton(file));
    expect(files.map(([path]) => nameOf(path)).sort()).toEqual([...approving].sort());
  });

  it('is given by nothing else: every other element that takes a press is listed', () => {
    const found = [...reached].flatMap(([path, file]) =>
      pressesIn(file).map(press => `${nameOf(path)}: ${press}`)
    );
    const listed = Object.values(notApproving).flatMap(files =>
      Object.entries(files).flatMap(([path, presses]) => presses.map(press => `${path}: ${press}`))
    );
    expect(found.sort()).toEqual(listed.sort());
  });
});

describe('the scan', () => {
  it.each([
    ['a button', '<Button onClick={sign}>Sign</Button>', ['sign']],
    ['a styled button', '<styled.button onClick={() =>\n sign()} />', ['() => sign()']],
    ['a button without a handler of its own', '<Button {...props} />', ['Button']],
    ['a box', '<Box onClick={sign} />', ['sign']],
    ['the press of a key', '<styled.div onKeyDown={sign} />', ['sign']],
    ['the press before the click', '<Flex onPointerDown={sign} />', ['sign']],
    ['a form', '<Formik onSubmit={sign} />', ['sign']],
    ['two handlers', '<Box onClick={sign} onMouseUp={send} />', ['sign', 'send']],
  ])('finds %s', (_, source, presses) => {
    expect(pressesIn(parse('a.tsx', source))).toEqual(presses);
  });

  it('leaves out an ApproveButton, a comment and an element that takes no press', () => {
    const source =
      '<><ApproveButton onApprove={a} />{/* <Button onClick={b} /> */}<Box id="c" /></>';
    expect(pressesIn(parse('a.tsx', source))).toEqual([]);
  });

  it('follows an import, an export and a lazy import, and no import of a type', () => {
    const source = `import a from './a'; export * from './b'; import('./c'); import type d from './d';`;
    expect(modulesOf(parse('e.ts', source))).toEqual(['./a', './b', './c']);
  });
});
