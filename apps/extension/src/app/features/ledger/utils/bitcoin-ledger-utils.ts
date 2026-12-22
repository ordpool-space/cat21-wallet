import Transport from '@ledgerhq/hw-transport-webusb';
import { Psbt } from 'bitcoinjs-lib';
import BitcoinApp, { DefaultWalletPolicy } from 'ledger-bitcoin';
import { PartialSignature } from 'ledger-bitcoin/build/main/lib/appClient';

import {
  makeNativeSegwitAccountDerivationPath,
  makeTaprootAccountDerivationPath,
} from '@leather.io/bitcoin';
import type { BitcoinNetworkModes } from '@leather.io/models';

import { LEDGER_APPS_MAP, promptOpenAppOnDevice } from './generic-ledger-utils';

/** @knipignore -- HACK Cat21: consumer file is knip-ignored, retain export for typecheck. */
export interface BitcoinLedgerAccountDetails {
  id: string;
  path: string;
  policy: string;
  fingerprint: string;
}

export function connectLedgerBitcoinApp(network: BitcoinNetworkModes) {
  return async function connectLedgerBitcoinAppImpl() {
    if (network === 'mainnet') {
      await promptOpenAppOnDevice(LEDGER_APPS_MAP.BITCOIN_MAINNET);
    } else if (network === 'testnet') {
      await promptOpenAppOnDevice(LEDGER_APPS_MAP.BITCOIN_TESTNET);
    }

    const transport = await Transport.create();
    return new BitcoinApp(transport);
  };
}

export interface BitcoinAppVersion extends Awaited<ReturnType<BitcoinApp['getAppAndVersion']>> {
  chain: 'bitcoin';
}

export async function getBitcoinAppVersion(app: BitcoinApp): Promise<BitcoinAppVersion> {
  const appVersion = await app.getAppAndVersion();
  return { chain: 'bitcoin' as const, ...appVersion };
}

/** @knipignore -- HACK Cat21: consumer file is knip-ignored, retain export for typecheck. */
export interface WalletPolicyDetails {
  fingerprint: string;
  network: BitcoinNetworkModes;
  xpub: string;
  accountIndex: number;
}

// Function that takes a derivation path generator fn and uses that to derive a
// wallet policy string from it
// E.g.[844b93a0/84'/0'/2']xpub6CQGqQ…gNfC21xp8r
function derivationPathToWalletPolicy(
  makePath: (network: BitcoinNetworkModes, accountIndex: number) => string
) {
  return ({ network, accountIndex, fingerprint, xpub }: WalletPolicyDetails) =>
    '[' + makePath(network, accountIndex).replace('m', fingerprint) + ']' + xpub;
}

export function createNativeSegwitDefaultWalletPolicy(policyDetails: WalletPolicyDetails) {
  return new DefaultWalletPolicy(
    'wpkh(@0/**)',
    derivationPathToWalletPolicy(makeNativeSegwitAccountDerivationPath)(policyDetails)
  );
}

export function createTaprootDefaultWalletPolicy(policyDetails: WalletPolicyDetails) {
  return new DefaultWalletPolicy(
    'tr(@0/**)',
    derivationPathToWalletPolicy(makeTaprootAccountDerivationPath)(policyDetails)
  );
}

export function addNativeSegwitSignaturesToPsbt(
  psbt: Psbt,
  signatures: [number, PartialSignature][]
) {
  signatures.forEach(([index, signature]) => psbt.updateInput(index, { partialSig: [signature] }));
}

export function addTaprootInputSignaturesToPsbt(
  psbt: Psbt,
  signatures: [number, PartialSignature][]
) {
  signatures.forEach(([index, signature]) =>
    psbt.updateInput(index, { tapKeySig: signature.signature })
  );
}

/* HACK -- Cat21: a Ledger device signs every input whose key derivation it
 * recognises, so it gets a copy of the PSBT that carries derivations for the
 * inputs to sign only. */
export function withoutOtherDerivations(psbt: Psbt, inputsToSign: { index: number }[]): string {
  const copy = psbt.clone();
  copy.data.inputs.forEach((input, index) => {
    if (inputsToSign.some(config => config.index === index)) return;
    delete input.bip32Derivation;
    delete input.tapBip32Derivation;
  });
  return copy.toBase64();
}

/* HACK -- Cat21: the device's answer, when it signed every input it was asked
 * to sign and no other; an error otherwise. */
export function assertSignaturesFor(
  signatures: [number, PartialSignature][],
  inputsToSign: { index: number }[]
): [number, PartialSignature][] {
  const signed = new Set(signatures.map(([index]) => index));
  const asked = new Set(inputsToSign.map(({ index }) => index));
  const missing = [...asked].find(index => !signed.has(index));
  if (missing !== undefined) throw new Error(`Input ${missing + 1} was not signed by the Ledger`);
  const other = [...signed].find(index => !asked.has(index));
  if (other !== undefined)
    throw new Error(`The Ledger signed input ${other + 1} without being asked`);
  return signatures;
}

export function isBitcoinAppOpen({ network }: { network: BitcoinNetworkModes }) {
  return function isBitcoinAppOpenByName({ name }: { name: string }) {
    if (network === 'mainnet') {
      return name === LEDGER_APPS_MAP.BITCOIN_MAINNET;
    }
    return name === LEDGER_APPS_MAP.BITCOIN_TESTNET;
  };
}
