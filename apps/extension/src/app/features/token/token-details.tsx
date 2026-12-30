import { useParams } from 'react-router';

import { parseTokenDetailsAssetId } from '@leather.io/features';
import { CryptoAssetProtocols } from '@leather.io/models';
import { deserializeAssetId } from '@leather.io/utils';

import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
import { useCurrentAccountId } from '@app/store/accounts/account';

import { BitcoinTokenDetails } from './bitcoin-token-details';
import { TokenDetailsError } from './token-details-error';

export function TokenDetails() {
  const { '*': encodedAssetId } = useParams();
  const assetId = parseTokenDetailsAssetId(encodedAssetId);

  const accountId = useCurrentAccountId();
  const account = useAccountAddresses(accountId);

  if (!assetId) {
    return <TokenDetailsError />;
  }

  const { protocol } = deserializeAssetId(assetId);

  // HACK -- Cat21: bitcoin is the only token with a page of its own.
  switch (protocol) {
    case CryptoAssetProtocols.nativeBtc:
      return <BitcoinTokenDetails accountId={accountId} account={account} />;
    default:
      return <TokenDetailsError />;
  }
}
