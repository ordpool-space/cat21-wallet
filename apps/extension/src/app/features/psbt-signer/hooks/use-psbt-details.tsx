import { useCallback, useMemo } from 'react';

import type { TransactionInput, TransactionOutput } from '@scure/btc-signer/psbt';

import { createMoney, subtractMoney, sumNumbers } from '@leather.io/utils';

import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { useParsedInputs } from './use-parsed-inputs';
import { useParsedOutputs } from './use-parsed-outputs';

interface UsePsbtDetailsArgs {
  inputs: TransactionInput[];
  indexesToSign?: number[];
  outputs: TransactionOutput[];
}
export function usePsbtDetails({ inputs, indexesToSign, outputs }: UsePsbtDetailsArgs) {
  const network = useCurrentNetwork();
  const parsedInputs = useParsedInputs({ inputs, indexesToSign });
  const parsedOutputs = useParsedOutputs({ outputs, network });

  const defaultToAdvancedView = useCallback(() => {
    const noInputs = !inputs.length;
    const noOutputs = !outputs.length;
    return noInputs || noOutputs;
  }, [inputs.length, outputs.length]);

  // HACK -- Cat21: what leaves and arrives per address comes from the inputs the wallet
  // signs (`signedAmounts`). Upstream sums both up here by the account's two addresses.
  // The fee is null when the outputs take more than the inputs hold; upstream has 0 then.
  const fee = useMemo(() => {
    const spent = createMoney(sumNumbers(parsedInputs.map(({ value }) => value)), 'BTC');
    const paid = createMoney(sumNumbers(parsedOutputs.map(({ value }) => value)), 'BTC');
    return spent.amount.isLessThan(paid.amount) ? null : subtractMoney(spent, paid);
  }, [parsedInputs, parsedOutputs]);

  return {
    fee,
    psbtInputs: parsedInputs,
    psbtOutputs: parsedOutputs,
    shouldDefaultToAdvancedView: defaultToAdvancedView(),
  };
}
