import { useCallback, useEffect } from 'react';
import { useStore } from 'react-redux';

import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';

import {
  ecdsaPublicKeyToSchnorr,
  getBtcSignerLibNetworkConfigByMode,
  inferPaymentTypeFromPath,
  initializeBitcoinAccountKeychainFromDescriptor,
} from '@leather.io/bitcoin';
import type { BitcoinNetworkModes } from '@leather.io/models';
import { getAddressScanService } from '@leather.io/services';

import { deriveOwnAddresses } from '@app/features/dialogs/transaction-action-dialog/hooks/own-addresses';
import type { RootState } from '@app/store';
import { accountDescriptor } from '@app/store/accounts/blockchain/bitcoin/account-descriptor';
import { selectCurrentNetworkBitcoinAccountLookup } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
import { selectStacksChain } from '@app/store/chains/stx-chain.selectors';
import { selectBitcoinKeychains } from '@app/store/keychains/keychain.selectors';
import { selectCurrentAccount } from '@app/store/software-keys/software-key.selectors';
import { selectWalletEntities } from '@app/store/wallets/wallet.selectors';

import type { OwnPublicKeys } from '../psbt-signing-plan';
import type { WalletAddresses } from '../psbt-signing.types';
import { addressesFailed, addressesInTime } from './addresses-in-time';
import { useOwnPublicKeys } from './use-own-public-keys';
import { useSigningNetwork } from './use-signing-network';

const paymentTypes = ['p2wpkh', 'p2tr'] as const;

/** The account keys of every wallet in the store, a Ledger one's as they are kept there. */
function accountKeysOf(state: RootState, mode: BitcoinNetworkModes) {
  const keysOf = selectCurrentNetworkBitcoinAccountLookup(state);
  const current = selectCurrentAccount(state);
  const software = Object.values(selectWalletEntities(state)).flatMap(wallet => {
    if (wallet?.type !== 'software') return [];
    const { fingerprint } = wallet;
    const last = selectStacksChain(state)[fingerprint]?.highestAccountIndex ?? 0;
    return Array.from({ length: last + 1 }, (_, accountIndex) => ({ fingerprint, accountIndex }));
  });
  return [
    ...[...(current ? [current] : []), ...software].flatMap(({ accountIndex, fingerprint }) =>
      paymentTypes.flatMap(paymentType => {
        const account = keysOf(fingerprint)({ paymentType, accountIndex });
        return account ? [{ paymentType, keychain: account.keychain }] : [];
      })
    ),
    ...selectBitcoinKeychains(state).flatMap(({ descriptor }) => {
      const { keychain, keyOrigin } = initializeBitcoinAccountKeychainFromDescriptor(descriptor);
      const paymentType = inferPaymentTypeFromPath(keyOrigin);
      const isOfNetwork = keyOrigin.split('/')[2] === (mode === 'mainnet' ? "0'" : "1'");
      return isOfNetwork && (paymentType === 'p2wpkh' || paymentType === 'p2tr')
        ? [{ paymentType, keychain }]
        : [];
    }),
  ];
}

interface OwnAddressesArgs {
  accounts: ReturnType<typeof accountKeysOf>;
  current: OwnPublicKeys;
  mode: BitcoinNetworkModes;
  highestUsedIndices(descriptor: string): { receive: number; change: number };
}

async function workOut(args: OwnAddressesArgs): Promise<WalletAddresses> {
  const { accounts, current, mode, highestUsedIndices } = args;
  const network = getBtcSignerLibNetworkConfigByMode(mode);
  const own = await deriveOwnAddresses({
    descriptors: descriptorsOf(accounts),
    network: mode,
    highestUsedIndices,
  });
  const keys = [
    current.segwit,
    current.taproot,
    ...accounts.map(({ keychain }) => keychain.deriveChild(0).deriveChild(0).publicKey),
  ].map(publicKey => {
    if (!publicKey) throw new Error('The key of an account is not complete.');
    return publicKey;
  });
  for (const publicKey of keys) {
    const payments = [
      btc.p2wpkh(publicKey, network),
      btc.p2sh(btc.p2wpkh(publicKey, network), network),
      btc.p2pkh(publicKey, network),
      btc.p2tr(ecdsaPublicKeyToSchnorr(publicKey), undefined, network),
    ];
    for (const { address } of payments) if (address) own.add(address);
  }
  const home = [
    btc.p2wpkh(current.segwit, network).address,
    btc.p2tr(ecdsaPublicKeyToSchnorr(current.taproot), undefined, network).address,
  ].flatMap(address => address ?? []);
  return { own, keys, home };
}

function descriptorsOf(accounts: OwnAddressesArgs['accounts']): string[] {
  return [
    ...new Set(
      accounts.map(({ paymentType, keychain }) => accountDescriptor(paymentType, keychain))
    ),
  ];
}

/** The list worked out last, in memory only, and everything it was worked out from. */
let latest: { from: string; addresses: Promise<WalletAddresses> } | null = null;

/** The list for these keys, worked out once for as long as they stay the same. */
function addressesOf(args: OwnAddressesArgs): Promise<WalletAddresses> {
  const { accounts, current, mode, highestUsedIndices } = args;
  const from = JSON.stringify([
    mode,
    bytesToHex(current.segwit),
    bytesToHex(current.taproot),
    descriptorsOf(accounts).map(descriptor => [descriptor, highestUsedIndices(descriptor)]),
  ]);
  if (latest?.from === from) return latest.addresses;
  const addresses = addressesInTime(workOut(args));
  latest = { from, addresses };
  addresses.catch(() => {
    if (latest?.addresses === addresses) latest = null;
  });
  return addresses;
}

/**
 * Our addresses and keys for the check of the finished signatures: worked out
 * from the keys in the store, not taken from the dialog, and without a request
 * to a server. The work starts with the window; the call reads the store again,
 * so other accounts or keys start it anew. The dialog lists the accounts its own
 * way (`useWalletAddresses`), so an account missing in one of the two shows as a
 * difference. Both share `deriveOwnAddresses` for the addresses after the first.
 */
export function useCheckAddresses(): () => Promise<WalletAddresses> {
  const store = useStore<RootState>();
  const { segwit, taproot } = useOwnPublicKeys();
  const { mode } = useSigningNetwork();

  const read = useCallback(async () => {
    const scans = getAddressScanService();
    return addressesOf({
      accounts: accountKeysOf(store.getState(), mode),
      current: { segwit, taproot },
      mode,
      highestUsedIndices: descriptor => scans.highestUsedIndices(descriptor),
    });
  }, [mode, segwit, store, taproot]);

  useEffect(() => {
    // An error comes back when the signer asks, and refuses the request there.
    void read().catch(() => undefined);
  }, [read]);

  return useCallback(async () => {
    try {
      return await read();
    } catch {
      throw new Error(addressesFailed);
    }
  }, [read]);
}
