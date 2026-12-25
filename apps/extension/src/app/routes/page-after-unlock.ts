/**
 * What the password page is told about the page that was open, and what it makes of it. The
 * browser may write the history to the disk, so each entry that goes along is named here, and
 * everything else stays behind: no transaction, no coin, no message, nothing nested. A page
 * that is not named hands over its path alone.
 */
import { matchPath } from 'react-router';

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

import { requestKeyParam } from '@shared/messaging/answer-on-window-close';
import { RouteUrls } from '@shared/route-urls';
import { walletIdOf } from '@shared/storage/wallet-of-window';

import type { RootState } from '@app/store';
import { selectCurrentNetwork } from '@app/store/networks/networks.selectors';
import { selectCurrentAccount } from '@app/store/software-keys/software-key.selectors';

type Entries = Record<string, string | number | boolean>;
interface PageAfterUnlock {
  pathname: string;
  search?: string;
  state?: Record<string, unknown>;
}

/**
 * What a person typed into the form of a send. Its fee and its nonce are found anew.
 * @knipignore -- pinned by page-after-unlock.spec.ts
 */
export const sendFormEntries = [
  'amount',
  'recipient',
  'recipientBnsName',
  'memo',
  'symbol',
  'assetId',
];

/**
 * What the address of a request has.
 * @knipignore -- pinned by page-after-unlock.spec.ts
 */
export const requestParams = [
  'accountIndex',
  'allowedSighash',
  'amount',
  'appName',
  'authRequest',
  'broadcast',
  'coreApiUrl',
  'descriptor',
  'documentId',
  'domain',
  'fingerprint',
  'flow',
  'hex',
  'isMultisig',
  'message',
  'messageType',
  'network',
  'networkChainId',
  'origin',
  'paymentType',
  'recipient',
  'request',
  'requestId',
  requestKeyParam,
  'rpcRequest',
  'signAtIndex',
  'tabId',
];
/**
 * Names a request of the agent, whose transaction the page reads from the browser session.
 * @knipignore -- pinned by page-after-unlock.spec.ts
 */
export const agentRequestParam = 'cat21RequestId';

const requestPages: string[] = [
  RouteUrls.PsbtRequest,
  RouteUrls.SignatureRequest,
  RouteUrls.TransactionRequest,
  RouteUrls.ChooseAccount,
  RouteUrls.RpcGetAddresses,
  RouteUrls.RpcSignPsbt,
  RouteUrls.RpcSendTransfer,
  RouteUrls.RpcSignBip322Message,
  RouteUrls.RpcStacksSignature,
  RouteUrls.RpcStxSignTransaction,
  RouteUrls.RpcStxCallContract,
  RouteUrls.RpcStxDeployContract,
  RouteUrls.RpcStxTransferStx,
  RouteUrls.RpcStxTransferSip9Nft,
  RouteUrls.RpcStxTransferSip10Ft,
];

/** The parts of an address that open over its page. */
const sheetsOverPage: string[] = [RouteUrls.FeeEditor, RouteUrls.EditNonce];

/** The form each of these confirmations comes from. */
const formOfConfirmation: Record<string, RouteUrls> = {
  [RouteUrls.Cat21MintConfirm]: RouteUrls.Cat21Mint,
  [RouteUrls.Cat21TransferConfirm]: RouteUrls.Cat21Transfer,
  [RouteUrls.Cat21CreateAskConfirm]: RouteUrls.Cat21CreateAsk,
  // Only the agent opens this one.
  [RouteUrls.Cat21AcceptBidConfirm]: RouteUrls.Home,
  [RouteUrls.Cat21BuyConfirm]: RouteUrls.Cat21Buy,
};

/**
 * Pages that show what another page hands them, or that belong to no open wallet. The home page
 * opens in their place.
 */
