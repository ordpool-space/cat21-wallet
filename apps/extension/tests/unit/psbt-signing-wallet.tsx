import type { ComponentProps, ReactNode } from 'react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';

import { bytesToHex } from '@noble/hashes/utils';
import { configureStore } from '@reduxjs/toolkit';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import {
  type BtcSignerNetwork,
  getBtcSignerLibNetworkConfigByMode,
  getNativeSegwitPaymentFromAddressIndex,
  getTaprootPaymentFromAddressIndex,
} from '@leather.io/bitcoin';
import type { BitcoinNetworkModes } from '@leather.io/models';

import { UNLOCK_ID_KEY } from '@shared/storage/unlocked-key';
import { encodeText } from '@shared/utils/text-encoding';

import { keepUnlockId } from '@app/store/unlock-id';

import { type EsploraOutput, isListed, listTransaction, sentTransaction } from './esplora-tx-fetch';
import { thisUnlock } from './request-window';

/**
 * A signed-in wallet for the specs that run a site's PSBT request through the
 * real signer: the test account's key in a store of the shape the selectors
 * read, its addresses, and coins of its own and of others.
 */

const mnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const root = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic));
export const fingerprint = root.fingerprint.toString(16).padStart(8, '0');

function requireKey(key: HDKey) {
  if (!key.privateKey || !key.publicKey) throw new Error('The test key is not complete');
  return { privateKey: key.privateKey, publicKey: key.publicKey, node: key };
}

export const segwitAccount = root.derive("m/84'/0'/0'");
export const taprootAccount = root.derive("m/86'/0'/0'");
/** The account's payment key (0/0). */
export const segwitKey = requireKey(segwitAccount.deriveChild(0).deriveChild(0));
/** The account's ordinals key (0/0). */
export const taprootKey = requireKey(taprootAccount.deriveChild(0).deriveChild(0));
/** The payment and the ordinals key (0/0) of the wallet's second account. */
export const secondAccountKeys = {
  segwit: requireKey(root.derive("m/84'/0'/1'").deriveChild(0).deriveChild(0)),
  taproot: requireKey(root.derive("m/86'/0'/1'").deriveChild(0).deriveChild(0)),
};
/** Somebody else's key. */
export const foreignKey = requireKey(HDKey.fromMasterSeed(new Uint8Array(32).fill(7)));

export function segwitPayment(mode: BitcoinNetworkModes = 'mainnet') {
  return getNativeSegwitPaymentFromAddressIndex(segwitKey.node, mode);
}

export function taprootPayment(mode: BitcoinNetworkModes = 'mainnet') {
  return getTaprootPaymentFromAddressIndex(taprootKey.node, mode);
}

export function networkOf(mode: BitcoinNetworkModes): BtcSignerNetwork {
  return getBtcSignerLibNetworkConfigByMode(mode);
}

interface WalletStateArgs {
  type?: 'software' | 'ledger';
  networkId?: string;
  /** What a Ledger keeps: its bitcoin keys, or its Stacks key alone. */
  ledgerKeys?: 'bitcoin' | 'stacks';
}

/** The descriptors a Ledger wallet keeps in the store in place of a key. */
function ledgerKeychains(chain: 'bitcoin' | 'stacks') {
  if (chain === 'stacks') {
    const id = `${fingerprint}/44'/5757'/0'/0/0`;
    const publicKey = requireKey(root.derive("m/44'/5757'/0'/0/0")).publicKey;
    const descriptor = `[${id}]${bytesToHex(publicKey)}`;
    return { ids: [descriptor], entities: { [descriptor]: { chain, descriptor } } };
  }
  const descriptors = [
    `[${fingerprint}/84'/0'/0']${segwitAccount.publicExtendedKey}`,
    `[${fingerprint}/86'/0'/0']${taprootAccount.publicExtendedKey}`,
  ];
  return {
    ids: descriptors,
    entities: Object.fromEntries(
      descriptors.map(descriptor => [descriptor, { chain: 'bitcoin', descriptor }])
    ),
  };
}

/** Dispatched to the store below, it makes the second account the current one. */
export const switchToSecondAccount = { type: 'test/switch-to-second-account' };
/** The same for another network, and for the account and the network it started with. */
export const switchToTestnet4 = { type: 'test/switch-to-testnet4' };
export const switchBack = { type: 'test/switch-back' };

