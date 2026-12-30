import * as btc from '@scure/btc-signer';
import { type OutputAnswers, mainnetIndexes, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OwnedUtxo } from '@leather.io/models';

import { classifyReplacedInputAt } from '@app/features/plain-send-coins/classify-coin';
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
import { readCoinsOnNetwork } from '@app/features/psbt-signer/coin-on-network';

import { checkBump } from './cat21-bump-guard';
import { type OriginalTransaction, readOriginal } from './original-transaction';
import {
  generatorPayment,
  generatorPublicKey,
  rewritten,
  signedTransaction,
} from './original-transaction.fixtures';

const cannotBeRaised =
  'The fee of this transaction cannot be raised, because it could move or lose a cat, an inscription, a rune or a rare sat.';
const couldNotBeChecked =
  'The fee cannot be raised right now, because the coins of this transaction could not be checked. Try again in a moment.';
const notCheckableHere =
  'The fee of this transaction cannot be raised on this network, because its coins cannot be checked for cats and other assets here.';

const signedOtherwise =
  'The fee of this transaction cannot be raised, because this wallet did not sign all of it in the usual way.';
const coinAnswersDiffer =
  'The fee cannot be raised, because the server gave two different answers about a coin of this transaction.';

const RECIPIENT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
/** The key and the script of `paymentAddress` (BIP173's example). */
const paymentScript = generatorPayment.script;
const publicKey = generatorPublicKey;

const first = coin('a', paymentAddress, 40_000);
const second = coin('b', paymentAddress, 30_000);

function pays(address: string, value: number) {
  return { address, value };
}
interface Pending {
  locktime: number;
  spends: OwnedUtxo[];
  outputs: ReturnType<typeof pays>[];
}
const usual: Pending = {
  locktime: 0,
  spends: [first, second],
  outputs: [pays(RECIPIENT, 20_000), pays(paymentAddress, 49_000)],
};
/** The bytes of a transaction the account signed whole. */
function pendingBytes(over: Partial<Pending> = {}): string {
  const { locktime, outputs, spends } = { ...usual, ...over };
  return signedTransaction({ inputs: spends, outputs, locktime }).rawTx;
}
function pending(over: Partial<Pending> = {}): OriginalTransaction {
  return readOriginal(pendingBytes(over), btc.NETWORK);
}

/** The txid of the transaction `pending()` is. */
const pendingTxid = pending().txid;

const keyOrigin = 'abcd1234/84h/0h/0h/0/0';
type Ports = Partial<Parameters<typeof checkBump>[0]>;
function check(original: OriginalTransaction, over: Ports = {}) {
  return checkBump({
    read: { status: 'read', original, source: 'kept' },
    paymentAddress,
    readOwnAddresses: () => Promise.resolve(new Set([paymentAddress, taprootAddress])),
    network: btc.NETWORK,
    readDescendants: () => Promise.resolve({ status: 'known', descendants: [], feeSats: 0 }),
    readCoins: () => Promise.resolve([first, second]),
    readParents: coins =>
      Promise.resolve(
        new Map(
          coins.map(({ amount, outpoint, script }) => [
            outpoint,
            { state: 'found', script, value: amount, parent: emptyParent },
          ])
        )
      ),
    payerOf: () => ({ address: paymentAddress, script: paymentScript, publicKey, keyOrigin }),
    classify: () => Promise.resolve(cleanScan),
    isConfirmed: () => Promise.resolve(true),
    ...over,
  });
}
const emptyParent = { version: 2, inputs: [], outputs: [], lockTime: 0 };

/** What the scan of an input answers. */
type ReplacedInputAnswer = Awaited<
  ReturnType<NonNullable<Parameters<typeof checkBump>[0]['classify']>>
>;

/** Clean for every coin but `second`. */
function secondScans(answer: () => Promise<ReplacedInputAnswer>) {
  return (outpoint: string) =>
    outpoint === `${second.txid}:${second.vout}` ? answer() : Promise.resolve(cleanScan);
}

afterEach(() => vi.unstubAllGlobals());

