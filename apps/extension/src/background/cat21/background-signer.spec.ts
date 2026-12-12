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
import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SignerError, createBackgroundSigner } from './background-signer';
import {
  type AccountSigning,
  type ExpectedAccount,
  readAccountPublic,
  withAccountKeys,
} from './key-access';
import { SpendLedgerError, createSpendLedger } from './spend-ledger';

const ACCOUNT_0 = { accountId: `${FINGERPRINT}:0`, network: 'mainnet' as const };
const PAYMENT = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP84_FIRST_ADDRESS));
const ORDINALS = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP86_FIRST_ADDRESS));
const FOREIGN = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP84_SECOND_ADDRESS));
const RECIPIENT = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';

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
  /** Already final, as a buyer's inputs are in an offer the seller accepts. */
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

const RECIPIENT_SCRIPT = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(RECIPIENT));

async function setup(opts: { policy?: AgentPolicy | undefined; root?: unknown } = {}) {
  const { session, local } = areas(opts.root ?? (await storedRoot()));
  const keys = { session, local };
  const keyAccess = {
    readAccountPublic: vi.fn((expected: ExpectedAccount) => readAccountPublic(keys, expected)),
    withAccountKeys: vi.fn(
      (expected: ExpectedAccount, run: (account: AccountSigning) => Promise<btc.Transaction>) =>
        withAccountKeys(keys, expected, run)
    ),
  };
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
    policy: () => ('policy' in opts ? opts.policy : POLICY),
  });
  return { signer, keyAccess, ledger };
}