export function walletStore({
  type = 'software',
  networkId = 'mainnet',
  ledgerKeys = 'bitcoin',
}: WalletStateArgs = {}) {
  const state = {
    active: { account: { fingerprint, accountIndex: 0 } },
    chains: {
      stx: { [fingerprint]: { highestAccountIndex: 1, currentAccountStacksDescriptor: '' } },
    },
    inMemoryKeys: { keys: type === 'ledger' ? {} : { [fingerprint]: encodeText(mnemonic) } },
    keychains: type === 'ledger' ? ledgerKeychains(ledgerKeys) : { ids: [], entities: {} },
    networks: { ids: [], entities: {}, currentNetworkId: networkId },
    softwareKeys: { ids: [fingerprint], entities: { [fingerprint]: { id: fingerprint } } },
    ui: { hasSwitched: false },
    wallets: {
      ids: [fingerprint],
      entities: { [fingerprint]: { fingerprint, type, name: 'Test', createdOn: null } },
    },
  };
  const second = { ...state, active: { account: { fingerprint, accountIndex: 1 } } };
  const onTestnet4 = { ...state, networks: { ...state.networks, currentNetworkId: 'testnet4' } };
  const states = new Map([
    [switchToSecondAccount.type, second],
    [switchToTestnet4.type, onTestnet4],
    [switchBack.type, state],
  ]);
  return configureStore({
    reducer: (current: typeof state = state, { type: action }: { type: string }) =>
      states.get(action) ?? current,
  });
}

interface WalletWrapperArgs extends WalletStateArgs {
  initialEntries?: ComponentProps<typeof MemoryRouter>['initialEntries'];
}

/** The store of the window that was opened last. */
let shown: ReturnType<typeof walletStore> | null = null;
/**
 * The stored state follows that store: its account and its network, which are read again
 * before a signature. It holds no wallet, as the storage of these specs is opened without one.
 */
const { local } = chrome.storage;
const { get } = local;
local.get = (...parts: unknown[]) => {
  // A spec that takes only the keys of this wallet keeps the storage it has.
  if (shown === null) return Reflect.apply(get, local, parts);
  if (!parts.flat().includes('persist:root')) return Promise.resolve({});
  const { active, networks } = shown.getState();
  return Promise.resolve({ 'persist:root': { active, networks } });
};

/**
 * The session of the browser says that the wallet is still in the unlock of the window. A spec
 * with a browser of its own keeps the session of that.
 */
if (!('session' in chrome.storage))
  Object.assign(chrome.storage, {
    session: { get: () => Promise.resolve({ [UNLOCK_ID_KEY]: thisUnlock }) },
  });

export function walletWrapper({ initialEntries, ...args }: WalletWrapperArgs = {}) {
  const store = walletStore(args);
  shown = store;
  keepUnlockId(thisUnlock);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <Provider store={store}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>
        </QueryClientProvider>
      </Provider>
    );
  };
}

interface Output {
  script: Uint8Array;
  amount: bigint;
}
/** What `psbtOf` pays when a spec names nothing: an output of somebody else. */
const foreignOutput: Output = { script: btc.p2wpkh(foreignKey.publicKey).script, amount: 1_000n };

type Input = Parameters<btc.Transaction['addInput']>[0];

/**
 * The inputs with the txids of transactions that have their coins. Inputs under
 * one name, 64 hex digits, spend one transaction; the answer a spec gives for
 * that name is the answer for it. An input that carries its transaction, or
 * whose txid is one already, stays as it is.
 */
export function coinsSent(inputs: Input[]): Input[] {
  const outputs = new Map<string, EsploraOutput[]>();
  for (const { index, nonWitnessUtxo, txid, witnessUtxo } of inputs) {
    if (nonWitnessUtxo instanceof Uint8Array) listTransaction(nonWitnessUtxo);
    else if (typeof txid === 'string' && index !== undefined && witnessUtxo && !isListed(txid)) {
      const coins = outputs.get(txid) ?? [];
      coins[index] = {
        scriptpubkey: bytesToHex(witnessUtxo.script),
        value: Number(witnessUtxo.amount),
      };
      outputs.set(txid, coins);
    }
  }
  const txids = new Map([...outputs].map(([name, coins]) => [name, sentTransaction(name, coins)]));
  return inputs.map(input => {
    const txid = typeof input.txid === 'string' ? txids.get(input.txid) : undefined;
    return txid === undefined || input.nonWitnessUtxo ? input : { ...input, txid };
  });
}

/** A PSBT over the given inputs, their coins sent, and outputs. */
export function psbtOf(inputs: Input[], outputs: Output[] = [foreignOutput]) {
  const tx = new btc.Transaction({
    allowUnknownInputs: true,
    allowUnknownOutputs: true,
    disableScriptCheck: true,
  });
  for (const input of coinsSent(inputs)) tx.addInput(input);
  // The sighash types of the inputs say nothing yet: nobody signed.
  for (const output of outputs) tx.addOutput(output, true);
  return tx;
}
