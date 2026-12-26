import * as btc from '@scure/btc-signer';
import { type OutputAnswers, mainnetIndexes, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import type { UtxoClassification } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BitcoinTx, OwnedUtxo } from '@leather.io/models';

import { classifyOutpointAt } from '@app/features/plain-send-coins/classify-coin';
import {
  assetClasses,
  assetDetails,
  cleanScan,
  coin,
  hasAssets,
  paymentAddress,
  taprootAddress,
  unnamedAssets,
} from '@app/features/plain-send-coins/plain-send-coins.fixtures';

import { checkBump } from './cat21-bump-guard';

const cannotBeRaised =
  'The fee of this transaction cannot be raised, because it could move or lose a cat, an inscription, a rune or a rare sat.';
const couldNotBeChecked =
  'The fee cannot be raised right now, because the coins of this transaction could not be checked. Try again in a moment.';
const notCheckableHere =
  'The fee of this transaction cannot be raised on this network, because its coins cannot be checked for cats and other assets here.';

const RECIPIENT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
/** The witness script of `paymentAddress` (BIP173's example key hash). */
const paymentScriptHex = '0014751e76e8199196d454941c45d1b3a323f1433bd6';
const paymentScript = new Uint8Array(Buffer.from(paymentScriptHex, 'hex'));

const first = coin('a', paymentAddress, 40_000);
const second = coin('b', paymentAddress, 30_000);

function spends(utxo: OwnedUtxo, scriptpubkey = paymentScriptHex) {
  return {
    txid: utxo.txid,
    vout: utxo.vout,
    prevout: {
      scriptpubkey,
      scriptpubkey_address: utxo.address,
      scriptpubkey_asm: '',
      scriptpubkey_type: '',
      value: utxo.value,
    },
    is_coinbase: false,
    scriptsig: '',
    scriptsig_asm: '',
    sequence: 0xfffffffd,
    witness: [],
  };
}
function pays(address: string, value: number) {
  return {
    scriptpubkey: '',
    scriptpubkey_asm: '',
    scriptpubkey_type: '',
    scriptpubkey_address: address,
    value,
  };
}
type Tx = Pick<BitcoinTx, 'locktime' | 'vin' | 'vout'>;
function pending(over: Partial<Tx> = {}): Tx {
  return {
    locktime: 0,
    vin: [spends(first), spends(second)],
    vout: [pays(RECIPIENT, 20_000), pays(paymentAddress, 49_000)],
    ...over,
  };
}

const keyOrigin = 'abcd1234/84h/0h/0h/0/0';
function check(tx: Tx, over: Partial<Parameters<typeof checkBump>[0]> = {}) {
  return checkBump({
    tx,
    paymentAddress,
    readOwnAddresses: () => Promise.resolve(new Set([paymentAddress, taprootAddress])),
    network: btc.NETWORK,
    readDescendants: () => Promise.resolve({ status: 'known', descendants: [], feeSats: 0 }),
    readCoins: () => Promise.resolve([first, second]),
    payerOf: () => ({ address: paymentAddress, script: paymentScript, keyOrigin }),
    classify: () => Promise.resolve(cleanScan),
    isConfirmed: () => Promise.resolve(true),
    ...over,
  });
}

/** Clean for every coin but `second`. */
function secondScans(answer: () => Promise<UtxoClassification>) {
  return (outpoint: string) =>
    outpoint === `${second.txid}:${second.vout}` ? answer() : Promise.resolve(cleanScan);
}

afterEach(() => vi.unstubAllGlobals());

