// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { renderHook } from '@testing-library/react';
import {
  type EsploraAnswer,
  type EsploraOutput,
  esploraTxFetch,
  txidNamed,
} from '@tests/unit/esplora-tx-fetch';
import { handEncodedPsbt } from '@tests/unit/hand-encoded-psbt';
import {
  fingerprint,
  foreignKey,
  psbtOf,
  secondAccountKeys,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
  walletWrapper,
} from '@tests/unit/psbt-signing-wallet';
import { sendingWorker } from '@tests/unit/sending-worker';
import { onBuiltIn } from '@tests/unit/sent-on';
import { addressOnMainnet, shownRequest } from '@tests/unit/shown-request';
import { messageCoin, messageOutput } from '@tests/unit/signed-message';
import { Psbt } from 'bitcoinjs-lib';
import AppClient from 'ledger-bitcoin';

import { getPsbtTxInputs } from '@leather.io/bitcoin';
import { WalletDefaultNetworkConfigurationIds } from '@leather.io/models';

import { UNLOCK_ID_KEY } from '@shared/storage/unlocked-key';
import { openStoredWallet } from '@shared/storage/wallet-of-window';

import { lockedText } from '@app/common/nothing-signed';
import { useSignLedgerBitcoinTx } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';
import { keepUnlockId, unlockIdOf } from '@app/store/unlock-id';
import type { CoinSpender } from '@background/cat21/outspend-read';

import { coinOnNetworkCopy } from '../coin-on-network';
import { coinStandingCopy, nothingSpent } from '../coin-standing';
import { type SigningRequest, signingPlanCopy } from '../psbt-signing-plan';
import type { RequestApproval, ShownRequest } from '../psbt-signing.types';
import { RequestClosedError } from '../request-closed-error';
import type { AmountGroup } from '../signed-amounts';
import { nothingShown, signedAsShownCopy } from '../signed-as-shown';
import { addressesFailed } from './addresses-in-time';
import { usePsbtSigner } from './use-psbt-signer';

const spenders =
  vi.fn<
    (bitcoinUrl: string, outpoints: readonly string[]) => Promise<Map<string, CoinSpender | null>>
  >();
let worker: ReturnType<typeof sendingWorker>;
const mocks = vi.hoisted(() => ({
  toDevice: vi.fn(),
  listen: vi.fn(),
  getTransactionHex: vi.fn(),
  highestUsedIndices: vi.fn(),
}));
// No scan ran yet: the wallet knows its addresses from its keys alone.
vi.mock('@leather.io/services', async importOriginal => ({
  ...(await importOriginal<object>()),
  getAddressScanService: () => ({ highestUsedIndices: mocks.highestUsedIndices }),
}));
vi.mock('@app/common/initial-search-params', () => ({
  initialSearchParams: new URLSearchParams(),
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@app/features/ledger/hooks/use-ledger-navigate', () => ({
  useLedgerNavigate: () => ({ toConnectAndSignBitcoinTransactionStep: mocks.toDevice }),
}));
vi.mock('@app/features/ledger/flows/bitcoin-tx-signing/bitcoin-tx-signing-event-listeners', () => ({
  listenForBitcoinTxLedgerSigning: mocks.listen,
}));
vi.mock('@app/query/bitcoin/clients/bitcoin-client', () => ({
  useBitcoinClient: () => ({
    transactionsApi: { getBitcoinTransactionHex: mocks.getTransactionHex },
  }),
}));

const txid = 'ab'.repeat(32);
const amount = 5_000n;
const segwitScript = segwitPayment().script;
const taprootScript = taprootPayment().script;

