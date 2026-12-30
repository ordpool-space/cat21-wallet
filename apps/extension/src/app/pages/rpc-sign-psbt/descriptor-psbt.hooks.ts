import { useLocation } from 'react-router';

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';

import {
  compileWshDescriptor,
  deriveAddressIndexKeychainFromAccount,
  findAccountKeyByPubkey,
  getDescriptorMatchingInputIndexes,
  makeNativeSegwitAddressIndexDerivationPath,
} from '@leather.io/bitcoin';

// HACK -- Cat21: see useSignDescriptorPsbt.
import { assertSignedForOwnWallet } from '@app/common/assert-signing-own-wallet';
import { useSignedFor } from '@app/common/made-for';
import { useWalletType } from '@app/common/use-wallet-type';
import { listenForBitcoinTxLedgerSigning } from '@app/features/ledger/flows/bitcoin-tx-signing/bitcoin-tx-signing-event-listeners';
import { useLedgerNavigate } from '@app/features/ledger/hooks/use-ledger-navigate';
import { isFinalInput } from '@app/features/psbt-signer/existing-signature';
import { useAddressOfScript } from '@app/features/psbt-signer/hooks/use-address-of-script';
import { useCheckAddresses } from '@app/features/psbt-signer/hooks/use-check-addresses';
import { usePsbtSigner } from '@app/features/psbt-signer/hooks/use-psbt-signer';
import { usePsbtSigningGate } from '@app/features/psbt-signer/hooks/use-psbt-signing-gate';
import type { SigningRequest } from '@app/features/psbt-signer/psbt-signing-plan';
import type { RequestApproval } from '@app/features/psbt-signer/psbt-signing.types';
import { assertSignedAsShown } from '@app/features/psbt-signer/signed-as-shown';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';
import { unlockOfWindow } from '@app/store/unlock-id';

import { useCurrentAccountId } from '../../store/accounts/account';
import { useCurrentNativeSegwitAccount } from '../../store/accounts/blockchain/bitcoin/native-segwit-account.hooks';

// Prepares a PSBT for signing against a `wsh(...)` miniscript descriptor. The
// descriptor is the source of truth: we compile it to a witness script and
// scriptPubKey, confirm the current account's native segwit xpub is one of its
// keys, attach the witness script to every input the descriptor locks, and build
// a signing config targeting those inputs at address index 0. The plan is
// wallet-agnostic: software signs it directly, Ledger signs it on-device.
function useGetDescriptorSigningPlan() {
  const network = useCurrentNetwork();
  const accountId = useCurrentAccountId();
  const nativeSegwitAccount = useCurrentNativeSegwitAccount();

  return (psbtHex: string, descriptor: string) => {
    if (!nativeSegwitAccount) throw new Error('No native segwit account available');

    const addressIndexKeychain = deriveAddressIndexKeychainFromAccount(
      nativeSegwitAccount.keychain
    )({
      changeIndex: 0,
      addressIndex: 0,
    });
    if (!addressIndexKeychain.publicKey) throw new Error('Unable to derive public key for signing');

    const { scriptPubKey, witnessScript, keys } = compileWshDescriptor(descriptor);

    const accountKey = findAccountKeyByPubkey(keys, addressIndexKeychain.publicKey);
    if (!accountKey)
      throw new Error('Current account (at address index 0) is not part of this descriptor');

    const tx = btc.Transaction.fromPSBT(hexToBytes(psbtHex));
    const inputIndexes = getDescriptorMatchingInputIndexes(tx, scriptPubKey);
    if (!inputIndexes.length) throw new Error('No PSBT input is locked by the provided descriptor');

    const derivationPath = makeNativeSegwitAddressIndexDerivationPath({
      network: network.chain.bitcoin.mode,
      accountIndex: accountId.accountIndex,
      changeIndex: 0,
      addressIndex: 0,
    });

    inputIndexes.forEach(index => tx.updateInput(index, { witnessScript }));
    const signingConfig = inputIndexes.map(index => ({ index, derivationPath }));

    return { tx, signingConfig, inputIndexes, keys, accountKey };
  };
}

