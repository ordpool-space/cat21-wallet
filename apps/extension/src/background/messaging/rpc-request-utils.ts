import type { To } from 'react-router';

import { z } from 'zod';

import {
  RpcErrorCode,
  type RpcMethodNames,
  type RpcRequests,
  createRpcErrorResponse,
} from '@leather.io/rpc';
import { isUndefined } from '@leather.io/utils';

import { InternalMethods } from '@shared/message-types';
import { sendMessage } from '@shared/messages';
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

import { trackRpcRequestError } from './rpc-helpers';

/* HACK -- Cat21: answers only the requesting frame (upstream 2fd3af365, frameId). Every answer
 * goes through `getOriginatingFrameFromPort`, so the tab id alone is module-private.
 * Original: `export function getTabIdFromPort(port: chrome.runtime.Port) {` */
function getTabIdFromPort(port: chrome.runtime.Port) {
  return port.sender?.tab?.id ?? 0;
}

function getFrameIdFromPort(port: chrome.runtime.Port) {
  return port.sender?.frameId ?? 0;
}

export function getOriginatingFrameFromPort(port: chrome.runtime.Port): OriginatingFrame {
  return { frameId: getFrameIdFromPort(port), tabId: getTabIdFromPort(port) };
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
  frameId: number;
  response: any;
}
/* HACK -- Cat21: answers only the requesting frame (upstream 2fd3af365, frameId). Original:
 * `export function listenForPopupClose({ id, tabId, response }: ListenForPopupCloseArgs) {`
 * `void chrome.tabs.sendMessage(tabId, responseMessage);` */
export function listenForPopupClose({ frameId, id, tabId, response }: ListenForPopupCloseArgs) {
  chrome.windows.onRemoved.addListener(winId => {
    if (winId !== id || !tabId) return;
    const responseMessage = response;
    void sendMessageToOriginatingFrame({ frameId, tabId }, responseMessage);
  });
}

interface SendErrorResponseOnUserPopupCloseArgs {
  tabId?: number;
  frameId: number;
  id: number;
  request: RpcRequests;
  message?: string;
}
export function sendErrorResponseOnUserPopupClose({
  frameId,
  tabId,
  id,
  message,
  request,
}: SendErrorResponseOnUserPopupCloseArgs) {
  listenForPopupClose({
    frameId,
    tabId,
    id,
    response: createRpcErrorResponse(request.method, {
      id: request.id,
      error: {
        code: RpcErrorCode.USER_REJECTION,
        message: message ?? RpcErrorMessage.UserRejectedOperation,
      },
    }),
  });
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
  const frameId = getFrameIdFromPort(port);
  urlParams.set('origin', origin ?? '');
  urlParams.set('frameId', frameId.toString());
  urlParams.set('tabId', tabId.toString());
  otherParams.forEach(([key, value]) => urlParams.append(key, value));
  return { urlParams, origin, frameId, tabId };
}

export async function createConnectingAppSearchParamsWithLastKnownAccount(
  port: chrome.runtime.Port,
  otherParams: RequestParams = []
) {
  const { urlParams, origin, frameId, tabId } = createConnectingAppMetadataSearchParams(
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
  return { urlParams, origin, frameId, tabId };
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
