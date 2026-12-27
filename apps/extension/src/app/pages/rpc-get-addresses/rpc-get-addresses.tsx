import { Stack } from 'leather-styles/jsx';

import { closeWindow } from '@shared/utils';

import { useSwitchAccountSheet } from '@app/common/switch-account/use-switch-account-sheet-context';
import { CurrentAccountDisplayer } from '@app/features/current-account/current-account-displayer';
// HACK -- Cat21: see its use below.
import { PsbtRequestNetwork } from '@app/features/psbt-signer/psbt-request-network';
import { textOfShown } from '@app/features/shown-fee/text-of-shown';
import { useOnOriginTabClose } from '@app/routes/hooks/use-on-tab-closed';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { ConnectAccountLayout } from '../../components/connect-account/connect-account.layout';
import { useGetAddresses } from './use-get-addresses';

export function RpcGetAddresses() {
  // HACK -- Cat21: `notConnectable` and `onUserDenies` for an account without a bitcoin address,
  // and `saveConnection`.
  const {
    focusInitiatingTab,
    origin,
    notConnectable,
    saveConnection,
    onUserApproveGetAddresses,
    onUserDenies,
  } = useGetAddresses();

  useOnOriginTabClose(() => closeWindow());

  const { toggleSwitchAccount } = useSwitchAccountSheet();
  const account = useCurrentAccountId();
  const network = useCurrentNetwork();

  if (origin === null) {
    closeWindow();
    throw new Error('Origin is null');
  }

  return (
    <ConnectAccountLayout
      requester={origin}
      onClickRequestedByLink={focusInitiatingTab}
      // HACK -- Cat21: names a network that is not mainnet, since the site gets addresses of it.
      switchAccount={
        <Stack gap="space.04">
          <CurrentAccountDisplayer onSelectAccount={toggleSwitchAccount} />
          <PsbtRequestNetwork />
        </Stack>
      }
      onBeforeAnimation={saveConnection}
      onUserApprovesGetAddresses={onUserApproveGetAddresses}
      notConnectable={notConnectable}
      onUserDenies={onUserDenies}
      // HACK -- Cat21: see `ApproveButton`.
      shown={textOfShown([account, network.id])}
    />
  );
}
