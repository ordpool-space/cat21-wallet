import { useCallback } from 'react';

import { getAddressFromOutScript, getBtcSignerLibNetworkConfigByMode } from '@leather.io/bitcoin';

import { useSigningNetwork } from './use-signing-network';

/** The address of an output script on the network of the request; `null` when it has none. */
export function useAddressOfScript(): (script: Uint8Array) => string | null {
  const { mode } = useSigningNetwork();
  return useCallback(
    script => getAddressFromOutScript(script, getBtcSignerLibNetworkConfigByMode(mode)),
    [mode]
  );
}
