import { Outlet } from 'react-router';

import { PsbtSigner } from '@app/features/psbt-signer/psbt-signer';

import { useRpcSignPsbt } from './use-rpc-sign-psbt';

export function RpcSignPsbt() {
  const {
    allowedSighash,
    broadcast,
    descriptor,
    indexesToSign,
    isBroadcasting,
    onSignPsbt,
    onCancel,
    onRefusalShown,
    origin,
    psbtHex,
    requestEnd,
  } = useRpcSignPsbt();

  return (
    <>
      <PsbtSigner
        allowedSighash={allowedSighash}
        descriptor={descriptor}
        indexesToSign={indexesToSign}
        isBroadcasting={isBroadcasting}
        origin={origin}
        onSignPsbt={onSignPsbt}
        onCancel={onCancel}
        onRefusalShown={onRefusalShown}
        psbtHex={psbtHex}
        requestEnd={requestEnd}
        willBroadcast={broadcast}
      />
      <Outlet />
    </>
  );
}
