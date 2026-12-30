import { truncateMiddle } from '@leather.io/utils';

import { useAmountText } from '@app/features/psbt-signer/hooks/use-amount-text';
import { PsbtInput } from '@app/features/psbt-signer/hooks/use-parsed-inputs';
import { BadgeWithTooltip } from '@app/ui/components/badge/badge-with-tooltip';

import { PsbtInputOutputItemLayout } from '../../psbt-input-output-item.layout';

const hoverLabel = `Value you're approving as contribution to transaction.`;

export function PsbtInputItem({ utxo }: { utxo: PsbtInput }) {
  const amountText = useAmountText();
  if (utxo.address === null) return null;

  return (
    <PsbtInputOutputItemLayout
      address={truncateMiddle(utxo.address)}
      addressHoverLabel={utxo.address}
      // HACK -- Cat21: in the unit of its size, with the value in dollars. Upstream:
      // amount={formatCurrency(createMoney(utxo.value, 'BTC'))}
      amount={amountText(utxo.value)}
      label={
        utxo.toSign ? (
          <BadgeWithTooltip hoverLabel={hoverLabel} label="Approve" outlined />
        ) : undefined
      }
      txId={truncateMiddle(utxo.txid)}
      txIdHoverLabel={utxo.txid}
    />
  );
}
