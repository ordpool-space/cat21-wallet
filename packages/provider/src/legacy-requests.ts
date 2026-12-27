import { StacksProvider } from '@stacks/connect';

import type { Platform } from './types';

interface ExtensionResponse {
  source: 'blockstack-extension';
  method: string;
  [key: string]: any;
}

async function callAndReceive(methodName: 'getURL', opts: any = {}): Promise<ExtensionResponse> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      reject('Unable to get response from Blockstack extension');
    }, 1000);
    function waitForResponse(event: MessageEvent) {
      if (
        event.data.source === 'blockstack-extension' &&
        event.data.method === `${methodName}Response`
      ) {
        clearTimeout(timeout);
        window.removeEventListener('message', waitForResponse);
        resolve(event.data);
      }
    }
    window.addEventListener('message', waitForResponse);
    window.postMessage(
      {
        method: methodName,
        source: 'blockstack-app',
        ...opts,
      },
      window.location.origin
    );
  });
}

type LegacyRequests = Omit<StacksProvider, 'request' | 'getProductInfo' | 'profileUpdateRequest'>;

function placeholderLegacyRequests(): LegacyRequests {
  return {
    getURL: () => {
      // TODO: deprecated
      throw new Error('This function i deprecated');
    },
    structuredDataSignatureRequest: () => {
      // TODO: deprecated
      throw new Error('This function is deprecated');
    },

    signatureRequest: () => {
      // TODO: deprecated
      throw new Error('This function is deprecated');
    },

    authenticationRequest: () => {
      // TODO: deprecated
      throw new Error('This function is deprecated');
    },

    transactionRequest: () => {
      // TODO: deprecated
      throw new Error('This function is deprecated');
    },
    psbtRequest: () => {
      // TODO: deprecated
      throw new Error('This function is deprecated');
    },
  };
}

/* HACK -- Cat21: the methods of the Stacks provider reject at once and ask nobody. Upstream each
 * one fires its DOM event and waits for the answer of a window. */
function notSupported() {
  return Promise.reject(new Error('This method is not supported. Use request() instead.'));
}
export const unsupportedRequests = {
  structuredDataSignatureRequest: notSupported,
  signatureRequest: notSupported,
  authenticationRequest: notSupported,
  transactionRequest: notSupported,
  psbtRequest: notSupported,
};

function legacyRequests(): LegacyRequests {
  return {
    ...unsupportedRequests,
    getURL: async () => {
      const { url } = await callAndReceive('getURL');
      return url;
    },
  };
}

export function getLegacyRequests(platform: Platform) {
  switch (platform) {
    case 'extension':
      return legacyRequests();
    case 'mobile':
    default:
      return placeholderLegacyRequests();
  }
}