type Input = Parameters<btc.Transaction['addInput']>[0];
function inputOf(index: number, script: Uint8Array, extra: Input = {}): Input {
  return { txid, index, witnessUtxo: { script, amount }, ...extra };
}
function serve(outputs: EsploraAnswer) {
  const api = esploraTxFetch({ 'https://api.ordpool.space/api': { [txid]: outputs } });
  vi.stubGlobal('fetch', api.fetch);
}
function outputOf({ witnessUtxo }: Input): EsploraOutput {
  if (!witnessUtxo) throw new Error('The test input has no coin');
  const { amount: value, script } = witnessUtxo;
  return {
    scriptpubkey: bytesToHex(script),
    scriptpubkey_address: addressOnMainnet(script) ?? undefined,
    value: Number(value),
  };
}
/** A PSBT whose coins the network has. */
function requestFor(inputs: Input[]) {
  serve(inputs.map(outputOf));
  return psbtOf(inputs);
}
const ownKeys = [segwitKey.publicKey, taprootKey.publicKey];
const home = [segwitPayment().address, taprootPayment().address].flatMap(address => address ?? []);
/** What the dialog shows of a request. */
function shownOf(
  tx: btc.Transaction,
  request: SigningRequest = { kind: 'own-inputs' },
  allowed?: number[]
): ShownRequest {
  const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
  return shownRequest({
    tx,
    keys,
    wallet: { own: new Set(home), keys: ownKeys, home },
    request,
    allowed,
  }).shown;
}
function approve(shown: ShownRequest, ...vouts: number[]): RequestApproval {
  return {
    coins: vouts.map(vout => ({ outpoint: `${txidNamed(txid)}:${vout}`, shown: 'found' })),
    shown,
    standing: nothingSpent,
    isOpen: () => true,
  };
}
function signer(type: 'software' | 'ledger' = 'software') {
  return renderHook(() => usePsbtSigner(), { wrapper: walletWrapper({ type }) }).result.current;
}
function signatures(tx: btc.Transaction) {
  return getPsbtTxInputs(tx).map(
    input => (input.partialSig?.length ?? 0) + (input.tapKeySig ? 1 : 0)
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.highestUsedIndices.mockReturnValue({ receive: -1, change: -1 });
  spenders.mockImplementation((_, outpoints) =>
    Promise.resolve(new Map(outpoints.map(outpoint => [outpoint, null])))
  );
  worker = sendingWorker(
    () => Promise.reject(new Error('nothing is sent here')),
    undefined,
    () => Promise.resolve('unspent'),
    spenders
  );
  vi.stubGlobal('chrome', {
    ...chrome,
    runtime: { ...chrome.runtime, connect: worker.connect },
  });
});
// The signer asks for the stored wallet; here there is none, and it was opened so.
beforeAll(() => openStoredWallet());
afterEach(() => vi.unstubAllGlobals());

const onlyFirst: SigningRequest = { kind: 'site-named', positions: [0] };

