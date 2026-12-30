import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { HDKey } from '@scure/bip32';
import * as btc from '@scure/btc-signer';
import { browserStorage } from '@tests/unit/browser-storage';
import { addressOnMainnet, parentWith } from '@tests/unit/shown-request';
import { storedRoot } from '@tests/unit/stored-root';

import { compileWshDescriptor } from '@leather.io/bitcoin';

import { openStoredWallet } from '@shared/storage/wallet-of-window';

import type { RequestApproval } from '@app/features/psbt-signer/psbt-signing.types';
import { nothingShown, signedAsShownCopy } from '@app/features/psbt-signer/signed-as-shown';
import { keepUnlockId } from '@app/store/unlock-id';

import { useSignDescriptorPsbt } from './descriptor-psbt.hooks';

const mocks = vi.hoisted(() => {
  const walletState: { walletType: 'software' | 'ledger' } = { walletType: 'software' };
  return {
    walletState,
    signPsbt: vi.fn(),
    passSigningGate: vi.fn(),
    toConnectAndSignBitcoinTransactionStep: vi.fn(),
    listenForBitcoinTxLedgerSigning: vi.fn(),
  };
});

vi.mock('react-router', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router')>();
  return { ...actual, useLocation: () => ({ pathname: '/' }) };
});

vi.mock('@app/common/made-for', () => ({
  useSignedFor: () => ({
    accountId: 'deadbeef:0',
    isAccountNamedByRequest: false,
    networkId: 'mainnet',
    isNetworkNamedBySite: false,
  }),
}));

vi.mock('@app/common/use-wallet-type', () => ({
  useWalletType: () => ({
    walletType: mocks.walletState.walletType,
    whenWallet<T>(map: { software: T; ledger: T }) {
      return map[mocks.walletState.walletType];
    },
  }),
}));

vi.mock('@app/features/ledger/flows/bitcoin-tx-signing/bitcoin-tx-signing-event-listeners', () => ({
  listenForBitcoinTxLedgerSigning: mocks.listenForBitcoinTxLedgerSigning,
}));

vi.mock('@app/features/ledger/hooks/use-ledger-navigate', () => ({
  useLedgerNavigate: () => ({
    toConnectAndSignBitcoinTransactionStep: mocks.toConnectAndSignBitcoinTransactionStep,
  }),
}));

vi.mock('@app/features/psbt-signer/hooks/use-address-of-script', () => ({
  useAddressOfScript: () => addressOnMainnet,
}));

vi.mock('@app/features/psbt-signer/hooks/use-check-addresses', () => ({
  useCheckAddresses: () => () => Promise.resolve({ own: new Set(), home: [], keys: [] }),
}));

vi.mock('@app/features/psbt-signer/hooks/use-psbt-signer', () => ({
  usePsbtSigner: () => ({ signPsbt: mocks.signPsbt }),
}));

vi.mock('@app/features/psbt-signer/hooks/use-psbt-signing-gate', () => ({
  usePsbtSigningGate: () => mocks.passSigningGate,
}));

vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: 'mainnet' } } }),
}));

vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'deadbeef', accountIndex: 0 }),
}));

vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentNativeSegwitAccount: () => ({ keychain: accountKeychain }),
}));

function requireBytes(bytes: Uint8Array | null | undefined) {
  if (!bytes) throw new Error('Expected key bytes to be defined');
  return bytes;
}

function makeNativeSegwitAccountKeychain(seedByte: number) {
  return HDKey.fromMasterSeed(new Uint8Array(32).fill(seedByte)).derive("m/84'/0'/0'");
}

function deriveAddressIndexKey(seedByte: number) {
  return makeNativeSegwitAccountKeychain(seedByte).deriveChild(0).deriveChild(0);
}