describe('background signer: a wallet-built transaction (mint, transfer)', () => {
  it("signs every input as the explicit list of the account's inputs and returns the final transaction", async () => {
    const { signer, keyAccess } = await setup();
    const signSpy = vi.spyOn(btc.Transaction.prototype, 'signIdx');
    const psbt = psbtOf(
      [
        { script: PAYMENT, amount: 20_000 },
        { script: ORDINALS, amount: 546 },
      ],
      [
        { script: RECIPIENT_SCRIPT, amount: 546 },
        { script: PAYMENT, amount: 19_000 },
      ]
    );
    const signed = await signer.signSilently(psbt, 'all');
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
    await signer.signSilently(psbt, 'all');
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
    await expect(signer.signSilently(psbt, 'all')).rejects.toEqual(new SignerError('sign-failed'));
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(20_000);
  });

  it('refuses a transaction over the per-action limit before it touches the keys, and books nothing', async () => {
    const { signer, ledger, keyAccess } = await setup();
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 60_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 59_000 }]
    );
    await expect(signer.signSilently(psbt, 'all')).rejects.toEqual(new SignerError('over-limit'));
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
    await expect(signer.signSilently(psbt, 'all')).rejects.toEqual(new SignerError('over-limit'));
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(70_000);
  });

  it('refuses without a policy for the account', async () => {
    const { signer, keyAccess } = await setup({ policy: undefined });
    const psbt = psbtOf([{ script: PAYMENT, amount: 2_000 }], [{ script: PAYMENT, amount: 1_000 }]);
    await expect(signer.signSilently(psbt, 'all')).rejects.toEqual(new SignerError('no-policy'));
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
    await expect(signer.signSilently(psbt, 'all')).rejects.toEqual(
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
    await expect(signer.signSilently(psbt, 'all')).rejects.toEqual(
      new SignerError('unknown-input')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it.each([[[-1]], [[1]], [[0, 0]], [[0.5]], [[]]])('refuses the input list %j', async indexes => {
    const { signer, keyAccess } = await setup();
    const psbt = psbtOf([{ script: PAYMENT, amount: 2_000 }], [{ script: PAYMENT, amount: 1_000 }]);
    await expect(signer.signSilently(psbt, indexes)).rejects.toEqual(
      new SignerError('invalid-indexes')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it('refuses a PSBT it cannot read', async () => {
    const { signer } = await setup();
    await expect(signer.signSilently(new Uint8Array([1, 2, 3]), 'all')).rejects.toEqual(
      new SignerError('invalid-psbt')
    );
  });
});

describe('background signer: a buyer-built offer the seller accepts (accept_bid)', () => {
  function offer(extra: Input[] = []) {
    return psbtOf(
      [
        { script: ORDINALS, amount: 546 },
        { script: FOREIGN, amount: 50_000, final: true },
        ...extra,
      ],
      [
        { script: FOREIGN, amount: 546 },
        { script: PAYMENT, amount: 30_546 },
        { script: FOREIGN, amount: 19_000 },
      ]
    );
  }

  it("signs only the seller's input 0, leaves the buyer's alone, and books nothing for a sale", async () => {
    const { signer, ledger } = await setup();
    const booked = vi.spyOn(ledger, 'bookIfAllowed');
    const signSpy = vi.spyOn(btc.Transaction.prototype, 'signIdx');
    const signed = await signer.signSilently(offer(), [0]);
    expect(btc.Transaction.fromRaw(hex.decode(signed.hex)).inputsLength).toBe(2);
    expect(signSpy.mock.calls.map(call => call[1])).toEqual([0]);
    expect(booked).not.toHaveBeenCalled();
  });

  it('refuses an offer that names another input of this wallet, before the keys are touched', async () => {
    const { signer, keyAccess } = await setup();
    await expect(
      signer.signSilently(offer([{ script: PAYMENT, amount: 10_000 }]), [0])
    ).rejects.toEqual(new SignerError('own-input-not-named'));
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it("refuses to sign the buyer's input", async () => {
    const { signer, keyAccess } = await setup();
    await expect(signer.signSilently(offer(), [0, 1])).rejects.toEqual(
      new SignerError('foreign-input-named')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });
});

describe('background signer: a bid (buy-offer inputs, not finalised)', () => {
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
    const half = btc.Transaction.fromPSBT(await signer.signBuyOfferInputs(psbt, [1]));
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
    await expect(signer.signSilently(tx.toPSBT(), [0, 1])).rejects.toEqual(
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
      signer.signSilently(withPreviousTx(tx.toPSBT(), real.nonWitnessUtxo), 'all')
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
    await expect(signer.signSilently(tx.toPSBT(), 'all')).rejects.toEqual(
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
    await expect(signer.signSilently(tx.toPSBT(), 'all')).rejects.toEqual(
      new SignerError('unsupported-input')
    );
    expect(keyAccess.withAccountKeys).not.toHaveBeenCalled();
  });

  it("refuses 'all' on a PSBT without inputs, before the keys", async () => {
    const { signer, keyAccess } = await setup();
    const psbt = psbtOf([], [{ script: RECIPIENT_SCRIPT, amount: 1_000 }]);
    await expect(signer.signSilently(psbt, 'all')).rejects.toEqual(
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
    await signer.signSilently(psbt, 'all');
    expect(await ledger.spentToday(ACCOUNT_0.accountId)).toBe(1_000);
  });

  it('signs the bytes it checked, even when the caller changes its buffer meanwhile', async () => {
    const { signer } = await setup();
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    const signing = signer.signSilently(psbt, 'all');
    psbt.fill(0);
    const tx = btc.Transaction.fromRaw(hex.decode((await signing).hex));
    expect(tx.getOutput(0).amount).toBe(19_000n);
  });
});

describe('background signer: errors', () => {
  it('passes the reason of key access and the ledger on as its own type, and nothing else', async () => {
    const { signer } = await setup({ root: await storedRoot({ walletType: 'ledger' }) });
    const psbt = psbtOf([{ script: PAYMENT, amount: 2_000 }], [{ script: PAYMENT, amount: 1_000 }]);
    const refusal: unknown = await signer.signSilently(psbt, 'all').catch(e => e);
    expect(refusal).toEqual(new SignerError('ledger-account'));
    expect(refusal instanceof Error ? refusal.cause : 'no error').toBeUndefined();
  });

  it('maps a failed booking to its reason', async () => {
    const { signer, ledger } = await setup();
    vi.spyOn(ledger, 'bookIfAllowed').mockRejectedValueOnce(new SpendLedgerError('persist-failed'));
    const psbt = psbtOf(
      [{ script: PAYMENT, amount: 20_000 }],
      [{ script: RECIPIENT_SCRIPT, amount: 19_000 }]
    );
    await expect(signer.signSilently(psbt, 'all')).rejects.toEqual(
      new SignerError('persist-failed')
    );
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
    await expect(signer.signSilently(psbt, 'all')).rejects.toEqual(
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
    await expect(signer.signSilently(psbt, 'all')).rejects.toEqual(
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
    const refusal: unknown = await signer.signSilently(psbt, 'all').catch(e => e);
    const text =
      refusal instanceof Error ? `${refusal.name} ${refusal.message} ${String(refusal.cause)}` : '';
    expect(text).not.toMatch(/abandon|about|session-key/);
    expect(refusal).toEqual(new SignerError('sign-failed'));
  });
});
