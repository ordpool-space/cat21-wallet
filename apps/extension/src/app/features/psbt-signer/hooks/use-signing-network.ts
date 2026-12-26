import { useMemo } from 'react';

import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import type { SigningNetwork } from '../psbt-signing.types';

/** The network this window's request is for. */
export function useSigningNetwork(): SigningNetwork {
  const { name, chain } = useCurrentNetwork();
  const { bitcoinUrl, mode } = chain.bitcoin;
  return useMemo(() => ({ name, mode, bitcoinUrl }), [bitcoinUrl, mode, name]);
}