describe('checkBump: a fee bump needs clean inputs of its own and its change last', () => {
  it('allows clean inputs, each with the script, value and key of its own coin', async () => {
    const original = pending();
    await expect(check(original)).resolves.toEqual({
      status: 'allowed',
      original,
      originalFeeSats: 1_000,
      evicted: { status: 'known', descendants: [], feeSats: 0 },
      inputs: [first, second].map(({ txid, vout, value }) => ({
        txid,
        vout,
        valueSats: value,
        script: paymentScript,
        publicKey,
        keyOrigin,
      })),
    });
  });

  it.each([
    [
      'is not the last output',
      { outputs: [pays(paymentAddress, 49_000), pays(RECIPIENT, 20_000)] },
    ],
    ['is missing', { outputs: [pays(RECIPIENT, 69_000)] }],
    [
      'could be either of two outputs',
      { outputs: [pays(paymentAddress, 20_000), pays(paymentAddress, 49_000)] },
    ],
    ['is the cat a mint makes', { locktime: 21, outputs: [pays(paymentAddress, 69_000)] }],
  ])('refuses when the change %s', async (_label, over) => {
    await expect(check(pending(over))).resolves.toEqual({
      status: 'refused',
      reason: 'change-output',
      message: cannotBeRaised,
    });
  });

  it('refuses an output that pays no address', async () => {
    const dataOutput = { amount: 0n, script: new Uint8Array([0x6a, 1, 1]) };
    const rawTx = rewritten(pendingBytes(), ({ outputs: [paid, change] }) => ({
      outputs: [paid, dataOutput, change],
    }));
    await expect(check(readOriginal(rawTx, btc.NETWORK))).resolves.toEqual({
      status: 'refused',
      reason: 'output-without-address',
      message: cannotBeRaised,
    });
  });

  it('allows a mint whose change is the last output', async () => {
    const mint = pending({
      locktime: 21,
      outputs: [pays(taprootAddress, 546), pays(paymentAddress, 68_000)],
    });
    await expect(check(mint)).resolves.toMatchObject({ status: 'allowed' });
  });

  it('allows a send to the own address that mints nothing', async () => {
    await expect(
      check(pending({ outputs: [pays(paymentAddress, 69_000)] }))
    ).resolves.toMatchObject({
      status: 'allowed',
    });
  });

  const taprootCoin = coin('c', taprootAddress, 546);
  const withTaproot = {
    spends: [first, taprootCoin],
    outputs: [pays(RECIPIENT, 20_000), pays(paymentAddress, 19_546)],
  };
  it.each<[string, Partial<Pending>, Ports]>([
    ['a coin the account does not hold', {}, { readCoins: () => Promise.resolve([first]) }],
    ['a taproot coin', withTaproot, {}],
    [
      'a taproot coin the coin set lists',
      withTaproot,
      { readCoins: () => Promise.resolve([first, taprootCoin]) },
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
  ])('refuses %s among the inputs', async (_label, over, ports) => {
    await expect(check(pending(over), ports)).resolves.toEqual({
      status: 'refused',
      reason: 'input-not-known',
      message: cannotBeRaised,
    });
  });

  it('refuses a transaction without an input', async () => {
    await expect(check({ ...pending(), inputs: [] })).resolves.toMatchObject({
      reason: 'input-not-known',
    });
  });

  it.each<[string, { address?: string; value?: number; listedAs?: string }]>([
    ['another script than its address', { address: RECIPIENT, listedAs: paymentAddress }],
    ['another value than the coin', { value: 29_999 }],
    ['an output paid to another address than the coin', { address: RECIPIENT }],
  ])('refuses %s among the inputs', async (_label, differs) => {
    // The transactions the coins come from, each under its own txid.
    const parents = [first, second].map(({ value }, position) => {
      const change = position === 1 ? differs : {};
      const paid = { address: paymentAddress, value, ...change };
      return signedTransaction({
        inputs: [{ txid: 'ee'.repeat(32), vout: position, value: 90_000 }],
        outputs: [{ address: paid.address, value: paid.value }],
      });
    });
    const coins = [first, second].map((utxo, position) => ({
      ...utxo,
      txid: parents[position].txid,
      vout: 0,
    }));
    vi.stubGlobal('fetch', (url: string) => {
      const at = parents.findIndex(({ txid }) => url.endsWith(`/tx/${txid}`));
      const { inputs, locktime, outputs, version } = readOriginal(parents[at].rawTx, btc.NETWORK);
      return Promise.resolve(
        Response.json({
          txid: parents[at].txid,
          version,
          locktime,
          vin: inputs.map(({ sequence, txid, vout }) => ({ txid, vout, sequence, scriptsig: '' })),
          vout: outputs.map(({ address, script, valueSats }) => ({
            scriptpubkey: Buffer.from(script).toString('hex'),
            scriptpubkey_address: differs.listedAs ?? address,
            value: valueSats,
          })),
        })
      );
    });
    await expect(
      check(pending({ spends: coins }), {
        readCoins: () => Promise.resolve(coins),
        readParents: spent =>
          readCoinsOnNetwork(spent, {
            name: 'Mainnet',
            mode: 'mainnet',
            bitcoinUrl: 'https://esplora.test/api',
          }),
      })
    ).resolves.toEqual({
      status: 'refused',
      reason: 'coin-answers-differ',
      message: coinAnswersDiffer,
    });
  });

  it.each([
    ['is not known', () => Promise.resolve(new Map())],
    ['cannot be read', () => Promise.reject(new Error('HTTP 503'))],
  ])('refuses while the transaction a coin comes from %s', async (_label, readParents) => {
    await expect(check(pending(), { readParents })).resolves.toEqual({
      status: 'refused',
      reason: 'input-not-checked',
      message: couldNotBeChecked,
    });
  });

  it.each([
    ['an input without a signature', () => []],
    ['a signature of another input', (_witness: Uint8Array[], all: Uint8Array[][]) => all[0]],
    [
      'a changed signature',
      ([signature, key]: Uint8Array[]) => [signature.map((b, i) => (i === 40 ? b ^ 1 : b)), key],
    ],
  ])('refuses %s', async (_label, change) => {
    const rawTx = rewritten(pendingBytes(), ({ witnesses = [] }) => ({
      witnesses: [witnesses[0], change(witnesses[1], witnesses)],
    }));
    const scanned = vi.fn(() => Promise.resolve(cleanScan));
    await expect(check(readOriginal(rawTx, btc.NETWORK), { classify: scanned })).resolves.toEqual({
      status: 'refused',
      reason: 'signed-otherwise',
      message: signedOtherwise,
    });
    expect(scanned).not.toHaveBeenCalled();
  });

  it('refuses when the coin list has another amount than was signed for', async () => {
    function readCoins() {
      return Promise.resolve([first, { ...second, value: 30_001 }]);
    }
    await expect(check(pending(), { readCoins })).resolves.toMatchObject({
      reason: 'signed-otherwise',
    });
  });

  it.each([
    ['transaction-not-read' as const, 'not read'],
    ['transaction-differs' as const, 'another one'],
  ])('says why it was not read: %s', async (reason, message) => {
    const read = { status: 'refused' as const, reason, message };
    await expect(check(pending(), { read })).resolves.toMatchObject({ status: 'refused', reason });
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

  const hasConfirmed = {
    reason: 'confirmed',
    message: 'The fee cannot be raised any more, because this transaction has confirmed.',
  };
  const wasReplaced = {
    reason: 'replaced',
    message:
      'The fee cannot be raised any more, because another transaction has replaced this one.',
  };
  const isNotKnown = {
    reason: 'not-known-to-server',
    message:
      'The fee cannot be raised right now, because the server does not know this transaction.',
  };
  const confirmed = { spentBy: pendingTxid, height: 850_000 };
  const replaced = { spentBy: 'e'.repeat(64), height: null };
  const notKnown = { spentBy: null, height: null };

  it.each([
    ['this transaction stands in a block', confirmed, hasConfirmed],
    ['another waiting transaction spends the coin', replaced, wasReplaced],
    [
      'another transaction in a block spends the coin',
      { ...replaced, height: 850_000 },
      wasReplaced,
    ],
    ['no transaction spends the coin', notKnown, isNotKnown],
  ])('says so when %s', async (_label, answer, refusal) => {
    const classify = secondScans(() => Promise.resolve(answer));
    await expect(check(pending(), { classify })).resolves.toEqual({
      status: 'refused',
      ...refusal,
    });
  });

  it.each([
    ['confirmed before replaced', confirmed, replaced, hasConfirmed],
    ['confirmed before not known', confirmed, notKnown, hasConfirmed],
    ['replaced before not known', replaced, notKnown, wasReplaced],
  ])('with different answers for its coins: %s', async (_label, one, other, refusal) => {
    for (const [ofFirst, ofSecond] of [
      [one, other],
      [other, one],
    ]) {
      function classify(outpoint: string) {
        return Promise.resolve(outpoint.startsWith(first.txid) ? ofFirst : ofSecond);
      }
      await expect(check(pending(), { classify })).resolves.toMatchObject(refusal);
    }
  });

  it.each([
    ['has confirmed', confirmed, hasConfirmed],
    ['was replaced', replaced, wasReplaced],
    ['is not known', notKnown, isNotKnown],
  ])(
    'a transaction that %s says so before it says to wait for an unconfirmed coin',
    async (_label, answer, refusal) => {
      await expect(
        check(pending(), {
          classify: outpoint =>
            outpoint.startsWith(first.txid)
              ? Promise.reject(new Error('not indexed'))
              : Promise.resolve(answer),
          isConfirmed: () => Promise.resolve(false),
        })
      ).resolves.toMatchObject(refusal);
    }
  );

  // The coins of a confirmed transaction are spent, so the account lists them no more.
  it.each([
    ['has confirmed', confirmed, hasConfirmed],
    ['was replaced', replaced, wasReplaced],
  ])('a transaction that %s says so when its coins are gone', async (_label, answer, refusal) => {
    await expect(
      check(pending(), {
        readCoins: () => Promise.resolve([]),
        classify: () => Promise.resolve(answer),
      })
    ).resolves.toMatchObject(refusal);
  });

  it('a coin the account does not hold stays unknown when its spender cannot be read', async () => {
    await expect(
      check(pending(), {
        readCoins: () => Promise.resolve([first]),
        classify: () => Promise.reject(new Error('HTTP 503')),
      })
    ).resolves.toMatchObject({ reason: 'input-not-known', message: cannotBeRaised });
  });

  it('an answer that names this transaction as waiting, without a content, is not checked', async () => {
    const classify = secondScans(() => Promise.resolve({ spentBy: pendingTxid, height: null }));
    await expect(check(pending(), { classify })).resolves.toMatchObject({
      reason: 'input-not-checked',
      message: couldNotBeChecked,
    });
  });

  // Which sentence a person reads can change with the spender; that the bump is held cannot.
  describe('is held for every reason, whoever spends another input', () => {
    const twoOwn = { outputs: [pays(paymentAddress, 20_000), pays(paymentAddress, 49_000)] };
    const toTaproot = { outputs: [pays(taprootAddress, 20_000), pays(paymentAddress, 49_000)] };
    const [paid, change] = pending().outputs;
    const dataOutput = { script: new Uint8Array([0x6a, 1, 1]), address: null, valueSats: 0 };
    interface Situation {
      over?: Partial<Pending>;
      /** The transaction itself, for one no `Pending` describes. */
      original?: OriginalTransaction;
      ports?: Partial<Parameters<typeof checkBump>[0]>;
      /** The answer for the second input; the first has each spender in turn. */
      ofSecond?(): Promise<ReplacedInputAnswer>;
    }
    function noAnswer() {
      return Promise.reject(new Error('HTTP 503'));
    }
    const situations: Record<string, Situation> = {
      'change-output': { over: twoOwn },
      'output-without-address': {
        original: { ...pending(), outputs: [paid, dataOutput, change] },
      },
      'input-not-known': { ports: { readCoins: () => Promise.resolve([first]) } },
      'input-carries-assets': {
        ofSecond: () => Promise.resolve(hasAssets(assetDetails.cat)),
      },
      'foreign-script-output': {
        over: toTaproot,
        ports: { readOwnAddresses: () => Promise.resolve(new Set([paymentAddress])) },
      },
      'coins-not-read': { ports: { readCoins: noAnswer } },
      'input-not-checked': { ofSecond: noAnswer },
      'own-addresses-not-known': {
        over: toTaproot,
        ports: { readOwnAddresses: () => Promise.resolve(null) },
      },
      'input-unconfirmed': {
        ofSecond: noAnswer,
        ports: { isConfirmed: () => Promise.resolve(false) },
      },
      'spenders-blocked': {
        ports: {
          readDescendants: () =>
            Promise.resolve({ status: 'blocked', reason: 'cat-mint', detail: 'd'.repeat(64) }),
        },
      },
    };

    it.each(Object.entries(situations))(
      '%s',
      async (reason, { over, original, ports, ofSecond }) => {
        function checkWith(ofFirst: ReplacedInputAnswer) {
          return check(original ?? pending(over), {
            classify: outpoint =>
              outpoint.startsWith(first.txid)
                ? Promise.resolve(ofFirst)
                : (ofSecond?.() ?? Promise.resolve(cleanScan)),
            ...ports,
          });
        }
        await expect(checkWith(cleanScan)).resolves.toMatchObject({ status: 'refused', reason });
        for (const spender of [confirmed, replaced, notKnown]) {
          await expect(checkWith(spender)).resolves.toMatchObject({ status: 'refused' });
        }
      }
    );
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
  ])('refuses an output at a foreign %s address', async (_label, address) => {
    const outputs = [pays(address, 20_000), pays(paymentAddress, 49_000)];
    await expect(check(pending({ outputs }))).resolves.toEqual({
      status: 'refused',
      reason: 'foreign-script-output',
      message:
        'The fee of this transaction cannot be raised, because a later transaction may depend on it.',
    });
  });

  it('refuses an output at a foreign unreadable address', async () => {
    const original = pending();
    const [paid, change] = original.outputs;
    const outputs = [{ ...paid, address: 'not-an-address' }, change];
    await expect(check({ ...original, outputs })).resolves.toEqual({
      status: 'refused',
      reason: 'foreign-script-output',
      message:
        'The fee of this transaction cannot be raised, because a later transaction may depend on it.',
    });
  });

  it('allows an output at any address of the wallet', async () => {
    const secondAccount = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';
    const outputs = [pays(secondAccount, 20_000), pays(paymentAddress, 49_000)];
    await expect(
      check(pending({ outputs }), {
        readOwnAddresses: () => Promise.resolve(new Set([secondAccount])),
      })
    ).resolves.toMatchObject({ status: 'allowed' });
  });

  it.each([
    ['cannot name its addresses', () => Promise.resolve(null)],
    ['cannot read them', () => Promise.reject(new Error('HTTP 503'))],
  ])('refuses a script output while the wallet %s', async (_label, readOwnAddresses) => {
    const outputs = [pays(taprootAddress, 20_000), pays(paymentAddress, 49_000)];
    await expect(check(pending({ outputs }), { readOwnAddresses })).resolves.toEqual({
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
    ).resolves.toMatchObject({ status: 'allowed', evicted: { descendants, feeSats: 500 } });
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

  // The transaction being replaced spends its inputs in the mempool, and both
  // indexes and the bitcoin API say so. A content scan that reads spent coins as
  // unusable would refuse every fee bump.
  it('allows inputs that only the pending transaction itself spends', async () => {
    const plain: OutputAnswers = {
      ord: {
        address: paymentAddress,
        indexed: true,
        spent: true,
        inscriptions: [],
        runes: {},
        sat_ranges: [[5_000_000_100, 5_000_000_103]],
      },
      cat21Ord: {
        address: paymentAddress,
        indexed: true,
        spent: true,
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
                txid: pendingTxid,
                vin: 0,
                status: { confirmed: false },
              }),
              { headers: { 'content-type': 'application/json' } }
            )
          )
        : outputs(input)
    );
    await expect(
      check(pending(), {
        classify: outpoint =>
          classifyReplacedInputAt(outpoint, mainnetIndexes, {
            esploraApiUrl: 'https://esplora.test/api',
            pendingTxid: pendingTxid,
          }),
      })
    ).resolves.toMatchObject({ status: 'allowed' });
  });
});
