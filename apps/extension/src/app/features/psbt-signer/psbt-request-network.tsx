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
  /** Reads the coins again; given only when that is all that may help the request. */
  onReadAgain?(): void;
  isReadingAgain: boolean;
}

/** Why nothing in the request can be signed. */
export function PsbtRefusal({ reason, onReadAgain, isReadingAgain }: PsbtRefusalProps) {
  if (reason === null) return null;
  return (
    <Callout
      variant="error"
      mb="space.04"
      title="This request can’t be signed"
      data-testid={SendCryptoAssetSelectors.PsbtRefusal}
    >
      {reason}
      {onReadAgain ? (
        <styled.button
          type="button"
          onClick={onReadAgain}
          aria-busy={isReadingAgain}
          disabled={isReadingAgain}
          _disabled={{ color: 'ink.text-non-interactive', cursor: 'default' }}
          display="block"
          mt="space.02"
          textStyle="label.02"
          textDecoration="underline"
          cursor="pointer"
          data-testid={SendCryptoAssetSelectors.PsbtReadAgain}
        >
          Try again
        </styled.button>
      ) : null}
    </Callout>
  );
}
