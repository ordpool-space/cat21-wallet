import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { styled } from 'leather-styles/jsx';

import { Callout } from '@leather.io/ui';

import { useSigningNetwork } from './hooks/use-signing-network';

/** Which network the request is for, whenever it is not mainnet. */
export function PsbtRequestNetwork() {
  const { mode, name } = useSigningNetwork();
  if (mode === 'mainnet') return null;
  return (
    <styled.p mb="space.04" textStyle="label.02" data-testid={SendCryptoAssetSelectors.PsbtNetwork}>
      Network: {name}
    </styled.p>
  );
}

interface PsbtRefusalProps {
  reason: string | null;
}

/** Why nothing in the request can be signed. */
export function PsbtRefusal({ reason }: PsbtRefusalProps) {
  if (reason === null) return null;
  return (
    <Callout
      variant="error"
      mb="space.04"
      title="This request can’t be signed"
      data-testid={SendCryptoAssetSelectors.PsbtRefusal}
    >
      {reason}
    </Callout>
  );
}
