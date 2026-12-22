import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import {
  BIP84_FIRST_ADDRESS,
  BIP84_SECOND_ADDRESS,
  BIP86_FIRST_ADDRESS,
  FINGERPRINT,
  MNEMONIC,
  areas,
  storedRoot,
} from '@tests/unit/key-access-fixtures';
import {
  type AgentPolicy,
  CAT21_SESSION_VALIDITY_MS,
  buildCat21SessionMessage,
  verifyBip322Signature,
} from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CoinAddresses } from '@shared/cat21/coin-addresses';
import type { SpendOutcome } from '@shared/cat21/spent-outpoints';

import { SignerError, createBackgroundSigner } from './background-signer';
import {
  type AccountSigning,
  type ExpectedAccount,
  readAccountPublic,
  withAccountKeys,
} from './key-access';
import { SpendLedgerError, createSpendLedger } from './spend-ledger';

vi.mock('@stacks/encryption', async importOriginal =>
  (await import('@tests/unit/key-stretching-once')).decryptingOnce(importOriginal)
);
vi.mock('@scure/bip39', async importOriginal =>
  (await import('@tests/unit/key-stretching-once')).seedingOnce(importOriginal)
);

const ACCOUNT_0 = { accountId: `${FINGERPRINT}:0`, network: 'mainnet' as const };
const PAYMENT = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP84_FIRST_ADDRESS));
const ORDINALS = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP86_FIRST_ADDRESS));
const FOREIGN = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP84_SECOND_ADDRESS));
const RECIPIENT = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';

/** `psbtOf` spends txid `01…01`:0 as input 0: the cat's coin in the cat fixtures. */
const CAT_OUTPOINT = { txid: '01'.repeat(32), vout: 0 };
const NO_CAT = { kind: 'no-cat' } as const;
const SALE = { kind: 'cat-sale', catOutpoint: CAT_OUTPOINT, priceSats: 30_000 } as const;
const TRANSFER = {
  kind: 'cat-transfer',
  catOutpoint: CAT_OUTPOINT,
  recipientAddress: RECIPIENT,
} as const;

const NOW_MS = Date.parse('2026-12-12T12:00:00Z');

const POLICY: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 50_000,
  dailyCapSats: 100_000,
  maxFeeRateSatPerVbyte: 100,
  floorPriceSatsPerCat: 1_000,
  allowedCounterparties: [],
};

afterEach(() => {
  vi.restoreAllMocks();
});

interface Input {
  script: Uint8Array;
  amount: number;
  /** Leaves the input's previous output out of the PSBT. */
  noUtxo?: boolean;
  /** Already final, as a buyer's inputs are in a bid the seller accepts. */
  final?: boolean;
}

/** A PSBT spending `inputs` to `outputs` (script and amount each). */
function psbtOf(inputs: Input[], outputs: { script: Uint8Array; amount: number }[]) {
  const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
  inputs.forEach((input, i) =>
    tx.addInput({
      txid: hex.decode(
        String(i + 1)
          .padStart(2, '0')
          .repeat(32)
      ),
      index: 0,
      ...(input.noUtxo
        ? {}
        : { witnessUtxo: { script: input.script, amount: BigInt(input.amount) } }),
    })
  );
  for (const output of outputs)
    tx.addOutput({ script: output.script, amount: BigInt(output.amount) });
  inputs.forEach((input, i) => {
    if (input.final)
      tx.updateInput(i, { finalScriptWitness: [new Uint8Array(71), new Uint8Array(33)] });
  });
  return tx.toPSBT();
}

/** The BIP173 example address: neither this account's nor the recipient's. */
const ELSEWHERE = btc.OutScript.encode(
  btc.Address(btc.NETWORK).decode('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')
);
const RECIPIENT_SCRIPT = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(RECIPIENT));

/** Where the scan found the coins of `psbtOf` (`01…01`:0 to `09…09`:0): the payment address. */
const AT_PAYMENT: CoinAddresses = Object.fromEntries(
  Array.from({ length: 9 }, (_, i) => [`${`0${i + 1}`.repeat(32)}:0`, BIP84_FIRST_ADDRESS])
);

async function setup(
  opts: {
    policy?: AgentPolicy | undefined;
    root?: unknown;
    coinAddresses?: CoinAddresses;
    readPolicy?(): Promise<AgentPolicy | undefined>;
    spentAmong?(outpoints: readonly string[]): Promise<ReadonlyMap<string, SpendOutcome>>;
  } = {}
) {
  const { session, local } = areas(opts.root ?? (await storedRoot()));
  const keys = { session, local };
  const keyAccess = {
    readAccountPublic: vi.fn((expected: ExpectedAccount) => readAccountPublic(keys, expected)),
    withAccountKeys<T>(
      expected: ExpectedAccount,
      run: (account: AccountSigning) => Promise<T>
    ): Promise<T> {
      return withAccountKeys(keys, expected, run);
    },
  };
  const withKeys = vi.spyOn(keyAccess, 'withAccountKeys');
  const store = new Map<string, unknown>();
  const ledgerArea = {
    get: (key: string) => Promise.resolve(store.has(key) ? { [key]: store.get(key) } : {}),
    set: (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
      return Promise.resolve();
    },
  };
  const ledger = createSpendLedger({
    local: ledgerArea,
    now: () => new Date('2026-12-12T12:00:00Z'),
  });
  const signer = createBackgroundSigner({
    keyAccess,
    ledger,
    expected: () => ACCOUNT_0,
    policy: opts.readPolicy ?? (() => Promise.resolve('policy' in opts ? opts.policy : POLICY)),
    checkedPolicy: 'policy' in opts ? (opts.policy ?? null) : POLICY,
    coinAddresses: () => opts.coinAddresses ?? AT_PAYMENT,
    spentAmong: opts.spentAmong ?? (() => Promise.resolve(new Map())),
    now: () => NOW_MS,
  });
  return {
    signer,
    keyAccess: { readAccountPublic: keyAccess.readAccountPublic, withAccountKeys: withKeys },
    ledger,
  };
}

