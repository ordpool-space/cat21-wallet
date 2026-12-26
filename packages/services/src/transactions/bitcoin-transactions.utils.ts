import { BitcoinTransaction } from '@leather.io/models';

/* HACK -- Cat21: the transactions come from the network's Esplora API, read
   address by address (`infrastructure/api/esplora/`); these helpers read the
   wallet's own transaction model, and no Leather API type. */
import {
  MempoolDescriptorFields,
  MempoolTransaction,
} from '../infrastructure/api/mempool/mempool-api.schema';

export function isPendingTx(bitcoinTx: BitcoinTransaction) {
  return bitcoinTx.height === undefined;
}

export function isOutboundTx(bitcoinTx: BitcoinTransaction) {
  return bitcoinTx.vin.some(vin => vin.owned);
}

export function readTxOwnedVins(bitcoinTx: BitcoinTransaction) {
  return bitcoinTx.vin.filter(vin => vin.owned);
}

export function readTxOwnedVouts(bitcoinTx: BitcoinTransaction) {
  return bitcoinTx.vout.filter(vout => vout.owned);
}

export function createBitcoinTransactionFromMempool(
  tx: MempoolTransaction & Partial<MempoolDescriptorFields>
): BitcoinTransaction {
  return {
    txid: tx.txid,
    ...(tx.status.block_height !== undefined ? { height: tx.status.block_height } : {}),
    ...(tx.status.block_time !== undefined ? { time: tx.status.block_time } : {}),
    vin: tx.vin.map(vin => ({
      txid: vin.txid,
      n: vin.vout,
      address: vin.prevout?.scriptpubkey_address ?? '',
      ...(vin.prevout?.scriptpubkey_address === tx.address ? { owned: true, path: tx.path } : {}),
      value: vin.prevout?.value?.toString() ?? '0',
    })),
    vout: tx.vout.map((vout, i) => ({
      n: i,
      address: vout.scriptpubkey_address,
      ...(vout.scriptpubkey_address === tx.address ? { owned: true, path: tx.path } : {}),
      value: vout.value?.toString() ?? '0',
    })),
  };
}

/* HACK -- Cat21: an Esplora transaction in the wallet's model, with every
   input and output marked owned whose address is one of the account's derived
   addresses (`ownedPaths`, address to derivation path), not only the address
   the transaction was read for: a transaction spending from two wallet
   addresses has both inputs owned. An input names the coin it spends by
   Esplora's own `txid` and `vout`. */
export function createBitcoinTransactionFromEsplora(
  tx: MempoolTransaction,
  ownedPaths: ReadonlyMap<string, string>
): BitcoinTransaction {
  function ownership(address: string | undefined) {
    const path = address === undefined ? undefined : ownedPaths.get(address);
    return path === undefined ? {} : { owned: true, path };
  }
  return {
    txid: tx.txid,
    ...(tx.status.block_height !== undefined ? { height: tx.status.block_height } : {}),
    ...(tx.status.block_time !== undefined ? { time: tx.status.block_time } : {}),
    vin: tx.vin.map(vin => ({
      txid: vin.txid,
      n: vin.vout,
      address: vin.prevout?.scriptpubkey_address ?? '',
      ...ownership(vin.prevout?.scriptpubkey_address),
      value: vin.prevout?.value?.toString() ?? '0',
    })),
    vout: tx.vout.map((vout, i) => ({
      n: i,
      address: vout.scriptpubkey_address,
      ...ownership(vout.scriptpubkey_address),
      value: vout.value?.toString() ?? '0',
    })),
  };
}
