import { createMoney, truncateMiddle } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { PsbtInput } from '@app/features/psbt-signer/hooks/use-parsed-inputs';
import { BadgeWithTooltip } from '@app/ui/components/badge/badge-with-tooltip';

import { PsbtInputOutputItemLayout } from '../../psbt-input-output-item.layout';

const hoverLabel = `Value you're approving as contribution to transaction.`;

interface PsbtInputItemProps {
  utxo: PsbtInput;
  /** HACK -- Cat21: whether anything but the request says how much the coin is. */
  isAmountKnown: boolean;
}

export function PsbtInputItem({ utxo, isAmountKnown }: PsbtInputItemProps) {
  if (utxo.address === null) return null;

  return (
    <PsbtInputOutputItemLayout
      address={truncateMiddle(utxo.address)}
      addressHoverLabel={utxo.address}
      // HACK -- Cat21: upstream: amount={formatCurrency(createMoney(utxo.value, 'BTC'))}
      amount={isAmountKnown ? formatCurrency(createMoney(utxo.value, 'BTC')) : 'Amount not known'}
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
