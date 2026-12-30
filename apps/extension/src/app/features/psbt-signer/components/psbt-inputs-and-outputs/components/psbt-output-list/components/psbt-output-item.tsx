import { truncateMiddle } from '@leather.io/utils';

import { useAmountText } from '@app/features/psbt-signer/hooks/use-amount-text';
import { PsbtOutput } from '@app/features/psbt-signer/hooks/use-parsed-outputs';
import { BadgeWithTooltip } from '@app/ui/components/badge/badge-with-tooltip';

import { PsbtInputOutputItemLayout } from '../../psbt-input-output-item.layout';

const hoverLabel = 'Value you’ll receive after this transaction is complete.';

export function PsbtOutputItem({ output }: { output: PsbtOutput }) {
  const amountText = useAmountText();
  if (output.address === null) return null;

  return (
    <PsbtInputOutputItemLayout
      address={truncateMiddle(output.address)}
      addressHoverLabel={output.address}
      // HACK -- Cat21: in the unit of its size, with the value in dollars. Upstream:
      // amount={formatCurrency(createMoney(Number(output.value), 'BTC'))}
      amount={amountText(output.value)}
      label={
        output.toSign ? (
          <BadgeWithTooltip outlined hoverLabel={hoverLabel} label="You" />
        ) : undefined
      }
    />
  );
}
