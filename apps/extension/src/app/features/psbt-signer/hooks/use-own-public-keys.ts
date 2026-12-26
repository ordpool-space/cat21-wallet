import { useCurrentAccountNativeSegwitIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useCurrentAccountTaprootIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';

import type { OwnPublicKeys } from '../psbt-signing-plan';

/** The public keys the wallet signs a site's request with: the account's two 0/0 keys. */
export function useOwnPublicKeys(): OwnPublicKeys {
  const { publicKey: segwit } = useCurrentAccountNativeSegwitIndexZeroPayer();
  const { publicKey: taproot } = useCurrentAccountTaprootIndexZeroPayer();
  return { segwit, taproot };
}