const pagesLeftForHome: string[] = [
  RouteUrls.Unlock,
  RouteUrls.Onboarding,
  RouteUrls.BackUpSecretKey,
  RouteUrls.SetPassword,
  RouteUrls.SignIn,
  RouteUrls.ForgotPassword,
  RouteUrls.IncreaseBtcFee,
  RouteUrls.IncreaseStacksFee,
  RouteUrls.CancelStacksTransaction,
  RouteUrls.SendBtcError,
  RouteUrls.SendStxConfirmation,
  RouteUrls.SendStacksSip10Confirmation,
  '/send/:symbol/:contractId/confirm',
  RouteUrls.SentBtcTxSummary,
  RouteUrls.SentStxTxSummary,
  RouteUrls.RpcSignPsbtSummary,
  RouteUrls.RpcSendTransferSummary,
  RouteUrls.RequestError,
];
/** The same for the last part of an address. */
const stepsLeftForHome: string[] = [
  RouteUrls.ConnectLedger,
  RouteUrls.ConnectLedgerError,
  RouteUrls.ConnectLedgerSuccess,
  RouteUrls.LedgerCheckingAppVersion,
  RouteUrls.DeviceBusy,
  RouteUrls.AwaitingDeviceUserAction,
  RouteUrls.LedgerDisconnected,
  RouteUrls.LedgerOperationRejected,
  RouteUrls.LedgerPublicKeyMismatch,
  RouteUrls.LedgerDevicePayloadInvalid,
  RouteUrls.LedgerUnsupportedBrowser,
  RouteUrls.LedgerOutdatedAppWarning,
  RouteUrls.LedgerUnexpectedFingerprint,
  RouteUrls.LedgerBroadcastError,
  RouteUrls.ConnectLedgerStart,
  RouteUrls.OutdatedStacksAppWarning,
  RouteUrls.BroadcastError,
];

/** Pages that tell the result of a send. */
const pagesWithOutcome: string[] = [
  RouteUrls.SendBtcError,
  RouteUrls.SentBtcTxSummary,
  RouteUrls.RequestError,
  RouteUrls.RpcSignPsbtSummary,
];

const home: PageAfterUnlock = { pathname: RouteUrls.Home };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isAnyOf(pages: string[], pathname: string) {
  return pages.some(page => matchPath(page, pathname) !== null);
}
const pagesOfApp = Object.values(RouteUrls).map(page => (page.startsWith('/') ? page : `/${page}`));
const addressesOfRequests = requestPages.flatMap(page => [
  page,
  ...sheetsOverPage.map(sheet => `${page}/${sheet}`),
]);

function typedEntries(typed: unknown): Entries {
  const entries: Entries = {};
  if (!isRecord(typed)) return entries;
  for (const name of sendFormEntries) {
    const entry = typed[name];
    if (typeof entry === 'string' || typeof entry === 'number') entries[name] = entry;
  }
  return entries;
}

function withParams(pathname: string, search: unknown, names: string[]): PageAfterUnlock {
  const params = new URLSearchParams(typeof search === 'string' ? search : '');
  const kept = new URLSearchParams([...params].filter(([name]) => names.includes(name)));
  const text = kept.toString();
  return text === '' ? { pathname } : { pathname, search: `?${text}` };
}

const bitcoinForm = RouteUrls.SendCryptoAssetForm.replace(':symbol', 'btc');

/** The form a review or the page of the fees was made from. */
function sendForm(given: unknown): PageAfterUnlock {
  const { values, isSendingMax } = isRecord(given) ? given : {};
  const entries = { ...typedEntries(values), isSendingMax: isSendingMax === true };
  return { pathname: bitcoinForm, state: entries };
}

/** The account and the network a send was begun with, as `useMadeFor` names them. */
function madeForEntry(given: unknown) {
  if (!isRecord(given)) return {};
  const { accountId, networkId } = given;
  if (typeof accountId !== 'string' || typeof networkId !== 'string') return {};
  return { madeFor: { accountId, networkId } };
}

function sendPage(pathname: string, given: unknown): PageAfterUnlock | null {
  const state = isRecord(given) ? given : {};
  const isSendingMax = state.isSendingMax === true;
  const values = typedEntries(state.values);
  if (matchPath(RouteUrls.SendBtcChooseFee, pathname))
    // Without a recipient and an amount there is nothing to find a fee for.
    return values.recipient && values.amount
      ? { pathname, state: { values, isSendingMax, ...madeForEntry(state.madeFor) } }
      : sendForm(state);
  if (matchPath(RouteUrls.SendBtcDisabled, pathname)) return { pathname };
  const form = pathname.replace(`/${RouteUrls.SendCryptoAssetFormRecipientAccounts}`, '');
  if (matchPath(bitcoinForm, form))
    return { pathname: form, state: { ...typedEntries(state), isSendingMax } };
  if (isAnyOf([RouteUrls.SendCryptoAssetForm, RouteUrls.SendSip10Form], form))
    return { pathname: form, state: typedEntries(state) };
  return null;
}

