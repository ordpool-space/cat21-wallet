import { bytesToHex } from '@stacks/common';
import { z } from 'zod';

/* HACK -- Cat21: no account descriptor in the answer (see useGetDescriptors below).
import { ecdsaPublicKeyToSchnorr, encodeExtendedPublicKeyForNetwork } from '@leather.io/bitcoin';
*/
import { ecdsaPublicKeyToSchnorr } from '@leather.io/bitcoin';
import { keyOriginToDerivationPath } from '@leather.io/crypto';
import {
  type BtcAddress,
  // HACK -- Cat21: for an account without a bitcoin address.
  RpcErrorCode,
  // HACK -- Cat21: no Stacks address (see below).
  // type StxAddress,
  createRequestEncoder,
  createRpcErrorResponse,
  createRpcSuccessResponse,
  getAddresses,
  stxGetAddresses,
} from '@leather.io/rpc';

import { logger } from '@shared/logger';
/* HACK -- Cat21: answers only the requesting document (documentId; 2fd3af365: frameId). Upstream
 * a6460b4d answers with `chrome.tabs.sendMessage(tabId, ...)`, which reaches every frame. */
import { sendMessageToOriginatingFrame } from '@shared/messaging/send-message-to-originating-frame';
import { analytics } from '@shared/utils/analytics';

// HACK -- Cat21: see `saveConnection`.
import { askToConnectSite } from '@app/common/ask-worker';
import { focusTabAndWindow } from '@app/common/focus-tab';
import { useRpcRequestParams } from '@app/common/hooks/use-rpc-request-params';
import { initialSearchParams } from '@app/common/initial-search-params';
/* HACK -- Cat21: no account descriptor (see useGetDescriptors below).
import {
  useCurrentAccountNativeSegwitPayer,
  useCurrentNativeSegwitAccount,
} from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import {
  useCurrentAccountTaprootPayer,
  useCurrentTaprootAccount,
} from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';
*/
// HACK -- Cat21: see `saveConnection`.
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useCurrentAccountNativeSegwitPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useCurrentAccountTaprootPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';

// HACK -- Cat21: no Stacks address (see below).
// import { useCurrentStacksAccount } from '@app/store/accounts/blockchain/stacks/stacks-account.hooks';

/* HACK -- Cat21: no account descriptor (see useGetDescriptors below).
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';
*/

// We reuse this flow for both of these requests, so here we make a union of two
// possible requests
const getAddressesRequests = z.union([getAddresses.request, stxGetAddresses.request]);
const { decode } = createRequestEncoder(getAddressesRequests);

function useGetAddressesParams() {
  const { documentId, tabId, origin } = useRpcRequestParams();
  const request = initialSearchParams.get('rpcRequest');
  if (!request) throw new Error('Missing rpcRequest');
  return { documentId, tabId, origin, request: decode(request) };
}

/* HACK -- Cat21: no xpub leaves the wallet. A descriptor carries the account's
   extended public key, from which a site derives every address of the account
   and follows its whole history; no site the wallet serves reads it. The
   answer keeps each address, public key and derivation path, which a PSBT
   needs, and sends the descriptor empty (WBIP003: the user SHOULD control
   whether keys leave the wallet; deliberate deviation in
   INTEGRATION-ORDPOOL-SDK.md).
function useGetDescriptors() {
  const nativeSegwitAccount = useCurrentNativeSegwitAccount();
  const taprootAccount = useCurrentTaprootAccount();
  const network = useCurrentNetwork();
  const bitcoinNetworkMode = network.chain.bitcoin.mode;
  const wpkhXpub = nativeSegwitAccount?.xpub;
  const trXpub = taprootAccount?.xpub;
  return {
    nativeSegwitDescriptor: wpkhXpub
      ? `wpkh(${encodeExtendedPublicKeyForNetwork(wpkhXpub, bitcoinNetworkMode)})`
      : null,
    taprootDescriptor: trXpub
      ? `tr(${encodeExtendedPublicKeyForNetwork(trXpub, bitcoinNetworkMode)})`
      : null,
  };
}
*/

/* HACK -- Cat21: a Ledger wallet can hold Stacks keys only. */
const noBitcoinAddress = 'This account has no bitcoin address.';