describe('the signer', () => {
  it('signs approved coins only and touches no other input', async () => {
    const tx = requestFor([inputOf(0, segwitScript), inputOf(1, segwitScript)]);
    await expect(
      signer().signPsbt({
        tx,
        approval: approve(shownOf(tx, onlyFirst), 0),
        request: onlyFirst,
      })
    ).rejects.toThrow(coinOnNetworkCopy.notApproved);
    expect(signatures(tx)).toEqual([0, 0]);

    const signed = await signer().signPsbt({
      tx,
      approval: approve(shownOf(tx, onlyFirst), 0, 1),
      request: onlyFirst,
    });
    expect(signatures(signed)).toEqual([1, 0]);
  });

  it('counts a request that came signed as approved in this unlock', async () => {
    keepUnlockId('this unlock');
    const tx = requestFor([inputOf(0, segwitScript)]);
    tx.signIdx(segwitKey.privateKey, 0);
    const signed = await signer().signPsbt({
      tx,
      approval: approve(shownOf(tx), 0),
      request: { kind: 'own-inputs' },
    });
    signed.finalize();
    expect(unlockIdOf(signed.hex)).toBe('this unlock');
  });

  it('throws for a request without own inputs', async () => {
    const { script } = btc.p2wpkh(foreignKey.publicKey);
    await expect(
      signer().signPsbt({
        tx: requestFor([inputOf(0, script)]),
        approval: approve(nothingShown, 0),
        request: { kind: 'own-inputs' },
      })
    ).rejects.toThrow(signingPlanCopy.noOwnCoin);
  });

  it('signs nothing once the request is closed', async () => {
    const tx = requestFor([inputOf(0, segwitScript)]);
    await expect(
      signer().signPsbt({
        tx,
        approval: { ...approve(shownOf(tx), 0), isOpen: () => false },
        request: { kind: 'own-inputs' },
      })
    ).rejects.toThrow(RequestClosedError);
    expect(signatures(tx)).toEqual([0]);
  });

  it('hands out no signature of a dialog that closes while the stored wallet is read', async () => {
    const tx = requestFor([inputOf(0, segwitScript)]);
    const reads = vi.spyOn(chrome.storage.local, 'get');
    // The gate reads it once, the signer before and after it signs.
    function isOpen() {
      return reads.mock.calls.length < 2;
    }
    await expect(
      signer().signPsbt({
        tx,
        approval: { ...approve(shownOf(tx), 0), isOpen },
        request: { kind: 'own-inputs' },
      })
    ).rejects.toThrow(RequestClosedError);
    expect(reads).toHaveBeenCalledTimes(3);
    reads.mockRestore();
  });

  it('says that nothing can be cancelled once the coins are read, and only then', async () => {
    const tx = requestFor([inputOf(0, segwitScript)]);
    const args = { tx, request: { kind: 'own-inputs' as const } };
    const approval = approve(shownOf(tx), 0);
    const serve = globalThis.fetch;
    const read = vi.fn(serve);
    vi.stubGlobal('fetch', read);
    const over = vi.fn(() => expect(read).toHaveBeenCalledTimes(1));
    const ended = new AbortController();
    const wait = { signal: ended.signal, over };
    const signed = await signer().signPsbt({ ...args, approval: { ...approval, wait } });
    expect(signatures(signed)).toEqual([1]);
    expect(over).toHaveBeenCalledTimes(1);

    ended.abort();
    await expect(signer().signPsbt({ ...args, approval: { ...approval, wait } })).rejects.toThrow(
      coinOnNetworkCopy.readFailedAfterConfirm
    );
    await expect(
      signer().signPsbt({ ...args, approval: { ...approval, wait, isOpen: () => false } })
    ).rejects.toThrow(RequestClosedError);
    expect(over).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('throws for a sighash type the request does not allow, and signs it when allowed', async () => {
    const sighashType = btc.SigHash.SINGLE_ANYONECANPAY;
    const tx = requestFor([inputOf(0, segwitScript, { sighashType })]);
    const args = {
      tx,
      approval: approve(shownOf(tx, { kind: 'own-inputs' }, [sighashType]), 0),
      request: { kind: 'own-inputs' as const },
    };
    await expect(signer().signPsbt(args)).rejects.toThrow(signingPlanCopy.sighashNotAllowed);
    const signed = await signer().signPsbt({ ...args, allowedSighash: [sighashType] });
    const signature = signed.getInput(0).partialSig?.[0][1];
    expect(signature?.at(-1)).toBe(sighashType);
  });

  describe('with outputs above the inputs', () => {
    const outputs = [{ script: segwitScript, amount: amount + 1n }];
    function requestOf(sighashType: number | undefined) {
      const inputs = [inputOf(0, segwitScript, { sighashType })];
      serve(inputs.map(outputOf));
      const tx = psbtOf(inputs, outputs);
      const allowedSighash = sighashType === undefined ? undefined : [sighashType];
      const request = { kind: 'own-inputs' as const };
      return { tx, request, allowedSighash };
    }

    it.each([
      ['software', 'no named type', undefined],
      ['software', 'ALL', btc.SigHash.ALL],
      ['software', 'SINGLE', btc.SigHash.SINGLE],
      ['ledger', 'no named type', undefined],
    ] as const)('signs nothing that fixes every input (%s, %s)', async (type, _, sighashType) => {
      const args = requestOf(sighashType);
      const shown = shownOf(args.tx, args.request, args.allowedSighash);
      await expect(signer(type).signPsbt({ ...args, approval: approve(shown, 0) })).rejects.toThrow(
        coinOnNetworkCopy.paysTooMuch
      );
      expect(signatures(args.tx)).toEqual([0]);
      expect(mocks.toDevice).not.toHaveBeenCalled();
    });

    it.each([
      ['ALL', btc.SigHash.ALL_ANYONECANPAY],
      ['SINGLE', btc.SigHash.SINGLE_ANYONECANPAY],
    ])('signs %s with ANYONECANPAY', async (_, sighashType) => {
      const args = requestOf(sighashType);
      const shown = shownOf(args.tx, args.request, args.allowedSighash);
      const signed = await signer().signPsbt({ ...args, approval: approve(shown, 0) });
      expect(signed.getInput(0).partialSig?.[0][1].at(-1)).toBe(sighashType);
    });

    it('names the coin that differs from the network first', async () => {
      const args = requestOf(undefined);
      const shown = shownOf(args.tx);
      serve([{ ...outputOf(inputOf(0, segwitScript)), scriptpubkey_address: 'another' }]);
      await expect(signer().signPsbt({ ...args, approval: approve(shown, 0) })).rejects.toThrow(
        coinOnNetworkCopy.mismatch
      );
    });
  });

  it('hands out no signature the dialog did not show', async () => {
    const tx = requestFor([inputOf(0, segwitScript), inputOf(1, segwitScript)]);
    const args = { tx, request: { kind: 'own-inputs' as const } };
    const shown = shownOf(tx);
    const [first, second] = shown.inputs;
    const inputLists: ShownRequest['inputs'][] = [
      [],
      [first],
      [first, { ...second, sighashType: btc.SigHash.SINGLE }],
      [first, { ...second, amount: 1n }],
      [first, { ...second, outpoint: `${txid}:7` }],
    ];
    const [group] = shown.amounts.groups;
    const groupLists: AmountGroup[][] = [
      [],
      [{ ...group, amounts: [] }],
      [{ ...group, positions: [0] }],
      [{ ...group, amounts: group.amounts.map(row => ({ ...row, amount: row.amount - 1n })) }],
    ];
    const others: ShownRequest[] = [
      ...inputLists.map(inputs => ({ ...shown, inputs })),
      ...groupLists.map(groups => ({ ...shown, amounts: { ...shown.amounts, groups } })),
      nothingShown,
    ];
    for (const other of others) {
      await expect(signer().signPsbt({ ...args, approval: approve(other, 0, 1) })).rejects.toThrow(
        signedAsShownCopy.differs
      );
    }
    const signed = await signer().signPsbt({ ...args, approval: approve(shown, 0, 1) });
    expect(signatures(signed)).toEqual([1, 1]);
  });

  it('refuses a legacy input without the transaction its coin comes from', async () => {
    const legacy = btc.p2pkh(segwitKey.publicKey);
    await expect(
      signer().signPsbt({
        tx: requestFor([inputOf(0, segwitScript), inputOf(1, legacy.script)]),
        approval: approve(nothingShown, 0, 1),
        request: { kind: 'own-inputs' },
      })
    ).rejects.toThrow(signingPlanCopy.noParent(1));
  });
});

describe('the addresses of the check', () => {
  const second = [secondAccountKeys.segwit, secondAccountKeys.taproot].map(
    ({ publicKey }) => publicKey
  );
  const secondScripts = [
    btc.p2wpkh(second[0]).script,
    btc.p2tr(second[1].slice(1)).script,
    btc.p2sh(btc.p2wpkh(second[0])).script,
  ];

  it.each(secondScripts)('come from the keys, whatever the dialog knew (%#)', async script => {
    const address = addressOnMainnet(script);
    if (!address) throw new Error('The test script has no address');
    const tx = requestFor([inputOf(0, segwitScript), inputOf(1, script)]);
    const args = { tx, request: { kind: 'own-inputs' as const } };
    await expect(
      signer().signPsbt({ ...args, approval: approve(shownOf(tx), 0, 1) })
    ).rejects.toThrow(signedAsShownCopy.differs);

    const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
    const wallet = { own: new Set([...home, address]), keys: ownKeys, home };
    const { shown } = shownRequest({ tx, keys, wallet });
    const signed = await signer().signPsbt({ ...args, approval: approve(shown, 0, 1) });
    expect(signatures(signed)).toEqual([1, 0]);
  });

  it.each([
    ['the first look', 0],
    ['a later one', 1],
  ])('are refused when %s fails, and worked out anew the next time', async (_, looks) => {
    const tx = requestFor([inputOf(0, segwitScript)]);
    const args = {
      tx,
      approval: approve(shownOf(tx), 0),
      request: { kind: 'own-inputs' as const },
    };
    // Another index than in the other specs, so no list from there fits.
    const used = { receive: 3 + looks, change: -1 };
    const looked: string[] = [];
    mocks.highestUsedIndices.mockImplementation((descriptor: string) => {
      if (looked.filter(before => before === descriptor).length === looks) {
        throw new Error('no answer');
      }
      looked.push(descriptor);
      return used;
    });
    await expect(signer().signPsbt(args)).rejects.toThrow(addressesFailed);
    mocks.highestUsedIndices.mockReset().mockReturnValue(used);
    expect(signatures(await signer().signPsbt(args))).toEqual([1]);
  });
});

describe('the Ledger path', () => {
  it.each([
    ['a signature', false],
    ['a final witness', true],
  ])('hands out no %s of the device that the dialog did not show', async (_, isFinal) => {
    const tx = requestFor([inputOf(0, segwitScript), inputOf(1, segwitScript)]);
    const answer = btc.Transaction.fromPSBT(tx.toPSBT());
    answer.signIdx(segwitKey.privateKey, 0);
    answer.signIdx(segwitKey.privateKey, 1);
    if (isFinal) answer.finalizeIdx(1);
    mocks.listen.mockResolvedValue(answer);
    await expect(
      signer('ledger').signPsbt({
        tx,
        approval: approve(shownOf(tx, onlyFirst), 0, 1),
        request: onlyFirst,
      })
    ).rejects.toThrow(signedAsShownCopy.differs);
  });

  it('takes no answer without the signatures the dialog showed', async () => {
    const tx = requestFor([inputOf(0, segwitScript)]);
    const args = {
      tx,
      approval: approve(shownOf(tx), 0),
      request: { kind: 'own-inputs' as const },
    };
    const final = btc.Transaction.fromPSBT(tx.toPSBT());
    final.signIdx(segwitKey.privateKey, 0);
    final.finalizeIdx(0);
    for (const answer of [undefined, btc.Transaction.fromPSBT(tx.toPSBT()), final]) {
      mocks.listen.mockResolvedValue(answer);
      await expect(signer('ledger').signPsbt(args)).rejects.toThrow(signedAsShownCopy.differs);
    }
  });

  it('reaches the device with the approved inputs only', async () => {
    const tx = requestFor([
      inputOf(0, segwitScript),
      inputOf(1, btc.p2wpkh(foreignKey.publicKey).script),
    ]);
    const answer = btc.Transaction.fromPSBT(tx.toPSBT());
    answer.signIdx(segwitKey.privateKey, 0);
    mocks.listen.mockResolvedValue(answer);
    await signer('ledger').signPsbt({
      tx,
      approval: approve(shownOf(tx), 0, 1),
      request: { kind: 'own-inputs' },
    });
    expect(mocks.toDevice.mock.calls.map(([, config]) => config)).toEqual([
      [{ index: 0, derivationPath: "m/84'/0'/0'/0/0" }],
    ]);
  });

  it('does not reach the device for an input that carries our signature', async () => {
    const tx = requestFor([inputOf(0, segwitScript)]);
    tx.signIdx(segwitKey.privateKey, 0);
    const signed = await signer('ledger').signPsbt({
      tx,
      approval: approve(shownOf(tx), 0),
      request: { kind: 'own-inputs' },
    });
    expect(signatures(signed)).toEqual([1]);
    expect(mocks.toDevice).not.toHaveBeenCalled();
  });

  it.each(['software', 'ledger'] as const)(
    'makes no signature on a message with a %s wallet',
    async type => {
      const tx = psbtOf([messageCoin('A text of the site', 'taproot').withParent], [messageOutput]);
      await expect(
        signer(type).signPsbt({
          tx,
          approval: {
            coins: [
              {
                outpoint: `${bytesToHex(tx.getInput(0).txid ?? new Uint8Array())}:0`,
                shown: 'not-found',
              },
            ],
            shown: nothingShown,
            standing: nothingSpent,
            isOpen: () => true,
          },
          request: { kind: 'own-inputs' },
        })
      ).rejects.toThrow(signingPlanCopy.messageNotShown);
      expect(mocks.toDevice).not.toHaveBeenCalled();
    }
  );

  it('does not reach the device for a coin that differs from the network', async () => {
    const tx = requestFor([inputOf(0, segwitScript)]);
    serve([{ ...outputOf(inputOf(0, segwitScript)), scriptpubkey_address: 'another' }]);
    await expect(
      signer('ledger').signPsbt({
        tx,
        approval: approve(nothingShown, 0),
        request: { kind: 'own-inputs' },
      })
    ).rejects.toThrow(coinOnNetworkCopy.mismatch);
    expect(mocks.toDevice).not.toHaveBeenCalled();
  });

  // The page of the device lists the value of every input.
  it.each([
    ['no data of its coin', false],
    ['a parent transaction without the output it names', true],
  ])('does not reach the device for an input with %s', async (_, hasParent) => {
    const { hex } = handEncodedPsbt({
      script: segwitScript,
      sent: amount,
      told: null,
      hasParent,
      index: 7,
      to: { script: taprootScript, amount: 2_000n },
    });
    await expect(
      signer('ledger').signPsbt({
        tx: btc.Transaction.fromPSBT(hexToBytes(hex)),
        approval: approve(nothingShown),
        request: { kind: 'own-inputs' },
      })
    ).rejects.toThrow(signingPlanCopy.noCoinData);
    expect(mocks.toDevice).not.toHaveBeenCalled();
  });

  const segwitPath = "m/84'/0'/0'/0/0";
  const taprootPath = "m/86'/0'/0'/0/0";

  /**
   * A device: it signs every input whose derivation names its fingerprint, the
   * segwit ones under a `wpkh` policy, the taproot ones under a `tr` policy.
   */
  function device({ alsoSigns, skips }: { alsoSigns?: number; skips?: number } = {}): AppClient {
    const app: AppClient = Object.create(AppClient.prototype);
    app.getMasterFingerprint = () => Promise.resolve(fingerprint);
    app.getExtendedPubkey = () => Promise.resolve(segwitKey.node.publicExtendedKey);
    app.signPsbt = (psbt, policy) => {
      const parsed = Psbt.fromBase64(typeof psbt === 'string' ? psbt : '');
      const tx = btc.Transaction.fromPSBT(parsed.toBuffer());
      const isTaproot = policy.descriptorTemplate.startsWith('tr(');
      const recognised = parsed.data.inputs.flatMap((input, index) => {
        const derivations = isTaproot ? input.tapBip32Derivation : input.bip32Derivation;
        return derivations?.some(d => d.masterFingerprint.toString('hex') === fingerprint)
          ? [index]
          : [];
      });
      const indexes = [...recognised, ...(alsoSigns === undefined ? [] : [alsoSigns])].filter(
        index => index !== skips
      );
      return Promise.resolve(
        indexes.map(index => {
          tx.signIdx((isTaproot ? taprootKey : segwitKey).privateKey, index);
          const { partialSig, tapKeySig } = tx.getInput(index);
          const signature = isTaproot ? tapKeySig : partialSig?.[0][1];
          if (!signature) throw new Error('The test device made no signature');
          return [
            index,
            { pubkey: Buffer.from(segwitKey.publicKey), signature: Buffer.from(signature) },
          ];
        })
      );
    };
    return app;
  }

  function psbtWithDerivations() {
    const tx = requestFor([
      inputOf(0, segwitScript),
      inputOf(1, segwitScript, {
        bip32Derivation: [
          [
            segwitKey.publicKey,
            { fingerprint: parseInt(fingerprint, 16), path: btc.bip32Path(segwitPath) },
          ],
        ],
      }),
      inputOf(2, taprootScript, { tapInternalKey: taprootKey.publicKey.slice(1) }),
    ]);
    return tx.toPSBT();
  }
  const config = [
    { index: 0, derivationPath: segwitPath },
    { index: 2, derivationPath: taprootPath },
  ];
  function ledgerSigner() {
    mocks.getTransactionHex.mockRejectedValue(new Error('not served'));
    return renderHook(() => useSignLedgerBitcoinTx(), {
      wrapper: walletWrapper({ type: 'ledger' }),
    }).result.current;
  }

  it('gets no signature for an input outside the config, whose fields stay', async () => {
    const signed = await ledgerSigner()(device(), psbtWithDerivations(), config);
    expect(signatures(signed)).toEqual([1, 0, 1]);
    expect(signed.getInput(1).bip32Derivation).toHaveLength(1);
  });

  it('sees no taproot key derivation of an input outside the config', async () => {
    const internalKey = taprootKey.publicKey.slice(1);
    const input = inputOf(0, taprootScript, {
      tapInternalKey: internalKey,
      tapBip32Derivation: [
        [
          internalKey,
          {
            hashes: [],
            der: { fingerprint: parseInt(fingerprint, 16), path: btc.bip32Path(taprootPath) },
          },
        ],
      ],
    });
    const signed = await ledgerSigner()(
      device(),
      requestFor([input, inputOf(1, taprootScript, { tapInternalKey: internalKey })]).toPSBT(),
      [{ index: 1, derivationPath: taprootPath }]
    );
    expect(signatures(signed)).toEqual([0, 1]);
    expect(signed.getInput(0).tapBip32Derivation).toHaveLength(1);
  });

  it('is an error when the device signs an input it was not asked to', async () => {
    await expect(
      ledgerSigner()(device({ alsoSigns: 1 }), psbtWithDerivations(), config.slice(0, 1))
    ).rejects.toThrow('The Ledger signed input 2 without being asked');
  });

  it('is an error when the device leaves an input unsigned', async () => {
    await expect(
      ledgerSigner()(device({ skips: 0 }), psbtWithDerivations(), config)
    ).rejects.toThrow('Input 1 was not signed by the Ledger');
  });
});

describe('the signer asks once more whether the coins are spent', () => {
  const elsewhere = { txid: 'ef'.repeat(32), isConfirmed: false };
  const waiting =
    'This coin is used by a transaction that is still waiting for a block, so nothing was signed. Try again once it is confirmed.';
  function coinOf(tx: btc.Transaction) {
    const { index, txid: spent } = tx.getInput(0);
    return `${bytesToHex(spent ?? new Uint8Array())}:${index}`;
  }
  function request() {
    const tx = requestFor([inputOf(0, segwitScript)]);
    return { tx, approval: approve(shownOf(tx), 0), request: { kind: 'own-inputs' as const } };
  }

  it.each(['software', 'ledger'] as const)(
    'and signs none that is, with a %s wallet',
    async type => {
      const args = request();
      spenders.mockResolvedValue(new Map([[coinOf(args.tx), elsewhere]]));
      await expect(signer(type).signPsbt(args)).rejects.toThrow(waiting);
      expect(signatures(args.tx)).toEqual([0]);
      expect(mocks.toDevice).not.toHaveBeenCalled();
    }
  );

  it('and signs none without an answer, but where the person said so', async () => {
    const args = request();
    spenders.mockResolvedValue(new Map());
    await expect(signer().signPsbt(args)).rejects.toThrow(coinOnNetworkCopy.readFailedAfterConfirm);
    const approval = {
      ...args.approval,
      standing: { ...nothingSpent, unchecked: [coinOf(args.tx)] },
    };
    expect(signatures(await signer().signPsbt({ ...args, approval }))).toEqual([1]);
  });

  it.each([
    ['software', 'was locked', {}],
    ['software', 'was locked and unlocked again', { [UNLOCK_ID_KEY]: 'the next unlock' }],
    ['ledger', 'was locked', {}],
    ['ledger', 'was locked and unlocked again', { [UNLOCK_ID_KEY]: 'the next unlock' }],
  ] as const)(
    'and signs none with a %s wallet that %s before the answer came',
    async (type, _label, session) => {
      const args = request();
      const answer = Promise.withResolvers<Map<string, null>>();
      spenders.mockReturnValue(answer.promise);
      const signing = signer(type).signPsbt(args);
      await vi.waitFor(() => expect(spenders).toHaveBeenCalledTimes(1));
      vi.stubGlobal('chrome', {
        ...chrome,
        storage: { ...chrome.storage, session: { get: () => Promise.resolve(session) } },
      });
      answer.resolve(new Map([[coinOf(args.tx), null]]));
      await expect(signing).rejects.toThrow(lockedText);
      expect(signatures(args.tx)).toEqual([0]);
      expect(mocks.toDevice).not.toHaveBeenCalled();
    }
  );

  it('and does not reach the device without an answer', async () => {
    spenders.mockResolvedValue(new Map());
    await expect(signer('ledger').signPsbt(request())).rejects.toThrow(
      coinOnNetworkCopy.readFailedAfterConfirm
    );
    expect(mocks.toDevice).not.toHaveBeenCalled();
  });

  it('and asks nothing for a request that came with every signature of ours', async () => {
    const args = request();
    args.tx.signIdx(segwitKey.privateKey, 0);
    await signer().signPsbt(args);
    expect(spenders).not.toHaveBeenCalled();
  });

  it.each([
    ['the time is over', true, coinOnNetworkCopy.readFailedAfterConfirm],
    ['the person cancels', false, new RequestClosedError().message],
  ])('and stops asking when %s', async (_label, isOpen, message) => {
    const args = request();
    const end = new AbortController();
    const over = vi.fn();
    spenders.mockReturnValue(new Promise(() => undefined));
    const signing = signer().signPsbt({
      ...args,
      approval: { ...args.approval, isOpen: () => isOpen, wait: { signal: end.signal, over } },
    });
    await vi.waitFor(() => expect(spenders).toHaveBeenCalledTimes(1));
    end.abort();
    await expect(signing).rejects.toThrow(message);
    expect(over).not.toHaveBeenCalled();
  });

  it('and signs at the end of the time where the person said that nobody could tell', async () => {
    const args = request();
    const end = new AbortController();
    spenders.mockReturnValue(new Promise(() => undefined));
    const signing = signer().signPsbt({
      ...args,
      approval: {
        ...args.approval,
        standing: { ...nothingSpent, unchecked: [coinOf(args.tx)] },
        wait: { signal: end.signal, over: () => undefined },
      },
    });
    await vi.waitFor(() => expect(spenders).toHaveBeenCalledTimes(1));
    // The coins were read by then.
    await new Promise(resolve => setImmediate(resolve));
    end.abort();
    expect(signatures(await signing)).toEqual([1]);
  });

  it('and signs none that this wallet signed for in the meantime', async () => {
    const args = request();
    const { network, sentOn } = onBuiltIn(WalletDefaultNetworkConfigurationIds.mainnet);
    const note = {
      network,
      sentOn: [sentOn],
      notes: [
        {
          id: 'try-1',
          txid: 'ef'.repeat(32),
          accountId: 'aabbccdd:0',
          at: Date.now(),
          outcome: 'unclear',
          line: 'try-1',
        },
      ],
      answer: null,
      freedFrom: [],
    };
    worker.session.set('cat21:spent-coins', { [coinOf(args.tx)]: note });
    await expect(signer().signPsbt(args)).rejects.toThrow(coinStandingCopy.maybeSpent);
    expect(signatures(args.tx)).toEqual([0]);
    const standing = { ...nothingSpent, standing: 'signed-before' as const };
    const approval = { ...args.approval, standing };
    expect(signatures(await signer().signPsbt({ ...args, approval }))).toEqual([1]);
  });
});
