import { AddressVersion, privateKeyToPublic, publicKeyToAddress } from '@stacks/transactions';

import { deriveRootKeychainFromMnemonicSync } from '@leather.io/crypto';
import { deriveStxPrivateKey } from '@leather.io/stacks';

/* HACK -- Cat21: Stacks off in cat21-wallet. Its only production caller, the
   Stacks half of the restore lookup (software-key.actions.ts), is commented
   out; the export stays for the upstream sync, and the restore spec derives a
   Stacks address with it. */
export function getStacksAddressByIndex(secretKey: string, addressVersion: AddressVersion) {
  return (index: number) => {
    const accountPrivateKey = deriveStxPrivateKey({
      keychain: deriveRootKeychainFromMnemonicSync(secretKey),
      index,
    });

    const pubKey = privateKeyToPublic(accountPrivateKey);
    return publicKeyToAddress(addressVersion, pubKey);
  };
}