describe('background signer: a wallet-built transaction (mint, transfer)', () => {
  it("signs every input as the explicit list of the account's inputs and returns the final transaction", async () => {
    const { signer, keyAccess } = await setup();
    const signSpy = vi.spyOn(btc.Transaction.prototype, 'signIdx');
    const psbt = psbtOf(
      [
        { script: ORDINALS, amount: 546 },
        { script: PAYMENT, amount: 20_000 },
      ],
      [
        { script: RECIPIENT_SCRIPT, amount: 546 },
        { script: PAYMENT, amount: 19_000 },
      ]
    );
    const signed = await signer.signSilently(psbt, 'all', TRANSFER);
    const tx = btc.Transaction.fromRaw(hex.decode(signed.hex));
    expect(tx.inputsLength).toBe(2);
    expect(signed.weight).toBeGreaterThan(0);
    expect(signSpy.mock.calls.map(call => call[1])).toEqual([0, 1]);
    expect(keyAccess.withAccountKeys).toHaveBeenCalledTimes(1);
  });

  it('books what leaves the payment address (inputs minus change) before it signs', async () => {
    const { signer, ledger, keyAccess } = await setup();
    const booked = vi.spyOn(ledger, 'bookIfAllowed');
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [
        { script: RECIPIENT_SCRIPT, amount: 546 },
        { script: PAYMENT, amount: 19_000 },
      ]
    );
    await signer.signSilently(psbt, 'all', NO_CAT);
    expect(booked).toHaveBeenCalledWith(ACCOUNT_0.accountId, 1_000, expect.any(Function));
    expect(booked.mock.invocationCallOrder[0]).toBeLessThan(
      keyAccess.withAccountKeys.mock.invocationCallOrder[0]
    );
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(1_000);
  });

  it('keeps the booking when signing fails after it', async () => {
    const { signer, ledger, keyAccess } = await setup();
    keyAccess.withAccountKeys.mockRejectedValueOnce(new Error('the keys went away'));
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 15_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('sign-failed')
    );
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(20_000);
  });

  it('refuses a transaction over the per-action limit before it touches the keys, and books nothing', async () => {
    const { signer, ledger, keyAccess } = await setup();
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 60_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 59_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('over-limit')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
  });

  it('refuses a transaction that would cross the daily limit, counting what is already booked', async () => {
    const { signer, ledger, keyAccess } = await setup();
    await ledger.book(ACCOUNT_0.accountId, 70_000);
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 40_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 39_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('over-limit')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(70_000);
  });

  it('refuses without a policy for the account', async () => {
    const { signer, keyAccess } = await setup({ policy: undefined });
    const psbt = psbtOf([{ script: PAYMENT, amount: 2_000 }], [{ script: PAYMENT, amount: 1_000 }]);
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('no-policy')
    );
    expect(keyAccess.readAccountPublic).not.toHaveBeenCalled();
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it("refuses 'all' when an input is not the account's, before the keys", async () => {
    const { signer, keyAccess } = await setup();
    const psbt = psbtOf(
      [
        { script: PAYMENT, amount: 20_000 },
        { script: FOREIGN, amount: 20_000 },
      ],
      [{ script: RECIPIENT_SCRIPT, amount: 39_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('foreign-input-named')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('refuses an input whose previous output is not in the PSBT, before the keys', async () => {
    const { signer, keyAccess } = await setup();
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000, noUtxo: true }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('unknown-input')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it.each([[[-1]], [[1]], [[0, 0]], [[0.5]], [[]]])('refuses the input list %j', async indexes => {
    const { signer, keyAccess } = await setup();
    const psbt = psbtOf([{ script: PAYMENT, amount: 2_000 }], [{ script: PAYMENT, amount: 1_000 }]);
    await expect(signer.signSilently(psbt, indexes, NO_CAT)).rejects.toEqual(
      new SignerError('invalid-indexes')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('refuses a PSBT it cannot read', async () => {
    const { signer } = await setup();
    await expect(signer.signSilently(new Uint8Array([1, 2, 3]), 'all', NO_CAT)).rejects.toEqual(
      new SignerError('invalid-psbt')
    );
  });
});

/** A buyer's bid for the cat on input 0 (price 30,000), the buyer's input final. */
function bid(extra: Input[] = []) {
  return psbtOf(
    [{ script: ORDINALS, amount: 546 }, { script: FOREIGN, amount: 50_000, final: true }, ...extra],
    [
      { script: FOREIGN, amount: 546 },
      { script: PAYMENT, amount: 30_546 },
      { script: FOREIGN, amount: 19_000 },
    ]
  );
}

describe('background signer: a buyer-built bid the seller accepts (accept_bid)', () => {
  it("signs only the seller's input 0, leaves the buyer's alone, and books nothing for a sale", async () => {
    const { signer, ledger } = await setup();
    const booked = vi.spyOn(ledger, 'bookIfAllowed');
    const signSpy = vi.spyOn(btc.Transaction.prototype, 'signIdx');
    const signed = await signer.signSilently(bid(), [0], SALE);
    expect(btc.Transaction.fromRaw(hex.decode(signed.hex)).inputsLength).toBe(2);
    expect(signSpy.mock.calls.map(call => call[1])).toEqual([0]);
    expect(booked).not.toHaveBeenCalled();
  });

  it('refuses a bid that names another input of this wallet, before the keys are touched', async () => {
    const { signer, keyAccess } = await setup();
    await expect(
      signer.signSilently(bid([{ script: PAYMENT, amount: 10_000 }]), [0], SALE)
    ).rejects.toEqual(new SignerError('own-input-not-named'));
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it("refuses to sign the buyer's input", async () => {
    const { signer, keyAccess } = await setup();
    await expect(signer.signSilently(bid(), [0, 1], SALE)).rejects.toEqual(
      new SignerError('foreign-input-named')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });
});

describe('background signer: a cat leaves only with a typed purpose', () => {
  /** The cat on input 0 (546 on the ordinals address), funding on input 1. */
  function catSpend(outputs: { script: Uint8Array; amount: number }[]) {
    return psbtOf(
      [
        { script: ORDINALS, amount: 546 },
        { script: PAYMENT, amount: 20_000 },
      ],
      outputs
    );
  }

  it('refuses an own cat input without a cat purpose, even when its value comes back', async () => {
    const { signer, keyAccess, ledger } = await setup();
    const psbt = catSpend([
      { script: FOREIGN, amount: 546 },
      { script: PAYMENT, amount: 19_546 },
    ]);
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('cat-input-without-intent')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
  });

  it('refuses an own cat input in a bid: buying never spends a cat', async () => {
    const { signer, keyAccess } = await setup();
    const psbt = psbtOf(
      [
        { script: FOREIGN, amount: 546 },
        { script: ORDINALS, amount: 546 },
        { script: PAYMENT, amount: 40_000 },
      ],
      [{ script: PAYMENT, amount: 9_000 }]
    );
    await expect(signer.signBidInputs(psbt, [1, 2])).rejects.toEqual(
      new SignerError('cat-input-without-intent')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('refuses a sale below the floor', async () => {
    const { signer, keyAccess } = await setup();
    const psbt = psbtOf(
      [
        { script: ORDINALS, amount: 546 },
        { script: FOREIGN, amount: 50_000, final: true },
      ],
      [
        { script: FOREIGN, amount: 546 },
        { script: PAYMENT, amount: 1_546 },
      ]
    );
    await expect(
      signer.signSilently(psbt, [0], { ...SALE, priceSats: POLICY.floorPriceSatsPerCat - 1 })
    ).rejects.toEqual(new SignerError('below-floor'));
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('refuses a sale whose PSBT pays the payment address less than the price', async () => {
    const { signer, keyAccess } = await setup();
    const psbt = psbtOf(
      [
        { script: ORDINALS, amount: 546 },
        { script: FOREIGN, amount: 50_000, final: true },
      ],
      [
        { script: FOREIGN, amount: 546 },
        { script: PAYMENT, amount: 29_999 },
      ]
    );
    await expect(signer.signSilently(psbt, [0], SALE)).rejects.toEqual(
      new SignerError('price-not-paid')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('refuses a sale that names another coin than its cat, or the cat not on input 0', async () => {
    const { signer } = await setup();
    await expect(
      signer.signSilently(bid(), [0], {
        ...SALE,
        catOutpoint: { txid: '01'.repeat(32), vout: 1 },
      })
    ).rejects.toEqual(new SignerError('cat-input-mismatch'));
    const catSecond = psbtOf(
      [
        { script: FOREIGN, amount: 50_000, final: true },
        { script: ORDINALS, amount: 546 },
      ],
      [
        { script: FOREIGN, amount: 546 },
        { script: PAYMENT, amount: 30_546 },
      ]
    );
    await expect(
      signer.signSilently(catSecond, [1], {
        ...SALE,
        catOutpoint: { txid: '02'.repeat(32), vout: 0 },
      })
    ).rejects.toEqual(new SignerError('cat-input-mismatch'));
  });

  it("refuses a sale whose named outpoint is another party's input 0 and whose own cat sits behind it", async () => {
    const { signer } = await setup();
    const psbt = psbtOf(
      [
        { script: FOREIGN, amount: 546, final: true },
        { script: ORDINALS, amount: 546 },
      ],
      [
        { script: FOREIGN, amount: 546 },
        { script: PAYMENT, amount: 30_546 },
      ]
    );
    await expect(signer.signSilently(psbt, [1], SALE)).rejects.toEqual(
      new SignerError('cat-input-mismatch')
    );
  });

  it('counts only what the buyer pays: own payment coins that come back are not the price', async () => {
    const { signer } = await setup();
    const psbt = psbtOf(
      [
        { script: ORDINALS, amount: 546 },
        { script: PAYMENT, amount: 30_000 },
        { script: FOREIGN, amount: 50_000, final: true },
      ],
      [
        { script: FOREIGN, amount: 546 },
        { script: PAYMENT, amount: 30_546 },
      ]
    );
    await expect(signer.signSilently(psbt, [0, 1], SALE)).rejects.toEqual(
      new SignerError('price-not-paid')
    );
  });

  it("needs the price on top of the cat coin, as ord's offer format pays it", async () => {
    const { signer } = await setup();
    const priceOnly = psbtOf(
      [
        { script: ORDINALS, amount: 546 },
        { script: FOREIGN, amount: 50_000, final: true },
      ],
      [
        { script: FOREIGN, amount: 546 },
        { script: PAYMENT, amount: 30_000 },
      ]
    );
    await expect(signer.signSilently(priceOnly, [0], SALE)).rejects.toEqual(
      new SignerError('price-not-paid')
    );
  });

  it('refuses a sale whose large cat coin pays its own price', async () => {
    const { signer } = await setup();
    const psbt = psbtOf(
      [
        { script: ORDINALS, amount: 30_546 },
        { script: FOREIGN, amount: 1_000, final: true },
      ],
      [
        { script: FOREIGN, amount: 546 },
        { script: PAYMENT, amount: 30_000 },
      ]
    );
    await expect(signer.signSilently(psbt, [0], SALE)).rejects.toEqual(
      new SignerError('price-not-paid')
    );
  });

  it('refuses an output 0 without value, which would move the cat to output 1', async () => {
    const { signer } = await setup();
    const psbt = psbtOf(
      [
        { script: ORDINALS, amount: 546 },
        { script: FOREIGN, amount: 50_000, final: true },
      ],
      [
        { script: btc.Script.encode(['RETURN']), amount: 0 },
        { script: PAYMENT, amount: 30_546 },
      ]
    );
    await expect(signer.signSilently(psbt, [0], SALE)).rejects.toEqual(
      new SignerError('cat-output-mismatch')
    );
  });

  it.each([Number.NaN, 30_000.5])('refuses the price %s', async priceSats => {
    const { signer } = await setup();
    await expect(signer.signSilently(bid(), [0], { ...SALE, priceSats })).rejects.toEqual(
      new SignerError('below-floor')
    );
  });

  it('compares the outpoint in display order, the order a txid is written in', async () => {
    const { signer } = await setup();
    const display = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join('');
    const reversed = hex.encode(hex.decode(display).reverse());
    function sale() {
      const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
      tx.addInput({
        txid: hex.decode(display),
        index: 0,
        witnessUtxo: { script: ORDINALS, amount: 546n },
      });
      tx.addInput({
        txid: hex.decode('02'.repeat(32)),
        index: 0,
        witnessUtxo: { script: FOREIGN, amount: 50_000n },
      });
      tx.addOutput({ script: FOREIGN, amount: 546n });
      tx.addOutput({ script: PAYMENT, amount: 30_546n });
      tx.updateInput(1, { finalScriptWitness: [new Uint8Array(71), new Uint8Array(33)] });
      return tx.toPSBT();
    }
    await expect(
      signer.signSilently(sale(), [0], { ...SALE, catOutpoint: { txid: reversed, vout: 0 } })
    ).rejects.toEqual(new SignerError('cat-input-mismatch'));
    const signed = await signer.signSilently(sale(), [0], {
      ...SALE,
      catOutpoint: { txid: display, vout: 0 },
    });
    const input = btc.Transaction.fromRaw(hex.decode(signed.hex)).getInput(0);
    expect(hex.encode(input.txid ?? new Uint8Array())).toBe(display);
  });

  it('signs the sale with SIGHASH_DEFAULT: a 64-byte key-path signature, over every input and output', async () => {
    const { signer } = await setup();
    const signed = await signer.signSilently(bid(), [0], SALE);
    const witness = btc.Transaction.fromRaw(hex.decode(signed.hex)).getInput(0).finalScriptWitness;
    expect(witness?.map(item => item.length)).toEqual([64]);
  });

  it('refuses a second own cat input next to the named cat', async () => {
    const { signer } = await setup();
    await expect(
      signer.signSilently(bid([{ script: ORDINALS, amount: 546 }]), [0, 2], SALE)
    ).rejects.toEqual(new SignerError('cat-input-mismatch'));
  });

  it("refuses a sale or transfer that sends the cat to the wallet's own payment address", async () => {
    const { signer } = await setup();
    const sale = psbtOf(
      [
        { script: ORDINALS, amount: 546 },
        { script: FOREIGN, amount: 50_000, final: true },
      ],
      [{ script: PAYMENT, amount: 30_546 }]
    );
    await expect(signer.signSilently(sale, [0], SALE)).rejects.toEqual(
      new SignerError('cat-to-payment')
    );
    const transfer = catSpend([
      { script: PAYMENT, amount: 546 },
      { script: PAYMENT, amount: 19_000 },
    ]);
    await expect(
      signer.signSilently(transfer, 'all', { ...TRANSFER, recipientAddress: BIP84_FIRST_ADDRESS })
    ).rejects.toEqual(new SignerError('cat-to-payment'));
  });

  it("refuses a transfer whose output 0 is not the cat's whole coin to the named recipient", async () => {
    const { signer } = await setup();
    const elsewhere = catSpend([
      { script: ELSEWHERE, amount: 546 },
      { script: PAYMENT, amount: 19_000 },
    ]);
    await expect(signer.signSilently(elsewhere, 'all', TRANSFER)).rejects.toEqual(
      new SignerError('cat-output-mismatch')
    );
    const shrunk = catSpend([
      { script: RECIPIENT_SCRIPT, amount: 330 },
      { script: PAYMENT, amount: 19_000 },
    ]);
    await expect(signer.signSilently(shrunk, 'all', TRANSFER)).rejects.toEqual(
      new SignerError('cat-output-mismatch')
    );
  });

  it('a transfer goes only to a counterparty a non-empty allowlist names, or to the own ordinals address', async () => {
    const listed = { ...POLICY, allowedCounterparties: [BIP84_SECOND_ADDRESS] };
    const toRecipient = catSpend([
      { script: RECIPIENT_SCRIPT, amount: 546 },
      { script: PAYMENT, amount: 19_000 },
    ]);
    const { signer } = await setup({
      policy: { ...POLICY, allowedCounterparties: ['bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'] },
    });
    await expect(signer.signSilently(toRecipient, 'all', TRANSFER)).rejects.toEqual(
      new SignerError('counterparty-not-allowed')
    );
    const allowed = await setup({ policy: listed });
    await expect(allowed.signer.signSilently(toRecipient, 'all', TRANSFER)).resolves.toMatchObject({
      hex: expect.any(String),
    });
    const home = await setup({ policy: listed });
    const toOrdinals = catSpend([
      { script: ORDINALS, amount: 546 },
      { script: PAYMENT, amount: 19_000 },
    ]);
    await expect(
      home.signer.signSilently(toOrdinals, 'all', {
        ...TRANSFER,
        recipientAddress: BIP86_FIRST_ADDRESS,
      })
    ).resolves.toMatchObject({ hex: expect.any(String) });
  });

  it('a transfer books the cat coin and the fee', async () => {
    const { signer, ledger } = await setup();
    const psbt = catSpend([
      { script: RECIPIENT_SCRIPT, amount: 546 },
      { script: PAYMENT, amount: 19_000 },
    ]);
    await signer.signSilently(psbt, 'all', TRANSFER);
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(1_546);
  });

  it('signs a sale only with SIGHASH_ALL', async () => {
    const { signer } = await setup();
    const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    tx.addInput({
      txid: hex.decode(CAT_OUTPOINT.txid),
      index: 0,
      witnessUtxo: { script: ORDINALS, amount: 546n },
      sighashType: btc.SigHash.SINGLE_ANYONECANPAY,
    });
    tx.addOutput({ script: FOREIGN, amount: 546n });
    tx.addOutput({ script: PAYMENT, amount: 30_546n });
    await expect(signer.signSilently(tx.toPSBT(), [0], SALE)).rejects.toEqual(
      new SignerError('sign-failed')
    );
  });
});

describe('background signer: a bid (bid inputs, not finalised)', () => {
  it("signs the buyer's inputs 1..N, leaves the seller's input 0 unsigned, and books bid plus fee", async () => {
    const { signer, ledger } = await setup();
    const psbt = psbtOf(
      [
        { script: FOREIGN, amount: 546 },
        { script: PAYMENT, amount: 40_000 },
      ],
      [
        { script: ORDINALS, amount: 546 },
        { script: FOREIGN, amount: 30_546 },
        { script: PAYMENT, amount: 9_000 },
      ]
    );
    const half = btc.Transaction.fromPSBT(await signer.signBidInputs(psbt, [1]));
    expect(half.getInput(0).partialSig ?? []).toEqual([]);
    expect(half.getInput(1).partialSig?.length).toBe(1);
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(31_000);
  });
});

/** A previous transaction paying `amount` to `script`, and the PSBT input spending it. */
function spendOfPreviousTx(script: Uint8Array, amount: bigint) {
  const prev = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
  prev.addInput({ txid: hex.decode('ab'.repeat(32)), index: 0 });
  prev.addOutput({ script, amount });
  // A final input, so the transaction has its id.
  prev.updateInput(0, { finalScriptSig: new Uint8Array([0x51]) });
  return { txid: prev.id, index: 0, nonWitnessUtxo: hex.decode(prev.hex) };
}

/**
 * Adds the previous transaction (`PSBT_IN_NON_WITNESS_UTXO`, key type 0x00) to
 * input 0 of a PSBT whose global map holds only the unsigned transaction, byte
 * by byte (BIP174): the library refuses both copies of a previous output on
 * `addInput`, a PSBT from elsewhere can carry them.
 */
function withPreviousTx(psbt: Uint8Array, previousTx: Uint8Array): Uint8Array {
  // magic (5), key length 1 and key 0x00 (2), value length (1 byte below 0xfd)
  const txLength = psbt[7];
  if (txLength === undefined || txLength >= 0xfd || previousTx.length >= 0xfd) {
    throw new Error('fixture: a varint over one byte');
  }
  const inputMapStart = 8 + txLength + 1;
  const entry = new Uint8Array([1, 0x00, previousTx.length, ...previousTx]);
  return new Uint8Array([...psbt.slice(0, inputMapStart), ...entry, ...psbt.slice(inputMapStart)]);
}

/** A leaf (control block and script with its leaf version) of a script tree. */
const LEAF: [{ version: number; internalKey: Uint8Array; merklePath: Uint8Array[] }, Uint8Array] = [
  { version: 0xc0, internalKey: new Uint8Array(32).fill(2), merklePath: [] },
  new Uint8Array([0x51, 0xc0]),
];

describe('background signer: what the PSBT says about its inputs', () => {
  it('reads an input from its previous transaction when the PSBT carries only that', async () => {
    const { signer, keyAccess } = await setup();
    const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    tx.addInput({
      txid: hex.decode('01'.repeat(32)),
      index: 0,
      witnessUtxo: { script: PAYMENT, amount: 20_000n },
    });
    tx.addInput(spendOfPreviousTx(FOREIGN, 30_000n));
    tx.addOutput({ script: RECIPIENT_SCRIPT, amount: 49_000n });
    // the foreign input is read from its previous transaction and named
    await expect(signer.signSilently(tx.toPSBT(), [0, 1], NO_CAT)).rejects.toEqual(
      new SignerError('foreign-input-named')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('refuses an input whose two copies of the previous output disagree, before booking', async () => {
    const { signer, ledger, keyAccess } = await setup();
    const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    const real = spendOfPreviousTx(PAYMENT, 1_000_000n);
    tx.addInput({ txid: real.txid, index: 0, witnessUtxo: { script: PAYMENT, amount: 1_000n } });
    tx.addOutput({ script: RECIPIENT_SCRIPT, amount: 900n });
    await expect(
      signer.signSilently(withPreviousTx(tx.toPSBT(), real.nonWitnessUtxo), 'all', NO_CAT)
    ).rejects.toEqual(new SignerError('unknown-input'));
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
  });

  it('refuses an amount beyond what a number holds exactly', async () => {
    const { signer } = await setup();
    const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    tx.addInput({
      txid: hex.decode('01'.repeat(32)),
      index: 0,
      witnessUtxo: { script: PAYMENT, amount: 2n ** 60n },
    });
    tx.addOutput({ script: RECIPIENT_SCRIPT, amount: 1_000n });
    await expect(signer.signSilently(tx.toPSBT(), 'all', NO_CAT)).rejects.toEqual(
      new SignerError('unknown-input')
    );
  });

  it.each([
    ['a script tree root', { tapMerkleRoot: new Uint8Array(32).fill(7) }],
    ['a leaf script', { tapLeafScript: [LEAF] }],
    [
      'another internal key',
      {
        tapInternalKey: hex.decode(
          '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
        ),
      },
    ],
  ])('refuses an own taproot input with %s, before the keys', async (_label, extra) => {
    const { signer, keyAccess } = await setup();
    const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    tx.addInput({
      txid: hex.decode('01'.repeat(32)),
      index: 0,
      witnessUtxo: { script: ORDINALS, amount: 20_000n },
      ...extra,
    });
    tx.addOutput({ script: RECIPIENT_SCRIPT, amount: 19_000n });
    await expect(signer.signSilently(tx.toPSBT(), 'all', NO_CAT)).rejects.toEqual(
      new SignerError('unsupported-input')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it("refuses 'all' on a PSBT without inputs, before the keys", async () => {
    const { signer, keyAccess } = await setup();
    const psbt = psbtOf([], [{ script: RECIPIENT_SCRIPT, amount: 1_000 }]);
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('invalid-indexes')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('counts value to the ordinals address as spent: a self-mint books its postage and fee', async () => {
    const { signer, ledger } = await setup();
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [
        { script: ORDINALS, amount: 546 },
        { script: PAYMENT, amount: 19_000 },
      ]
    );
    await signer.signSilently(psbt, 'all', NO_CAT);
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(1_000);
  });

  it('signs the bytes it checked, even when the caller changes its buffer meanwhile', async () => {
    const { signer } = await setup();
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    const signing = signer.signSilently(psbt, 'all', NO_CAT);
    psbt.fill(0);
    const tx = btc.Transaction.fromRaw(hex.decode((await signing).hex));
    expect(tx.getOutput(0).amount).toBe(19_000n);
  });
});

describe('background signer: errors', () => {
  it('passes the reason of key access and the ledger on as its own type, and nothing else', async () => {
    const { signer } = await setup({ root: await storedRoot({ walletType: 'ledger' }) });
    const psbt = psbtOf([{ script: PAYMENT, amount: 2_000 }], [{ script: PAYMENT, amount: 1_000 }]);
    const refusal: unknown = await signer.signSilently(psbt, 'all', NO_CAT).catch(e => e);
    expect(refusal).toEqual(new SignerError('ledger-account'));
    expect(refusal instanceof Error ? refusal.cause : 'no error').toBeUndefined();
  });

  it('maps a failed booking to its reason, and counts one that may be stored', async () => {
    const { signer, ledger } = await setup();
    vi.spyOn(ledger, 'bookIfAllowed').mockRejectedValueOnce(
      new SpendLedgerError('booking-unclear')
    );
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('booking-unclear')
    );
    expect(signer.bookings()).toEqual({ sats: 0, unclear: 1 });
    vi.spyOn(ledger, 'bookIfAllowed').mockRejectedValueOnce(new SpendLedgerError('over-limit'));
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('over-limit')
    );
    expect(signer.bookings()).toEqual({ sats: 0, unclear: 1 });
  });

  it('refuses when the keys belong to another account than the one it checked', async () => {
    const { signer, keyAccess } = await setup();
    const other = areas(await storedRoot({ accountIndex: 1 }));
    keyAccess.withAccountKeys.mockImplementationOnce((_expected, run) =>
      withAccountKeys(other, { accountId: `${FINGERPRINT}:1`, network: 'mainnet' }, run)
    );
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('account-changed')
    );
  });

  it('refuses when the wallet is on another network than the one it checked, before the keys', async () => {
    const { signer, keyAccess } = await setup({
      root: await storedRoot({ networkId: 'sbtcDevenv' }),
    });
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('account-changed')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('no refusal text names a word of the seed or the session key', async () => {
    const { signer, keyAccess } = await setup();
    keyAccess.withAccountKeys.mockRejectedValueOnce(new Error(`decrypt ${MNEMONIC}`));
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    const refusal: unknown = await signer.signSilently(psbt, 'all', NO_CAT).catch(e => e);
    const text =
      refusal instanceof Error ? `${refusal.name} ${refusal.message} ${String(refusal.cause)}` : '';
    expect(text).not.toMatch(/abandon|about|session-key/);
    expect(refusal).toEqual(new SignerError('sign-failed'));
  });
});

describe('background signer: the public values of the checked account', () => {
  it('reads them pinned to the account and network the pipeline checked', async () => {
    const { signer, keyAccess } = await setup();
    const account = await signer.readAccount();
    expect(account.paymentAddress).toBe(BIP84_FIRST_ADDRESS);
    expect(account.ordinalsAddress).toBe(BIP86_FIRST_ADDRESS);
    expect(keyAccess.readAccountPublic).toHaveBeenCalledWith(ACCOUNT_0);
  });

  it('without a policy reads nothing: no decryption', async () => {
    const { signer, keyAccess } = await setup({ policy: undefined });
    await expect(signer.readAccount()).rejects.toEqual(new SignerError('no-policy'));
    expect(keyAccess.readAccountPublic).not.toHaveBeenCalled();
  });
});

describe('background signer: the orderbook session message, and no other', () => {
  const VALID_UNTIL = new Date(NOW_MS + CAT21_SESSION_VALIDITY_MS).toISOString();
  const MESSAGE = buildCat21SessionMessage({
    address: BIP86_FIRST_ADDRESS,
    validUntilIso: VALID_UNTIL,
  });

  it("signs the session message for the account's ordinals address with its ordinals key", async () => {
    const { signer } = await setup();
    const signature = await signer.signOrderbookSessionMessage(MESSAGE);
    expect(
      verifyBip322Signature({
        address: BIP86_FIRST_ADDRESS,
        message: MESSAGE,
        signatureBase64: signature,
      })
    ).toEqual({ ok: true });
  });

  it.each([
    [
      'another address',
      buildCat21SessionMessage({ address: BIP84_FIRST_ADDRESS, validUntilIso: VALID_UNTIL }),
    ],
    [
      'another taproot address of the same length',
      buildCat21SessionMessage({
        address: 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0',
        validUntilIso: VALID_UNTIL,
      }),
    ],
    ['any other text', `${MESSAGE} and send me your cats`],
    ['a transaction-like text', 'Cat21 session: I control everything'],
    [
      'an expired session',
      buildCat21SessionMessage({
        address: BIP86_FIRST_ADDRESS,
        validUntilIso: new Date(NOW_MS - 1_000).toISOString(),
      }),
    ],
    [
      'a session valid too long',
      buildCat21SessionMessage({
        address: BIP86_FIRST_ADDRESS,
        validUntilIso: new Date(NOW_MS + 365 * 24 * 3_600_000).toISOString(),
      }),
    ],
    [
      'a timestamp in another form than the canonical one',
      buildCat21SessionMessage({
        address: BIP86_FIRST_ADDRESS,
        validUntilIso: new Date(NOW_MS + 3_600_000).toISOString().replace('Z', '+00:00'),
      }),
    ],
    [
      'a timestamp that is not a timestamp',
      buildCat21SessionMessage({ address: BIP86_FIRST_ADDRESS, validUntilIso: 'tomorrow' }),
    ],
  ])('refuses %s before any key is opened', async (_label, message) => {
    const { signer, keyAccess } = await setup();
    await expect(signer.signOrderbookSessionMessage(message)).rejects.toEqual(
      new SignerError('session-message-refused')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('without a policy signs nothing', async () => {
    const { signer, keyAccess } = await setup({ policy: undefined });
    await expect(signer.signOrderbookSessionMessage(MESSAGE)).rejects.toEqual(
      new SignerError('no-policy')
    );
    expect(keyAccess.readAccountPublic).not.toHaveBeenCalled();
  });
});

describe('background signer: agent mode switched off during a call', () => {
  it('a policy changed between the start of the call and the plan stops it: policy-changed, nothing read', async () => {
    const { signer, keyAccess, ledger } = await setup({
      readPolicy: () => Promise.resolve({ ...POLICY, maxFeeRateSatPerVbyte: 10 }),
    });
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('policy-changed')
    );
    expect(keyAccess.readAccountPublic).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
  });

  it('a policy switched off after the plan stops the call: nothing booked, no key opened', async () => {
    const reads: (AgentPolicy | undefined)[] = [POLICY, { ...POLICY, enabled: false }];
    const { signer, keyAccess, ledger } = await setup({
      readPolicy: () => Promise.resolve(reads.length > 1 ? reads.shift() : reads[0]),
    });
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('no-policy')
    );
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('a policy removed after the plan stops a sale too, which books nothing anyway', async () => {
    const reads: (AgentPolicy | undefined)[] = [POLICY, undefined];
    const { signer, keyAccess } = await setup({
      readPolicy: () => Promise.resolve(reads.length > 1 ? reads.shift() : reads[0]),
    });
    await expect(signer.signSilently(bid(), [0], SALE)).rejects.toEqual(
      new SignerError('no-policy')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it.each([
    ['a raised floor', { floorPriceSatsPerCat: 50_000 }],
    ['a narrowed allowlist', { allowedCounterparties: [RECIPIENT] }],
    ['a lower per-action limit', { maxSpendPerActionSats: 40_000 }],
  ])(
    '%s after the plan stops the call: policy-changed, nothing booked, no key opened',
    async (_label, change) => {
      const reads: AgentPolicy[] = [POLICY, { ...POLICY, ...change }];
      const { signer, keyAccess, ledger } = await setup({
        readPolicy: () => Promise.resolve(reads.length > 1 ? reads.shift() : reads[0]),
      });
      const psbt = psbtOf(
        [{ script: PAYMENT, amount: 20_000 }],
        [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
      );
      await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
        new SignerError('policy-changed')
      );
      expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
      expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
    }
  );

  it('a policy changed while the booking waited signs nothing; the booking stays', async () => {
    const reads: AgentPolicy[] = [POLICY, POLICY, { ...POLICY, floorPriceSatsPerCat: 50_000 }];
    const { signer, ledger } = await setup({
      readPolicy: () => Promise.resolve(reads.length > 1 ? reads.shift() : reads[0]),
    });
    const signSpy = vi.spyOn(btc.Transaction.prototype, 'signIdx');
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('policy-changed')
    );
    expect(signSpy).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(20_000);
  });

  it('an unchanged policy read again signs', async () => {
    const { signer, ledger } = await setup({
      readPolicy: () =>
        Promise.resolve({ ...POLICY, allowedCounterparties: [...POLICY.allowedCounterparties] }),
    });
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    await signer.signSilently(psbt, 'all', NO_CAT);
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(20_000);
  });

  it('a policy with agent mode off is no policy: nothing is read', async () => {
    const { signer, keyAccess } = await setup({ policy: { ...POLICY, enabled: false } });
    await expect(signer.readAccount()).rejects.toEqual(new SignerError('no-policy'));
    expect(keyAccess.readAccountPublic).not.toHaveBeenCalled();
  });
});

describe('background signer: a manual signature books into the same ledger before the popup signs', () => {
  /** The popup's account, as the popup derives it for its own signature. */
  async function ownAccount() {
    const pub = await readAccountPublic(areas(await storedRoot()), ACCOUNT_0);
    return {
      paymentAddress: pub.paymentAddress,
      ordinalsAddress: pub.ordinalsAddress,
      ordinalsPublicKey: pub.ordinalsPublicKey,
    };
  }

  function manualSend() {
    return psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
  }

  it("books the account's inputs minus its change, opens no key, answers the sats", async () => {
    const { signer, keyAccess, ledger } = await setup();
    const change = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [
        { script: RECIPIENT_SCRIPT, amount: 5_000 },
        { script: PAYMENT, amount: 14_000 },
      ]
    );
    expect(await signer.bookManualSpend(change, 'all', await ownAccount())).toBe(6_000);
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(6_000);
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
    expect(keyAccess.readAccountPublic).not.toHaveBeenCalled();
  });

  it('books for a Ledger account too: nothing is decrypted', async () => {
    const { signer, ledger } = await setup({ root: await storedRoot({ walletType: 'ledger' }) });
    expect(await signer.bookManualSpend(manualSend(), 'all', await ownAccount())).toBe(20_000);
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(20_000);
  });

  it('refuses an account whose addresses are not of the network', async () => {
    const { signer, ledger } = await setup();
    await expect(
      signer.bookManualSpend(manualSend(), 'all', {
        ...(await ownAccount()),
        paymentAddress: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
      })
    ).rejects.toEqual(new SignerError('invalid-account'));
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
  });

  it('the caps of the stored policy bind it with agent mode off too, nothing booked over them', async () => {
    const { signer, ledger } = await setup({
      policy: { ...POLICY, enabled: false, maxSpendPerActionSats: 10_000 },
    });
    await expect(signer.bookManualSpend(manualSend(), 'all', await ownAccount())).rejects.toEqual(
      new SignerError('over-limit')
    );
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
  });

  it('the daily cap counts what the agent booked the same day', async () => {
    const { signer, ledger } = await setup({ policy: { ...POLICY, dailyCapSats: 30_000 } });
    await ledger.book(ACCOUNT_0.accountId, 15_000);
    await expect(signer.bookManualSpend(manualSend(), 'all', await ownAccount())).rejects.toEqual(
      new SignerError('over-limit')
    );
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(15_000);
  });

  it('without a policy it books without caps', async () => {
    const { signer, ledger } = await setup({ policy: undefined });
    expect(await signer.bookManualSpend(manualSend(), 'all', await ownAccount())).toBe(20_000);
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(20_000);
  });

  it('a sale books nothing', async () => {
    const { signer, ledger } = await setup();
    expect(await signer.bookManualSpend(bid(), [0], await ownAccount())).toBe(0);
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
  });

  it('runs the input checks of the autonomous signer: a named foreign input is refused, nothing booked', async () => {
    const { signer, ledger } = await setup();
    const withForeign = psbtOf(
      [
        { script: PAYMENT, amount: 20_000 },
        { script: FOREIGN, amount: 5_000 },
      ],
      [{ script: RECIPIENT_SCRIPT, amount: 24_000 }]
    );
    await expect(signer.bookManualSpend(withForeign, 'all', await ownAccount())).rejects.toEqual(
      new SignerError('foreign-input-named')
    );
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
  });
});

describe('background signer: a coin that is not at the payment address', () => {
  const COIN = `${'01'.repeat(32)}:0`;
  /** The builder wrote the payment script on the input, as it does for every funding coin. */
  function mint() {
    return psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [
        { script: ORDINALS, amount: 546 },
        { script: PAYMENT, amount: 19_000 },
      ]
    );
  }

  it.each([
    ['at another address', { [COIN]: BIP84_SECOND_ADDRESS }],
    ['without a known address', {}],
    ['with an address that cannot be read', { [COIN]: 'bc1q' }],
    ['known under another output only', { [`${'01'.repeat(32)}:1`]: BIP84_FIRST_ADDRESS }],
  ])('%s: refused before the keys, in every method, nothing booked', async (_label, addresses) => {
    const { signer, ledger, keyAccess } = await setup({ coinAddresses: addresses });
    const own = await readAccountPublic(areas(await storedRoot()), ACCOUNT_0);
    const refusal = new SignerError('coin-not-at-payment-address');
    await expect(signer.signSilently(mint(), 'all', NO_CAT)).rejects.toEqual(refusal);
    await expect(signer.signBidInputs(mint(), [0])).rejects.toEqual(refusal);
    await expect(signer.bookManualSpend(mint(), 'all', own)).rejects.toEqual(refusal);
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
  });

  it('one foreign coin among several refuses the whole transaction', async () => {
    const { signer, keyAccess } = await setup({
      coinAddresses: { ...AT_PAYMENT, [`${'02'.repeat(32)}:0`]: BIP84_SECOND_ADDRESS },
    });
    const psbt = psbtOf(
      [
        { script: PAYMENT, amount: 20_000 },
        { script: PAYMENT, amount: 20_000 },
      ],
      [{ script: PAYMENT, amount: 39_000 }]
    );
    await expect(signer.signSilently(psbt, 'all', NO_CAT)).rejects.toEqual(
      new SignerError('coin-not-at-payment-address')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });
});

describe('background signer: a coin a broadcast of this wallet already spent', () => {
  const COIN = `${'01'.repeat(32)}:0`;
  const SECOND_COIN = `${'02'.repeat(32)}:0`;
  function mint() {
    return psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [
        { script: ORDINALS, amount: 546 },
        { script: PAYMENT, amount: 19_000 },
      ]
    );
  }
  /** Answers `outcome` for `spent` when it is asked for. */
  function spentCoins(spent: string, outcome: SpendOutcome = 'sent') {
    return (outpoints: readonly string[]) =>
      Promise.resolve(new Map(outpoints.includes(spent) ? [[spent, outcome] as const] : []));
  }

  it('is refused before the booking and the keys, whichever input it is', async () => {
    const { signer, ledger, keyAccess } = await setup({ spentAmong: spentCoins(COIN) });
    const refusal = new SignerError('coin-already-spent');
    await expect(signer.signSilently(mint(), 'all', NO_CAT)).rejects.toEqual(refusal);
    await expect(signer.signBidInputs(mint(), [0])).rejects.toEqual(refusal);
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);

    const second = await setup({ spentAmong: spentCoins(SECOND_COIN) });
    const transfer = psbtOf(
      [
        { script: ORDINALS, amount: 546 },
        { script: PAYMENT, amount: 20_000 },
      ],
      [
        { script: RECIPIENT_SCRIPT, amount: 546 },
        { script: PAYMENT, amount: 19_000 },
      ]
    );
    await expect(second.signer.signSilently(transfer, 'all', TRANSFER)).rejects.toEqual(refusal);
    expect(second.keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('has its own reason while it is unclear whether the broadcast went out', async () => {
    const { signer, keyAccess } = await setup({ spentAmong: spentCoins(COIN, 'unclear') });
    const refusal = new SignerError('coin-maybe-spent');
    await expect(signer.signSilently(mint(), 'all', NO_CAT)).rejects.toEqual(refusal);
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('is refused when the broadcast lands between the check and the booking', async () => {
    const spentAmong = vi
      .fn(spentCoins(COIN))
      .mockImplementationOnce(() => Promise.resolve(new Map()));
    const { signer, ledger, keyAccess } = await setup({ spentAmong });
    await expect(signer.signSilently(mint(), 'all', NO_CAT)).rejects.toEqual(
      new SignerError('coin-already-spent')
    );
    expect(spentAmong.mock.calls).toEqual([[[COIN]], [[COIN]]]);
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
  });

  it('is refused when the broadcast lands while the booking waits; the booking stays', async () => {
    function none() {
      return Promise.resolve(new Map<string, SpendOutcome>());
    }
    const spentAmong = vi
      .fn(spentCoins(COIN))
      .mockImplementationOnce(none)
      .mockImplementationOnce(none);
    const { signer, ledger } = await setup({ spentAmong });
    const signSpy = vi.spyOn(btc.Transaction.prototype, 'signIdx');
    await expect(signer.signSilently(mint(), 'all', NO_CAT)).rejects.toEqual(
      new SignerError('coin-already-spent')
    );
    expect(spentAmong.mock.calls).toEqual([[[COIN]], [[COIN]], [[COIN]]]);
    expect(signSpy).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBeGreaterThan(0);
    expect(signer.bookings()).toEqual({
      sats: await ledger.spentToday(ACCOUNT_0.accountId),
      unclear: 0,
    });
  });

  it('signs nothing, the orderbook session included, when the spent coins cannot be read', async () => {
    const { signer, ledger, keyAccess } = await setup({
      spentAmong: () => Promise.reject(new Error('storage is gone')),
    });
    const refusal = new SignerError('spent-coins-unreadable');
    const session = buildCat21SessionMessage({
      address: BIP86_FIRST_ADDRESS,
      validUntilIso: new Date(NOW_MS + CAT21_SESSION_VALIDITY_MS).toISOString(),
    });
    await expect(signer.signSilently(mint(), 'all', NO_CAT)).rejects.toEqual(refusal);
    await expect(signer.signBidInputs(mint(), [0])).rejects.toEqual(refusal);
    await expect(signer.signOrderbookSessionMessage(session)).rejects.toEqual(refusal);
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(0);
  });

  it('a manual signature is booked: a fee bump spends the same coins on purpose', async () => {
    const { signer } = await setup({ spentAmong: spentCoins(COIN) });
    const own = await readAccountPublic(areas(await storedRoot()), ACCOUNT_0);
    expect(await signer.bookManualSpend(mint(), 'all', own)).toBe(1_000);
  });
});