const accountKeychain = makeNativeSegwitAccountKeychain(1);
const accountAddressIndexKey = deriveAddressIndexKey(1);
const cosignerAddressIndexKey = deriveAddressIndexKey(2);
const multiSigDescriptor = `wsh(multi(2,${makeNativeSegwitAccountKeychain(2).publicExtendedKey}/0/0,${accountKeychain.publicExtendedKey}/0/0))`;
const { scriptPubKey: policyScript } = compileWshDescriptor(multiSigDescriptor);
/** The coin of the policy, as the network has it. */
const { txid: policyTxid, coins } = parentWith([{ script: policyScript, amount: 20_000n }]);
const policyCoin = { position: 0, outpoint: `${policyTxid}:0`, amount: 20_000n };
const approval: RequestApproval = {
  coins: [{ outpoint: policyCoin.outpoint, shown: 'found' }],
  standing: { standing: 'free', unchecked: [] },
  shown: {
    ...nothingShown,
    inputs: [{ ...policyCoin, sighashType: undefined }],
    contents: [{ ...policyCoin, carries: { assets: [], isComplete: true } }],
    amounts: {
      ...nothingShown.amounts,
      groups: [{ positions: [0], spentWith: [], amounts: [], protectedOutput: null }],
      ownRules: [
        { ...policyCoin, address: btc.Address().encode(btc.OutScript.decode(policyScript)) },
      ],
    },
  },
  isOpen: () => true,
};
const accountDerivationPath = "m/84'/0'/0'/0/0";
const rawPubkeyCosignerDescriptor = `wsh(multi(2,${bytesToHex(requireBytes(cosignerAddressIndexKey.publicKey))},${accountKeychain.publicExtendedKey}/0/0))`;
const foreignDescriptor = `wsh(multi(2,${makeNativeSegwitAccountKeychain(2).publicExtendedKey}/0/0,${makeNativeSegwitAccountKeychain(3).publicExtendedKey}/0/0))`;

function buildDescriptorTx(descriptor: string, signWith: HDKey[]) {
  const { scriptPubKey, witnessScript } = compileWshDescriptor(descriptor);
  const tx = new btc.Transaction({ allowUnknownInputs: true });
  tx.addInput({
    txid: hexToBytes(policyTxid),
    index: 0,
    witnessUtxo: { script: scriptPubKey, amount: 20_000n },
    witnessScript,
  });
  tx.addOutput({
    script: btc.p2wpkh(requireBytes(deriveAddressIndexKey(3).publicKey)).script,
    amount: 18_000n,
  });
  for (const key of signWith) tx.signIdx(requireBytes(key.privateKey), 0);
  return tx;
}

function buildDescriptorPsbtHex(descriptor: string, signWith: HDKey[]) {
  return bytesToHex(buildDescriptorTx(descriptor, signWith).toPSBT());
}

function buildNonDescriptorPsbtHex() {
  const key = deriveAddressIndexKey(5);
  const tx = new btc.Transaction();
  tx.addInput({
    txid: hexToBytes('22'.repeat(32)),
    index: 0,
    witnessUtxo: { script: btc.p2wpkh(requireBytes(key.publicKey)).script, amount: 20_000n },
  });
  tx.addOutput({
    script: btc.p2wpkh(requireBytes(deriveAddressIndexKey(6).publicKey)).script,
    amount: 18_000n,
  });
  return bytesToHex(tx.toPSBT());
}

function hasPartialSigFor(tx: btc.Transaction, inputIndex: number, publicKey: Uint8Array) {
  const pubkeyHex = bytesToHex(publicKey);
  return tx.getInput(inputIndex).partialSig?.some(([pubkey]) => bytesToHex(pubkey) === pubkeyHex);
}

