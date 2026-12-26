import type { To } from 'react-router';

import { z } from 'zod';

import {
  RpcErrorCode,
  type RpcMethodNames,
  type RpcRequests,
  createRpcErrorResponse,
} from '@leather.io/rpc';
import { isUndefined } from '@leather.io/utils';

import { logger } from '@shared/logger';
import { InternalMethods } from '@shared/message-types';
import { sendMessage } from '@shared/messages';
import {
  forgetRequest,
  keepRequest,
  requestKeyParam,
  withRequest,
} from '@shared/messaging/answer-on-window-close';
import {
  type OriginatingFrame,
  sendMessageToOriginatingFrame,
} from '@shared/messaging/send-message-to-originating-frame';
import { getPermissionsByOrigin } from '@shared/permissions/permission.helpers';
import { RouteUrls } from '@shared/route-urls';
import {
  RpcErrorMessage,
  getRpcParamErrorsFormatted,
  validateRpcParams,
} from '@shared/rpc/methods/validation.utils';
import { getHostnameFromUrl } from '@shared/utils/urls';

import { popup } from '@background/popup';

import { followWindowOfRequest, openHere } from './answer-closed-request';
import { trackRpcRequestError } from './rpc-helpers';

/* HACK -- Cat21: answers only the requesting document (documentId; upstream 2fd3af365 addresses
 * the frame by frameId). Every answer goes through `getOriginatingFrameFromPort`, so the tab id
 * alone is module-private.
 * Original: `export function getTabIdFromPort(port: chrome.runtime.Port) {` */
function getTabIdFromPort(port: chrome.runtime.Port) {
  return port.sender?.tab?.id ?? 0;
}

/* HACK -- Cat21: the gate of the content-script port listener (background.ts). A sender without a
 * documentId, a frameId or a tab names no frame that could be answered, so its request is dropped,
 * never answered to the top frame. frameId 0 is the top frame and counts as present. */
export function originatingFrameOf(
  sender: chrome.runtime.MessageSender | undefined
): OriginatingFrame | null {
  const documentId = sender?.documentId;
  const tabId = sender?.tab?.id;
  if (!documentId) return null;
  if (typeof sender?.frameId !== 'number') return null;
  if (!tabId) return null;
  return { documentId, tabId };
}

// Runs only after the content-script port listener's gate, which drops a sender without one.
export function getOriginatingFrameFromPort(port: chrome.runtime.Port): OriginatingFrame {
  const frame = originatingFrameOf(port.sender);
  if (!frame) throw new Error('Port sender has no documentId, frameId or tab id');
  return frame;
}

export function getOriginFromPort(port: chrome.runtime.Port) {
  if (port.sender?.url) return new URL(port.sender.url).origin;
  return port.sender?.origin;
}

export function getHostnameFromPort(port: chrome.runtime.Port) {
  const origin = getOriginFromPort(port);
  if (!origin) throw new Error('No URL found in port sender');
  return getHostnameFromUrl(origin);
}

//
// Playwright does not currently support Chrome extension popup testing:
// https://github.com/microsoft/playwright/issues/5593
/* HACK -- Cat21: the request opens in a window of its own, so the id the
   caller watches with chrome.windows.onRemoved is a window id and closing it
   answers USER_REJECTION, as the popup does. Upstream opens a tab, whose id
   onRemoved never reports:
async function openRequestInFullPage(path: string | To, urlParams: URLSearchParams) {
  return chrome.tabs.create({
    url: chrome.runtime.getURL(`index.html#${path}?${urlParams.toString()}`),
  });
}
*/
async function openRequestInFullPage(path: string | To, urlParams: URLSearchParams) {
  return chrome.windows.create({
    url: chrome.runtime.getURL(`index.html#${path}?${urlParams.toString()}`),
    type: 'normal',
  });
}

interface ListenForPopupCloseArgs {
  // ID that comes from newly created window
  id?: number;
  // TabID from requesting tab, to which request should be returned
  tabId?: number;
  documentId: string;
  response: any;
}
/* HACK -- Cat21: answers only the requesting document (documentId; upstream 2fd3af365 addresses
 * the frame by frameId). Original:
 * `export function listenForPopupClose({ id, tabId, response }: ListenForPopupCloseArgs) {`
 * `void chrome.tabs.sendMessage(tabId, responseMessage);` */