/** An address or a token, with the path of the page it was opened from. */
function overlay(pathname: string, state: unknown): PageAfterUnlock | null {
  if (!isAnyOf([`/${RouteUrls.Receive}/*`, RouteUrls.TokenDetails], pathname)) return null;
  const behind = isRecord(state) ? state.backgroundLocation : null;
  const path = isRecord(behind) ? behind.pathname : null;
  if (typeof path !== 'string' || !isAnyOf(pagesOfApp, path)) return { pathname };
  return { pathname, state: { backgroundLocation: { pathname: path } } };
}

/** A txid, or a hash as `shownWallet` makes it; anything else is none. */
function hashOnly(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value) ? value : '';
}

/**
 * The result of a send that a person needs after the password: an unknown one, since who does
 * not read it sends again, and one that nobody has seen yet. The page has its own words.
 */
function resultEntries(state: unknown): Entries | null {
  if (!isRecord(state)) return null;
  const txid = hashOnly(state.txid);
  // Without a hash the page says that the wallet may be on another account or network.
  const told = { of: hashOnly(state.of), ...(txid ? { txid } : {}) };
  if (state.isOutcomeUnknown === true) return { isOutcomeUnknown: true, ...told };
  if (state.late === 'sent' || state.late === 'failed') return { late: state.late, ...told };
  return null;
}

/**
 * Whether the result of another send waits behind the password page. `entry` is the one of the
 * history that is open, where the router keeps the state of its page: the page of the send, which
 * asks, is gone. Between two pages the result is the state of that entry itself.
 */
export function isOtherResultWaiting(entry: unknown, txid?: string) {
  const state = isRecord(entry) ? entry.usr : null;
  const from = isRecord(state) ? state.from : null;
  const waiting = resultEntries(state) ?? resultEntries(isRecord(from) ? from.state : null);
  return waiting !== null && (!txid || waiting.txid !== txid);
}

/** The page to open after the unlock, with the entries it may have. */
export function pageAfterUnlock(page: unknown): PageAfterUnlock {
  if (!isRecord(page) || typeof page.pathname !== 'string') return home;
  const { pathname, search, state } = page;
  const result = isAnyOf(pagesWithOutcome, pathname) ? resultEntries(state) : null;
  if (result) return { pathname, state: result };
  if (isAnyOf(addressesOfRequests, pathname)) return withParams(pathname, search, requestParams);
  // Ahead of the confirmations of any other coin, which open the home page.
  if (matchPath(RouteUrls.SendBtcConfirmation, pathname)) return sendForm(state);
  if (!isAnyOf(pagesOfApp, pathname) || isAnyOf(pagesLeftForHome, pathname)) return home;
  if (stepsLeftForHome.includes(pathname.split('/').at(-1) ?? '')) return home;

  if (pathname in formOfConfirmation) {
    const asked = withParams(pathname, search, [agentRequestParam]);
    return asked.search ? asked : { pathname: formOfConfirmation[pathname] };
  }
  return sendPage(pathname, state) ?? overlay(pathname, state) ?? { pathname };
}

/** Whether a person typed something of it. */
function hasEntries({ state }: PageAfterUnlock) {
  return state !== undefined && !('backgroundLocation' in state) && !('of' in state);
}

/** The same as long as the wallet, its account and the network are. */
export function shownWallet(state: RootState) {
  const { fingerprint, accountIndex } = selectCurrentAccount(state);
  const { id } = selectCurrentNetwork(state);
  const shown = JSON.stringify([walletIdOf(state), fingerprint, accountIndex, id]);
  return bytesToHex(sha256(utf8ToBytes(shown)));
}

/** The router state the password page is opened with. */
export function stateForUnlock(page: unknown, state: RootState) {
  const from = pageAfterUnlock(page);
  return hasEntries(from) ? { from, of: shownWallet(state) } : { from };
}

/**
 * What the password page opens. Entries come back only in the wallet, the account and the
 * network they were typed in; in another one the home page opens.
 */
export function pageFromUnlockState(routerState: unknown, state: RootState): PageAfterUnlock {
  if (!isRecord(routerState)) return home;
  const page = pageAfterUnlock(routerState.from);
  return hasEntries(page) && routerState.of !== shownWallet(state) ? home : page;
}