describe(useSignDescriptorPsbt.name, () => {
  // The signature of a device is handed out while the wallet and the account are the stored ones.
  beforeAll(async () => {
    const { chromeStorage } = browserStorage({
      local: {
        'persist:root': storedRoot({ fingerprint: 'deadbeef' }),
      },
      session: { walletUnlockId: 'this unlock' },
    });
    vi.stubGlobal('chrome', { ...chrome, storage: chromeStorage });
    await openStoredWallet();
    keepUnlockId('this unlock');
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.walletState.walletType = 'software';
  });

  describe('software signing', () => {
    test('rejects when the wallet signature is missing even though a co-signer already signed', async () => {
      const psbtHex = buildDescriptorPsbtHex(multiSigDescriptor, [cosignerAddressIndexKey]);
      mocks.signPsbt.mockImplementation(({ tx }: { tx: btc.Transaction }) => tx);

      await expect(useSignDescriptorPsbt()(psbtHex, multiSigDescriptor, approval)).rejects.toThrow(
        'Failed to add signature to descriptor input'
      );
    });

    test('takes an input that came final as signed', async () => {
      const tx = buildDescriptorTx(multiSigDescriptor, [
        cosignerAddressIndexKey,
        accountAddressIndexKey,
      ]);
      tx.finalizeIdx(0);
      mocks.signPsbt.mockImplementation(({ tx }: { tx: btc.Transaction }) => tx);

      const signedTx = await useSignDescriptorPsbt()(
        bytesToHex(tx.toPSBT()),
        multiSigDescriptor,
        approval
      );
      expect(signedTx.getInput(0).finalScriptWitness?.length).toBeGreaterThan(0);
    });

    test('rejects when no signature is added at all', async () => {
      const psbtHex = buildDescriptorPsbtHex(multiSigDescriptor, []);
      mocks.signPsbt.mockImplementation(({ tx }: { tx: btc.Transaction }) => tx);

      await expect(useSignDescriptorPsbt()(psbtHex, multiSigDescriptor, approval)).rejects.toThrow(
        'Failed to add signature to descriptor input'
      );
    });

    test('resolves with the signed psbt when the wallet adds its own signature', async () => {
      const psbtHex = buildDescriptorPsbtHex(multiSigDescriptor, [cosignerAddressIndexKey]);
      mocks.signPsbt.mockImplementation(({ tx }: { tx: btc.Transaction }) => {
        tx.signIdx(requireBytes(accountAddressIndexKey.privateKey), 0);
        return tx;
      });

      const signedTx = await useSignDescriptorPsbt()(psbtHex, multiSigDescriptor, approval);

      expect(hasPartialSigFor(signedTx, 0, requireBytes(accountAddressIndexKey.publicKey))).toBe(
        true
      );
      expect(hasPartialSigFor(signedTx, 0, requireBytes(cosignerAddressIndexKey.publicKey))).toBe(
        true
      );
    });
  });

  describe('signing plan validation', () => {
    test('rejects when no psbt input is locked by the descriptor', async () => {
      const psbtHex = buildNonDescriptorPsbtHex();

      await expect(useSignDescriptorPsbt()(psbtHex, multiSigDescriptor, approval)).rejects.toThrow(
        'No PSBT input is locked by the provided descriptor'
      );
      expect(mocks.signPsbt).not.toHaveBeenCalled();
    });

    test('rejects when the current account is not part of the descriptor', async () => {
      const psbtHex = buildDescriptorPsbtHex(foreignDescriptor, []);

      await expect(useSignDescriptorPsbt()(psbtHex, foreignDescriptor, approval)).rejects.toThrow(
        'is not part of this descriptor'
      );
      expect(mocks.signPsbt).not.toHaveBeenCalled();
    });
  });

  describe('ledger signing', () => {
    beforeEach(() => {
      mocks.walletState.walletType = 'ledger';
      mocks.passSigningGate.mockResolvedValue({
        signingConfig: [{ index: 0, derivationPath: accountDerivationPath }],
        coins,
      });
    });

    test('fails fast when a co-signer key is a raw public key', async () => {
      const psbtHex = buildDescriptorPsbtHex(rawPubkeyCosignerDescriptor, []);

      await expect(
        useSignDescriptorPsbt()(psbtHex, rawPubkeyCosignerDescriptor, approval)
      ).rejects.toThrow('Ledger cannot sign this descriptor');
      expect(mocks.toConnectAndSignBitcoinTransactionStep).not.toHaveBeenCalled();
      expect(mocks.listenForBitcoinTxLedgerSigning).not.toHaveBeenCalled();
    });

    test('threads the prepared psbt, signing config, location and descriptor through the ledger flow', async () => {
      const psbtHex = buildDescriptorPsbtHex(multiSigDescriptor, [cosignerAddressIndexKey]);
      const deviceSignedTx = buildDescriptorTx(multiSigDescriptor, [
        cosignerAddressIndexKey,
        accountAddressIndexKey,
      ]);
      let threadedPsbt: Uint8Array | undefined;
      mocks.toConnectAndSignBitcoinTransactionStep.mockImplementation((psbt: Uint8Array) => {
        threadedPsbt = psbt;
      });
      mocks.listenForBitcoinTxLedgerSigning.mockResolvedValue(deviceSignedTx);

      const signedTx = await useSignDescriptorPsbt()(psbtHex, multiSigDescriptor, approval);

      expect(signedTx).toBe(deviceSignedTx);
      expect(mocks.toConnectAndSignBitcoinTransactionStep).toHaveBeenCalledWith(
        expect.any(Uint8Array),
        [{ index: 0, derivationPath: accountDerivationPath }],
        { pathname: '/' },
        multiSigDescriptor
      );
      const threadedTx = btc.Transaction.fromPSBT(requireBytes(threadedPsbt));
      const { witnessScript } = compileWshDescriptor(multiSigDescriptor);
      expect(bytesToHex(requireBytes(threadedTx.getInput(0).witnessScript))).toEqual(
        bytesToHex(witnessScript)
      );
      expect(mocks.listenForBitcoinTxLedgerSigning).toHaveBeenCalledWith(
        bytesToHex(requireBytes(threadedPsbt))
      );
    });

    test('passes the approved coins through the signing gate before the device signs', async () => {
      const psbtHex = buildDescriptorPsbtHex(multiSigDescriptor, [cosignerAddressIndexKey]);
      mocks.passSigningGate.mockRejectedValueOnce(new Error('not found there'));

      await expect(useSignDescriptorPsbt()(psbtHex, multiSigDescriptor, approval)).rejects.toThrow(
        'not found there'
      );
      expect(mocks.passSigningGate).toHaveBeenCalledWith(
        expect.objectContaining({
          request: { kind: 'descriptor', positions: [0], isOurs: true },
          approval,
        })
      );
      expect(mocks.toConnectAndSignBitcoinTransactionStep).not.toHaveBeenCalled();
    });

    test('does not reach the device when every locked input carries our signature', async () => {
      mocks.passSigningGate.mockResolvedValue({ signingConfig: [], coins });
      const psbtHex = buildDescriptorPsbtHex(multiSigDescriptor, [accountAddressIndexKey]);

      const signedTx = await useSignDescriptorPsbt()(psbtHex, multiSigDescriptor, approval);

      expect(hasPartialSigFor(signedTx, 0, requireBytes(accountAddressIndexKey.publicKey))).toBe(
        true
      );
      expect(mocks.toConnectAndSignBitcoinTransactionStep).not.toHaveBeenCalled();
    });

    test('hands out no signature of the device that the dialog did not show', async () => {
      const psbtHex = buildDescriptorPsbtHex(multiSigDescriptor, [cosignerAddressIndexKey]);
      mocks.listenForBitcoinTxLedgerSigning.mockResolvedValue(
        buildDescriptorTx(multiSigDescriptor, [cosignerAddressIndexKey, accountAddressIndexKey])
      );
      await expect(
        useSignDescriptorPsbt()(psbtHex, multiSigDescriptor, { ...approval, shown: nothingShown })
      ).rejects.toThrow(signedAsShownCopy.differs);
    });

    test('hands out no signature of the device when the stored wallet cannot be read', async () => {
      const psbtHex = buildDescriptorPsbtHex(multiSigDescriptor, [cosignerAddressIndexKey]);
      mocks.listenForBitcoinTxLedgerSigning.mockResolvedValue(
        buildDescriptorTx(multiSigDescriptor, [cosignerAddressIndexKey, accountAddressIndexKey])
      );
      const read = vi.spyOn(chrome.storage.local, 'get');
      read.mockImplementation(() => Promise.reject(new Error('IO error')));
      await expect(useSignDescriptorPsbt()(psbtHex, multiSigDescriptor, approval)).rejects.toThrow(
        'The wallet could not read its own state, so nothing was sent.'
      );
      read.mockRestore();
    });

    test('hands out no signature of the device when the wallet was locked meanwhile', async () => {
      const psbtHex = buildDescriptorPsbtHex(multiSigDescriptor, [cosignerAddressIndexKey]);
      mocks.listenForBitcoinTxLedgerSigning.mockResolvedValue(
        buildDescriptorTx(multiSigDescriptor, [cosignerAddressIndexKey, accountAddressIndexKey])
      );
      const read = vi.spyOn(chrome.storage.session, 'get');
      read.mockImplementation(() => Promise.resolve({ walletUnlockId: 'the next unlock' }));
      await expect(useSignDescriptorPsbt()(psbtHex, multiSigDescriptor, approval)).rejects.toThrow(
        'The wallet was locked or reloaded after this was signed, so nothing was sent. Start again.'
      );
      read.mockRestore();
    });

    test('rejects when the device result lacks the wallet signature', async () => {
      const psbtHex = buildDescriptorPsbtHex(multiSigDescriptor, [cosignerAddressIndexKey]);
      mocks.listenForBitcoinTxLedgerSigning.mockResolvedValue(
        buildDescriptorTx(multiSigDescriptor, [cosignerAddressIndexKey])
      );

      await expect(useSignDescriptorPsbt()(psbtHex, multiSigDescriptor, approval)).rejects.toThrow(
        'Failed to add signature to descriptor input'
      );
    });
  });
});
