import { Fragment } from 'react';

import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Box, styled } from 'leather-styles/jsx';

import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { usePsbtSignerContext } from '@app/features/psbt-signer/psbt-signer.context';

import type { AmountGroup, UnsignedCoin } from '../../signed-amounts';
import { PsbtRequestDetailsSectionHeader } from '../psbt-request-details-section-header';
import { PsbtRequestDetailsSectionLayout } from '../psbt-request-details-section.layout';
import { PsbtAddressAmounts } from './components/psbt-address-amounts';

function amountText(amount: bigint): string {
  return formatCurrency(createMoney(Number(amount), 'BTC'));
}

function GroupAmounts({ group, title }: { group: AmountGroup; title: string | null }) {
  const transferred = group.amounts.filter(({ amount }) => amount > 0n);
  const received = group.amounts.filter(({ amount }) => amount < 0n);
  // With one card the text about what can change names the protected output.
  const protectedOutput = title ? group.protectedOutput : null;
  if (group.amounts.length === 0 && group.missing.length === 0 && !protectedOutput) return null;
  return (
    <PsbtRequestDetailsSectionLayout p="unset" data-testid={SendCryptoAssetSelectors.PsbtAmounts}>
      {title ? (
        <styled.span textStyle="caption.01" color="ink.text-subdued" px="space.05" pt="space.05">
          {title}
        </styled.span>
      ) : null}
      {group.missing.map((address, index) => (
        <styled.span
          key={index}
          textStyle="label.02"
          overflowWrap="anywhere"
          px="space.05"
          pt="space.05"
          data-testid={SendCryptoAssetSelectors.PsbtMissingAmount}
        >
          {`Not complete: the amount of your coin at ${address} is not known.`}
        </styled.span>
      ))}
      {transferred.length > 0 ? (
        <Box p="space.05" data-testid={SendCryptoAssetSelectors.PsbtTransfer}>
          <PsbtRequestDetailsSectionHeader title="You'll transfer" />
          <PsbtAddressAmounts amounts={transferred} />
        </Box>
      ) : null}
      {transferred.length > 0 && received.length > 0 ? <styled.hr border="default" /> : null}
      {received.length > 0 ? (
        <Box p="space.05" data-testid={SendCryptoAssetSelectors.PsbtReceive}>
          <PsbtRequestDetailsSectionHeader title="You'll receive" />
          <PsbtAddressAmounts amounts={received} />
        </Box>
      ) : null}
      {protectedOutput ? (
        <styled.span
          textStyle="caption.01"
          overflowWrap="anywhere"
          px="space.05"
          pb="space.05"
          data-testid={SendCryptoAssetSelectors.PsbtProtected}
        >
          {`Protected output: ${amountText(protectedOutput.amount)} to ${protectedOutput.address ?? 'a script without an address'}`}
        </styled.span>
      ) : null}
    </PsbtRequestDetailsSectionLayout>
  );
}

/** Positions counted as a person counts them: "input 1", "inputs 1, 2 and 3". */
function inputsText(positions: number[]): string {
  const numbers = positions.map(position => String(position + 1));
  const last = numbers.pop();
  return numbers.length > 0 ? `inputs ${numbers.join(', ')} and ${last}` : `input ${last}`;
}

/** Which inputs a card is about, and which other coins of ours it counts. */
function cardTitle({ positions, spentWith }: AmountGroup): string {
  const text = [positions, spentWith].flatMap(group =>
    group.length > 0 ? [inputsText(group)] : []
  );
  return `I${text.join(', spent together with ').slice(1)}`;
}

function unsignedText({ address, amount, spentBy }: UnsignedCoin): string {
  const isOwnRules = spentBy === 'own-rules';
  const coin = isOwnRules && amount !== null ? `${amountText(amount)} held` : 'your coin';
  const text = `This transaction also spends ${coin} at ${address}, which this request does not ask you to sign.`;
  return isOwnRules ? `${text} This coin has its own spending rules.` : text;
}

/** What stands before a name in "It carries A, B and C". */
function wordsBefore(index: number, count: number): string {
  if (index === 0) return ' It carries ';
  return index === count - 1 ? ' and ' : ', ';
}

/** Every asset on the coin, a shortened name with the full one in its tooltip. */
function CarriedText({ carries: { assets, isComplete } }: Pick<UnsignedCoin, 'carries'>) {
  return (
    <>
      {assets.map(({ name, fullName }, index) => (
        <Fragment key={index}>
          {wordsBefore(index, assets.length)}
          <span title={fullName ?? undefined}>{name}</span>
        </Fragment>
      ))}
      {assets.length > 0 ? '.' : null}
      {isComplete
        ? null
        : ` What ${assets.length > 0 ? 'else ' : ''}it carries could not be checked.`}
    </>
  );
}

/* HACK -- Cat21: what the person can lose through the signatures, whatever form their address has,
 * in one card, or in one per input when each fixes an output of its own. The coins no card names as
 * an amount of ours stand above. Upstream shows the totals of the account's two addresses. */
export function PsbtInputsOutputsTotals() {
  const { groups, ownRules, unsigned } = usePsbtSignerContext().amounts;
  return (
    <>
      {unsigned.map(coin => (
        <styled.span
          key={coin.position}
          textStyle="body.02"
          overflowWrap="anywhere"
          data-testid={SendCryptoAssetSelectors.PsbtUnsignedCoin}
        >
          {unsignedText(coin)}
          <CarriedText carries={coin.carries} />
        </styled.span>
      ))}
      {ownRules.map(({ address, amount, position }) => (
        <styled.span
          key={position}
          textStyle="body.02"
          overflowWrap="anywhere"
          data-testid={SendCryptoAssetSelectors.PsbtOwnRules}
        >
          {`You also sign for ${amountText(amount)} held at ${address}. This coin has its own spending rules.`}
        </styled.span>
      ))}
      {groups.map(group => (
        <GroupAmounts
          key={group.positions.join()}
          group={group}
          title={groups.length > 1 ? cardTitle(group) : null}
        />
      ))}
    </>
  );
}