export function listenForPopupClose({ documentId, id, tabId, response }: ListenForPopupCloseArgs) {
  chrome.windows.onRemoved.addListener(winId => {
    if (winId !== id || !tabId) return;
    const responseMessage = response;
    void sendMessageToOriginatingFrame({ documentId, tabId }, responseMessage);
  });
}

interface SiteRequest {
  tabId?: number;
  documentId: string;
  /** Of the document; without it, an answer the document is not there for is dropped. */
  origin?: string;
  request: RpcRequests;
  message?: string;
}

function errorOf({ method, id }: RpcRequests, code: RpcErrorCode, message: string) {
  return createRpcErrorResponse(method, { id, error: { code, message } });
}

/** What a site hears when the window of its request closes without another answer. */
function rejectionOf({ request, message }: SiteRequest) {
  return {
    response: errorOf(
      request,
      RpcErrorCode.USER_REJECTION,
      message ?? RpcErrorMessage.UserRejectedOperation
    ),
    ifUnreadable: errorOf(
      request,
      RpcErrorCode.INTERNAL_ERROR,
      RpcErrorMessage.SendingOutcomeUnknown
    ),
  };
}

interface SendErrorResponseOnUserPopupCloseArgs extends SiteRequest {
  id: number;
}
export function sendErrorResponseOnUserPopupClose({
  id,
  ...siteRequest
}: SendErrorResponseOnUserPopupCloseArgs) {
  /* HACK -- Cat21: kept in the session storage, where `answerClosedRequests` finds it also
   * after a restart of the service worker. A listener stands in when it cannot be stored.
   * Upstream:
  listenForPopupClose({
    documentId,
    tabId,
    id,
    response: createRpcErrorResponse(request.method, { ... }),
  }); */
  const { documentId, origin, tabId } = siteRequest;
  if (!tabId) return;
  const key = crypto.randomUUID();
  const rejection = rejectionOf(siteRequest);
  keepRequest(key, { frame: { documentId, tabId }, origin, ...rejection, windowId: id })
    .then(() => followWindowOfRequest(key, id))
    .catch(error => {
      logger.error('The rejection of a closed request was not stored', error);
      listenForPopupClose({ documentId, tabId, id, response: rejection.response });
    });
}

interface OpenRequestArgs extends SiteRequest {
  path: RouteUrls;
  tabId: number;
  urlParams: URLSearchParams;
}
/**
 * HACK -- Cat21: opens the window of a site request and gives its id. When the
 * browser opens none, the site is told, and the result is `null`.
 */
export async function openRequestWindow({
  path,
  urlParams,
  documentId,
  tabId,
  request,
}: OpenRequestArgs): Promise<number | null> {
  try {
    const { id } = await triggerRequestPopupWindowOpen(path, urlParams);
    return id;
  } catch (error) {
    logger.error('The window of a request was not opened', error);
    sendMessageToOriginatingFrame(
      { documentId, tabId },
      errorOf(request, RpcErrorCode.INTERNAL_ERROR, RpcErrorMessage.WindowNotOpened)
    ).catch(e => logger.error('The site of a request cannot be reached', e));
    return null;
  }
}

/**
 * HACK -- Cat21: opens the window of a request that ends in a signature. The
 * request is kept before the window opens, so its page always finds it: a page
 * that finds none signs nothing. When it cannot be kept, the page opens and
 * says so, and a listener gives the rejection. Without a window it is removed.
 */
export async function openRequestToApprove({ path, urlParams, ...siteRequest }: OpenRequestArgs) {
  const { documentId, origin, tabId } = siteRequest;
  const key = crypto.randomUUID();
  urlParams.set(requestKeyParam, key);
  const rejection = rejectionOf(siteRequest);
  let isKept = true;
  openHere(key);
  try {
    await keepRequest(key, { frame: { documentId, tabId }, origin, ...rejection });
  } catch (error) {
    logger.error('The request was not stored', error);
    isKept = false;
  }
  const id = await openRequestWindow({ path, urlParams, ...siteRequest });
  if (id === null) {
    await withRequest(key, () => forgetRequest(key)).catch(error =>
      logger.error('A request without a window was not removed', error)
    );
    return;
  }
  if (isKept) await followWindowOfRequest(key, id);
  else listenForPopupClose({ documentId, tabId, id, response: rejection.response });
}