export function useGetAddresses() {
  const account = useCurrentAccountId();
  const { documentId, tabId, origin, request } = useGetAddressesParams();
  const createNativeSegwitPayer = useCurrentAccountNativeSegwitPayer();
  const createTaprootPayer = useCurrentAccountTaprootPayer();
  // HACK -- Cat21: no Stacks address (see below).
  // const stacksAccount = useCurrentStacksAccount();
  /* HACK -- Cat21: no account descriptor (see useGetDescriptors above).
  const { nativeSegwitDescriptor, taprootDescriptor } = useGetDescriptors();
  */

  function focusInitiatingTab() {
    analytics.track('user_clicked_requested_by_link', { endpoint: request.method });
    focusTabAndWindow(tabId);
  }

  // HACK -- Cat21: a site gets an error for an account without a bitcoin address, no empty list.
  const notConnectable = createNativeSegwitPayer || createTaprootPayer ? null : noBitcoinAddress;

  return {
    origin,
    focusInitiatingTab,
    notConnectable,
    async onUserDenies() {
      if (notConnectable === null || !tabId) return;
      await sendMessageToOriginatingFrame(
        { documentId, tabId },
        createRpcErrorResponse(request.method, {
          id: request.id,
          error: { code: RpcErrorCode.SERVER_ERROR, message: notConnectable },
        })
      );
    },
    /* HACK -- Cat21: the site gets its addresses only after this. Upstream notes the site in
       the state of the window as it sends them. */
    async saveConnection() {
      if (!origin) throw new Error('The request names no site');
      const { fingerprint, accountIndex } = account;
      await askToConnectSite({ origin, fingerprint, accountIndex });
    },
    onUserApproveGetAddresses() {
      if (!tabId || !origin) {
        logger.error('Cannot give app accounts: missing tabId, origin');
        return;
      }

      analytics.track('user_approved_get_addresses', { origin });

      const keysToIncludeInResponse = [];

      if (createNativeSegwitPayer) {
        const nativeSegwitSigner = createNativeSegwitPayer({
          changeIndex: 0,
          addressIndex: 0,
        });

        const nativeSegwitAddressResponse: BtcAddress = {
          symbol: 'BTC',
          type: 'p2wpkh',
          address: nativeSegwitSigner.address,
          publicKey: bytesToHex(nativeSegwitSigner.publicKey),
          derivationPath: keyOriginToDerivationPath(nativeSegwitSigner.keyOrigin),
          /* HACK -- Cat21: no account descriptor (see useGetDescriptors above).
          descriptor: nativeSegwitDescriptor ?? '',
          */
          descriptor: '',
        };

        keysToIncludeInResponse.push(nativeSegwitAddressResponse);
      }

      if (createTaprootPayer) {
        const taprootPayer = createTaprootPayer({ changeIndex: 0, addressIndex: 0 });
        const taprootAddressResponse: BtcAddress = {
          symbol: 'BTC',
          type: 'p2tr',
          address: taprootPayer.address,
          publicKey: bytesToHex(taprootPayer.publicKey),
          tweakedPublicKey: bytesToHex(ecdsaPublicKeyToSchnorr(taprootPayer.publicKey)),
          derivationPath: keyOriginToDerivationPath(taprootPayer.keyOrigin),
          /* HACK -- Cat21: no account descriptor (see useGetDescriptors above).
          descriptor: taprootDescriptor ?? '',
          */
          descriptor: '',
        };
        keysToIncludeInResponse.push(taprootAddressResponse);
      }

      /* HACK -- Cat21: a site gets the bitcoin addresses the window shows, and
         no Stacks address or key. Upstream:
      if (stacksAccount) {
        const stacksAddressResponse = {
          symbol: 'STX',
          address: stacksAccount.address,
          publicKey: stacksAccount.stxPublicKey,
        } satisfies StxAddress;

        keysToIncludeInResponse.push(stacksAddressResponse);
      }
      */

      void sendMessageToOriginatingFrame(
        { documentId, tabId },
        createRpcSuccessResponse(request.method, {
          id: request.id,
          result: { addresses: keysToIncludeInResponse },
        })
      );
    },
  };
}
