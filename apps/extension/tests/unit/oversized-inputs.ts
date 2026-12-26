import { sha256 } from '@noble/hashes/sha256';
import * as btc from '@scure/btc-signer';
import { tapLeafHash } from '@scure/btc-signer/payment';
import { pubECDSA } from '@scure/btc-signer/utils';

import { foreignKey } from './psbt-signing-wallet';

type Input = Parameters<btc.Transaction['addInput']>[0];
interface OversizedInput {
  name: string;
  script: Uint8Array;
  extra: Input;
  /** Whether nothing the coin commits to speaks against it. */
  canSpend: boolean;
}

const { publicKey } = foreignKey;
const xOnly = publicKey.slice(1);

/** A script for `key` that also holds 104,000 bytes of data. */
export function scriptWithData(key: Uint8Array): Uint8Array {
  const data = Array.from({ length: 200 }, () => new Uint8Array(520));
  return btc.Script.encode([key, 'CHECKSIG', 0, 'IF', ...data, 'ENDIF']);
}

const large = scriptWithData(publicKey);
const multisig = btc.p2wsh(btc.p2ms(1, [publicKey, pubECDSA(new Uint8Array(32).fill(1))]));
const byKeyOrLeaf = btc.p2tr(xOnly, { script: scriptWithData(xOnly) }, undefined, true);
const oneKey = btc.Script.encode([publicKey, 'CHECKSIG']);

/** A P2WSH coin with a large script that belongs to it. */
export const largeScriptCoin = {
  script: btc.OutScript.encode({ type: 'wsh', hash: sha256(large) }),
  witnessScript: large,
};

/** Inputs of somebody else with a field that is larger than what spends their coin. */
export const oversizedInputs: OversizedInput[] = [
  {
    name: 'final witness',
    canSpend: false,
    script: btc.p2wpkh(publicKey).script,
    extra: { finalScriptWitness: [new Uint8Array(100_000)] },
  },
  {
    name: 'final signature script',
    canSpend: false,
    script: btc.p2wpkh(publicKey).script,
    extra: { finalScriptSig: new Uint8Array(100_000) },
  },
  {
    name: 'leaf with a signature',
    canSpend: true,
    script: byKeyOrLeaf.script,
    extra: {
      tapInternalKey: xOnly,
      tapMerkleRoot: byKeyOrLeaf.tapMerkleRoot,
      tapLeafScript: byKeyOrLeaf.tapLeafScript,
      tapScriptSig: [
        [{ pubKey: xOnly, leafHash: tapLeafHash(scriptWithData(xOnly)) }, new Uint8Array(64)],
      ],
    },
  },
  {
    name: 'list of signatures',
    canSpend: false,
    script: btc.OutScript.encode({ type: 'wsh', hash: sha256(oneKey) }),
    extra: {
      witnessScript: oneKey,
      partialSig: Array.from({ length: 200 }, (_, at): [Uint8Array, Uint8Array] => [
        pubECDSA(new Uint8Array(32).fill(at + 1)),
        new Uint8Array(71).fill(1),
      ]),
    },
  },
  {
    name: 'witness script of another coin',
    canSpend: false,
    script: multisig.script,
    extra: { witnessScript: large },
  },
  {
    name: 'redeem script of another coin',
    canSpend: false,
    script: btc.p2sh(multisig).script,
    extra: { redeemScript: large },
  },
  {
    name: 'witness script of another coin in P2SH',
    canSpend: false,
    script: btc.p2sh(multisig).script,
    extra: { redeemScript: multisig.script, witnessScript: large },
  },
];
