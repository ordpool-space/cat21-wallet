import { PsbtInput } from '@app/features/psbt-signer/hooks/use-parsed-inputs';
import { usePsbtSignerContext } from '@app/features/psbt-signer/psbt-signer.context';

import { PsbtInputItem } from './components/psbt-input-item';
import { PsbtInputListLayout } from './components/psbt-input-list.layout';

export function PsbtInputList({ inputs }: { inputs: PsbtInput[] }) {
  const { unknownAmounts } = usePsbtSignerContext();
  return (
    <PsbtInputListLayout>
      {inputs.map((input, i) => (
        <PsbtInputItem key={i} utxo={input} isAmountKnown={!unknownAmounts.includes(i)} />
      ))}
    </PsbtInputListLayout>
  );
}