describe('checkBump: a fee bump needs clean inputs of its own and its change last', () => {
  it('allows clean inputs, each with the script, value and key of its own coin', async () => {
    await expect(check(pending())).resolves.toEqual({
      status: 'allowed',
      descendantFeeSats: 0,
      inputs: [first, second].map(({ txid, vout, value }) => ({
        txid,
        vout,
        valueSats: value,
        script: paymentScript,
        keyOrigin,
      })),
    });
  });

  it.each([
    ['is not the last output', { vout: [pays(paymentAddress, 49_000), pays(RECIPIENT, 20_000)] }],
    ['is missing', { vout: [pays(RECIPIENT, 69_000)] }],
    [
      'could be either of two outputs',
      { vout: [pays(paymentAddress, 20_000), pays(paymentAddress, 49_000)] },
    ],
    ['is the cat a mint makes', { locktime: 21, vout: [pays(paymentAddress, 69_000)] }],
  ])('refuses when the change %s', async (_label, over) => {
    await expect(check(pending(over))).resolves.toEqual({
      status: 'refused',
      reason: 'change-output',
      message: cannotBeRaised,
    });
  });

  it('refuses an output that pays no address', async () => {
    // Esplora names no address for a data output.
    const dataOutput = pays(RECIPIENT, 0);
    Reflect.deleteProperty(dataOutput, 'scriptpubkey_address');
    const vout = [pays(RECIPIENT, 20_000), dataOutput, pays(paymentAddress, 49_000)];
    await expect(check({ ...pending(), vout })).resolves.toEqual({
      status: 'refused',
      reason: 'output-without-address',
      message: cannotBeRaised,
    });
  });

  it('allows a mint whose change is the last output', async () => {
    const mint = pending({
      locktime: 21,
      vout: [pays(taprootAddress, 546), pays(paymentAddress, 68_000)],
    });
    await expect(check(mint)).resolves.toMatchObject({ status: 'allowed' });
  });

  it('allows a send to the own address that mints nothing', async () => {
    await expect(check(pending({ vout: [pays(paymentAddress, 69_000)] }))).resolves.toMatchObject({
      status: 'allowed',
    });
  });

  const taprootCoin = coin('c', taprootAddress, 546);
  it.each<[string, Partial<Tx>, Partial<Parameters<typeof checkBump>[0]>]>([
    ['a coin the account does not hold', {}, { readCoins: () => Promise.resolve([first]) }],
    ['a taproot coin', { vin: [spends(first), spends(taprootCoin, '5120')] }, {}],
    [
      'a taproot coin the coin set lists',
      { vin: [spends(first), spends(taprootCoin, '5120')] },
      { readCoins: () => Promise.resolve([first, taprootCoin]) },
    ],
    ['another script than its address', { vin: [spends(first), spends(second, '0014ff')] }, {}],
    [
      'another value than the coin',
      { vin: [spends(first), spends({ ...second, value: 29_999 })] },
      {},
    ],
    [
      'a coin without a key of the account',
      {},
      {
        payerOf() {
          throw new Error('No signer found for input at path: ');
        },
      },
    ],
    [
      'a coin the scan found at another address than its key derives',
      {},
      { readCoins: () => Promise.resolve([first, { ...second, address: RECIPIENT }]) },
    ],
    [
      'an output paid to another address than the coin',
      { vin: [spends(first), spends({ ...second, address: RECIPIENT })] },
      {},
    ],
    ['no input at all', { vin: [] }, {}],
  ])('refuses %s among the inputs', async (_label, over, ports) => {
    await expect(check(pending(over), ports)).resolves.toEqual({
      status: 'refused',
      reason: 'input-not-known',
      message: cannotBeRaised,
    });
  });

  it.each(assetClasses)('refuses an input that carries a %s', async assetClass => {
    const classify = secondScans(() => Promise.resolve(hasAssets(assetDetails[assetClass])));
    await expect(check(pending(), { classify })).resolves.toEqual({
      status: 'refused',
      reason: 'input-carries-assets',
      message: cannotBeRaised,
    });
  });

  it('refuses an input whose assets the scan could not name', async () => {
    const classify = secondScans(() => Promise.resolve(unnamedAssets));
    await expect(check(pending(), { classify })).resolves.toMatchObject({ status: 'refused' });
  });

  it('refuses when one input could not be scanned', async () => {
    const classify = secondScans(() => Promise.reject(new Error('ord answered HTTP 503')));
    await expect(check(pending(), { classify })).resolves.toEqual({
      status: 'refused',
      reason: 'input-not-checked',
      message: couldNotBeChecked,
    });
  });

  it('says to wait for the coin when the input without a scan is unconfirmed', async () => {
    const asked: string[] = [];
    await expect(
      check(pending(), {
        classify: secondScans(() => Promise.reject(new Error('not indexed'))),
        isConfirmed(txid) {
          asked.push(txid);
          return Promise.resolve(false);
        },
      })
    ).resolves.toEqual({
      status: 'refused',
      reason: 'input-unconfirmed',
      message:
        'The fee cannot be raised yet, because this transaction spends a coin that is still unconfirmed. Try again once that coin has confirmed.',
    });
    expect(asked).toEqual([second.txid]);
  });

  it('does not call a coin unconfirmed when that could not be read', async () => {
    await expect(
      check(pending(), {
        classify: secondScans(() => Promise.reject(new Error('not indexed'))),
        isConfirmed: () => Promise.reject(new Error('HTTP 503')),
      })
    ).resolves.toMatchObject({ reason: 'input-not-checked', message: couldNotBeChecked });
  });

  it('refuses when the coins could not be read', async () => {
    function readCoins() {
      return Promise.reject(new Error('utxos: HTTP 503'));
    }
    await expect(check(pending(), { readCoins })).resolves.toEqual({
      status: 'refused',
      reason: 'coins-not-read',
      message: couldNotBeChecked,
    });
  });

  it('refuses on a network without content indexes, and promises no later try', async () => {
    await expect(check(pending(), { classify: null })).resolves.toEqual({
      status: 'refused',
      reason: 'not-checkable-here',
      message: notCheckableHere,
    });
  });

  // BIP350's and BIP173's example addresses, and a P2SH address.
  it.each([
    ['taproot', 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'],
    ['P2WSH', 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3'],
    ['P2SH', '3P14159f73E4gFr7JterCCQh9QjiTjiZrG'],
    ['unreadable', 'not-an-address'],
  ])('refuses an output at a foreign %s address', async (_label, address) => {
    const vout = [pays(address, 20_000), pays(paymentAddress, 49_000)];
    await expect(check(pending({ vout }))).resolves.toEqual({
      status: 'refused',
      reason: 'foreign-script-output',
      message:
        'The fee of this transaction cannot be raised, because a later transaction may depend on it.',
    });
  });

  it('allows an output at any address of the wallet', async () => {
    const secondAccount = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';
    const vout = [pays(secondAccount, 20_000), pays(paymentAddress, 49_000)];
    await expect(
      check(pending({ vout }), {
        readOwnAddresses: () => Promise.resolve(new Set([secondAccount])),
      })
    ).resolves.toMatchObject({ status: 'allowed' });
  });

  it.each([
    ['cannot name its addresses', () => Promise.resolve(null)],
    ['cannot read them', () => Promise.reject(new Error('HTTP 503'))],
  ])('refuses a script output while the wallet %s', async (_label, readOwnAddresses) => {
    const vout = [pays(taprootAddress, 20_000), pays(paymentAddress, 49_000)];
    await expect(check(pending({ vout }), { readOwnAddresses })).resolves.toEqual({
      status: 'refused',
      reason: 'own-addresses-not-known',
      message: couldNotBeChecked,
    });
  });

  it("allows a bump that evicts only the recipient's own later transaction", async () => {
    const descendants = [{ txid: 'd'.repeat(64), feeSats: 500 }];
    await expect(
      check(pending(), {
        readDescendants: () => Promise.resolve({ status: 'known', descendants, feeSats: 500 }),
      })
    ).resolves.toMatchObject({ status: 'allowed' });
  });

  it('refuses while a transaction that must not be lost spends from it', async () => {
    await expect(
      check(pending(), {
        readDescendants: () =>
          Promise.resolve({ status: 'blocked', reason: 'cat-mint', detail: 'd'.repeat(64) }),
      })
    ).resolves.toEqual({
      status: 'refused',
      reason: 'spenders-blocked',
      message:
        'The fee of this transaction cannot be raised, because a cat that is being minted depends on it.',
    });
  });

  it('refuses when the transactions that spend from it cannot be read', async () => {
    await expect(
      check(pending(), {
        readDescendants: () =>
          Promise.resolve({ status: 'blocked', reason: 'read-failed', detail: 'HTTP 503' }),
      })
    ).resolves.toEqual({
      status: 'refused',
      reason: 'spenders-blocked',
      message:
        'The transactions that spend this one could not be checked, so its fee cannot be raised safely now. Close this and try again in a moment.',
    });
  });

  // The transaction being replaced spends its inputs in the mempool. A content
  // scan that reads spent coins as unusable would refuse every fee bump.
  it('allows inputs that only the pending transaction itself spends', async () => {
    const plain: OutputAnswers = {
      ord: {
        address: paymentAddress,
        indexed: true,
        inscriptions: [],
        runes: {},
        sat_ranges: [[5_000_000_100, 5_000_000_103]],
      },
      cat21Ord: {
        address: paymentAddress,
        indexed: true,
        cats: [],
        runes: null,
        sat_ranges: [[5_000_000_100, 5_000_000_103]],
      },
    };
    const outputs = ordOutputFetch(
      Object.fromEntries([first, second].map(c => [`${c.txid}:${c.vout}`, plain]))
    );
    vi.stubGlobal('fetch', (input: string) =>
      input.includes('/outspend')
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                spent: true,
                txid: 'c'.repeat(64),
                vin: 0,
                status: { confirmed: false },
              }),
              { headers: { 'content-type': 'application/json' } }
            )
          )
        : outputs(input)
    );
    await expect(
      check(pending(), { classify: outpoint => classifyOutpointAt(outpoint, mainnetIndexes) })
    ).resolves.toMatchObject({ status: 'allowed' });
  });
});