// Signs a descriptor-locked PSBT with the current account, dispatching on wallet
// type: software signs through the shared `signPsbt` pipeline, Ledger routes
// through the multi-step device flow (the descriptor is threaded via nav state).
// HACK -- Cat21: the shared signer refuses the whole request when an input it is
// to sign gets no signature. The check at the end covers the Ledger path, whose
// signature comes back through an event: a locked input without ours is an
// error, never a falsely-signed PSBT. Upstream:
// The shared signer skips inputs it can't sign, so we treat any matched input
// left unsigned as a hard error rather than returning a falsely-signed PSBT.
export function useSignDescriptorPsbt() {
  const getDescriptorSigningPlan = useGetDescriptorSigningPlan();
  const { signPsbt } = usePsbtSigner();
  // HACK -- Cat21: the Ledger path signs outside `signPsbt`, so it passes the same gate itself.
  const passSigningGate = usePsbtSigningGate();
  const addressOf = useAddressOfScript();
  const readOurAddresses = useCheckAddresses();
  // HACK -- Cat21: whose keys sign here.
  const signedFor = useSignedFor();
  const { whenWallet } = useWalletType();
  const ledgerNavigate = useLedgerNavigate();
  const location = useLocation();

  // HACK -- Cat21: signs the coins the person approved only. Upstream:
  // return async (psbtHex: string, descriptor: string) => {
  return async (psbtHex: string, descriptor: string, approval: RequestApproval) => {
    const { tx, signingConfig, inputIndexes, keys, accountKey } = getDescriptorSigningPlan(
      psbtHex,
      descriptor
    );

    const request: SigningRequest = {
      kind: 'descriptor',
      positions: inputIndexes,
      isOurs: true,
    };

    const accountPubkeyHex = bytesToHex(accountKey.pubkey);
    function assertUserSigned(candidate: btc.Transaction) {
      function isInputMissingUserSig(index: number) {
        // HACK -- Cat21: an input that came final has nothing left to sign.
        if (isFinalInput(candidate.getInput(index))) return false;
        return !candidate
          .getInput(index)
          .partialSig?.some(([pubkey]) => bytesToHex(pubkey) === accountPubkeyHex);
      }
      if (inputIndexes.some(isInputMissingUserSig))
        throw new Error('Failed to add signature to descriptor input');
    }

    const signedTx = await whenWallet({
      // HACK -- Cat21: the signer works out the config from the request. Upstream:
      // software: () => signPsbt({ tx, signingConfig }),
      // ledger() {
      software: () => signPsbt({ tx, approval, request }),
      async ledger() {
        // Ledger can only register a wallet policy whose keys are extended keys
        // (`[fingerprint/path]xpub`). We convert the account's key, but a co-signer
        // supplied as a raw public key has no xpub/origin and cannot be expressed
        // in a Ledger policy: fail fast with a clear message instead of a masked
        // on-device rejection.
        if (keys.some(key => key !== accountKey && !key.bip32))
          throw new Error(
            'Ledger cannot sign this descriptor: another signer is a raw public key. Ledger requires every key to be an extended public key (xpub). Sign this contract with a software wallet instead.'
          );

        const unlock = unlockOfWindow();
        const wallet = await readOurAddresses();
        const { signingConfig: stillToSign, coins } = await passSigningGate({
          tx,
          request,
          allowedSighash: undefined,
          approval,
        });
        // Every locked input already carries our signature.
        if (stillToSign.length === 0) return tx;

        void ledgerNavigate.toConnectAndSignBitcoinTransactionStep(
          tx.toPSBT(),
          // HACK -- Cat21: without the inputs that carry our signature. Upstream:
          // signingConfig,
          signingConfig.filter(({ index }) => stillToSign.some(input => input.index === index)),
          location,
          descriptor
        );
        const signed = await listenForBitcoinTxLedgerSigning(bytesToHex(tx.toPSBT()));
        // HACK -- Cat21: asked again, the device can take minutes.
        await assertSignedForOwnWallet(signedFor, unlock);
        // An answer without our signature gets the sentence that says so.
        if (signed) assertUserSigned(signed);
        assertSignedAsShown(tx, signed, approval.shown, { coins, wallet, addressOf });
        return signed;
      },
    })();

    assertUserSigned(signedTx);

    return signedTx;
  };
}