interface ListenForOriginTabCloseArgs {
  tabId?: number;
}
export function listenForOriginTabClose({ tabId }: ListenForOriginTabCloseArgs) {
  chrome.tabs.onRemoved.addListener(closedTabId => {
    if (tabId !== closedTabId) return;
    void sendMessage({ method: InternalMethods.OriginatingTabClosed, payload: { tabId } });
  });
}

export type RequestParams = [string, string][];

export function createConnectingAppMetadataSearchParams(
  port: chrome.runtime.Port,
  otherParams: RequestParams = []
) {
  const urlParams = new URLSearchParams();
  const origin = getOriginFromPort(port);
  const tabId = getTabIdFromPort(port);
  // HACK -- Cat21: the requesting document goes to the popup, so its answer reaches only it.
  const { documentId } = getOriginatingFrameFromPort(port);
  urlParams.set('origin', origin ?? '');
  urlParams.set('documentId', documentId);
  urlParams.set('tabId', tabId.toString());
  otherParams.forEach(([key, value]) => urlParams.append(key, value));
  return { urlParams, origin, documentId, tabId };
}

export async function createConnectingAppSearchParamsWithLastKnownAccount(
  port: chrome.runtime.Port,
  otherParams: RequestParams = []
) {
  const { urlParams, origin, documentId, tabId } = createConnectingAppMetadataSearchParams(
    port,
    otherParams
  );
  if (origin) {
    const appPermissions = await getPermissionsByOrigin(getHostnameFromPort(port));
    if (appPermissions) {
      // HACK -- Cat21: an account the request names stays; the last connected
      // one only fills in (upstream 0acc820215). Upstream:
      // urlParams.set('accountIndex', appPermissions.accountIndex.toString());
      if (!urlParams.has('accountIndex'))
        urlParams.set('accountIndex', appPermissions.accountIndex.toString());
      urlParams.set('fingerprint', appPermissions.fingerprint);
    }
  }
  return { urlParams, origin, documentId, tabId };
}

const IS_TEST_ENV = process.env.TEST_ENV === 'true';

export async function triggerRequestPopupWindowOpen(path: RouteUrls, urlParams: URLSearchParams) {
  if (IS_TEST_ENV) return openRequestInFullPage(path, urlParams);
  return popup({ url: `/popup.html#${path}?${urlParams.toString()}` });
}

type ValidationResult = 'success' | 'failure';

interface ValidateRequestParamsArgs {
  id: string;
  method: RpcMethodNames;
  params: unknown;
  port: chrome.runtime.Port;
  schema: z.Schema;
}
export function validateRequestParams({
  id,
  method,
  params,
  port,
  schema,
}: ValidateRequestParamsArgs): { status: ValidationResult } {
  if (isUndefined(params)) {
    void trackRpcRequestError({ endpoint: method, error: RpcErrorMessage.UndefinedParams });
    void sendMessageToOriginatingFrame(
      getOriginatingFrameFromPort(port),
      createRpcErrorResponse(method, {
        id,
        error: { code: RpcErrorCode.INVALID_REQUEST, message: RpcErrorMessage.UndefinedParams },
      })
    );
    return { status: 'failure' };
  }

  if (!validateRpcParams(params, schema)) {
    void trackRpcRequestError({ endpoint: method, error: RpcErrorMessage.InvalidParams });

    void sendMessageToOriginatingFrame(
      getOriginatingFrameFromPort(port),
      createRpcErrorResponse(method, {
        id,
        error: {
          code: RpcErrorCode.INVALID_PARAMS,
          message: getRpcParamErrorsFormatted(params, schema),
        },
      })
    );
    return { status: 'failure' };
  }
  return { status: 'success' };
}
