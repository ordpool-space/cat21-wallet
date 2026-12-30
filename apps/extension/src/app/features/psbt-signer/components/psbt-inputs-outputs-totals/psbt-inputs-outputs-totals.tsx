import { Fragment } from 'react';

import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Box, styled } from 'leather-styles/jsx';

import { usePsbtSignerContext } from '@app/features/psbt-signer/psbt-signer.context';

import { useAmountText } from '../../hooks/use-amount-text';
import type { AmountGroup, UnsignedCoin } from '../../signed-amounts';
import { PsbtRequestDetailsSectionHeader } from '../psbt-request-details-section-header';
import { PsbtRequestDetailsSectionLayout } from '../psbt-request-details-section.layout';
import { PsbtAddressAmounts } from './components/psbt-address-amounts';

type AmountText = ReturnType<typeof useAmountText>;

function GroupAmounts({ group, title }: { group: AmountGroup; title: string | null }) {
  const amountText = useAmountText();
  const transferred = group.amounts.filter(({ amount }) => amount > 0n);
  const received = group.amounts.filter(({ amount }) => amount < 0n);
  // With one card the text about what can change names the protected output.
  const protectedOutput = title ? group.protectedOutput : null;
  return (
    <PsbtRequestDetailsSectionLayout p="unset" data-testid={SendCryptoAssetSelectors.PsbtAmounts}>
      {title ? (
        <styled.span textStyle="caption.01" color="ink.text-subdued" px="space.05" pt="space.05">
          {title}
        </styled.span>
      ) : null}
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

/** What an older signature leaves open; one that fixes every output needs no word. */
const olderSignature = {
  every: '',
  'every-output': '',
  one: ' That signature does not protect every output.',
  none: ' That signature protects no output, so this coin can be sent anywhere.',
  unknown: ' What that signature protects could not be checked.',
};

function unsignedText(
  { address, amount, signedFor, spentBy }: UnsignedCoin,
  amountText: AmountText
): string {
  const isOwnRules = spentBy === 'own-rules';
  const coin = isOwnRules ? `${amountText(amount)} held` : 'your coin';
  const why = signedFor
    ? `which is already signed.${olderSignature[signedFor]}`
    : 'which this request does not ask you to sign.';
  const text = `This transaction also spends ${coin} at ${address}, ${why}`;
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

/** Whether a card has anything on it; with one card the text below names the protected output. */
function isOnScreen({ amounts, protectedOutput }: AmountGroup, isOneOfSeveral: boolean): boolean {
  return amounts.length > 0 || (isOneOfSeveral && protectedOutput !== null);
}

/* HACK -- Cat21: what the person can lose through the signatures, whatever form their address has,
 * in one card, or in one per input when each fixes an output of its own. The amounts come first, the
 * lines about single coins after them. Upstream shows the totals of the account's two addresses. */
export function PsbtInputsOutputsTotals() {
  const { groups, ownRules, unsigned } = usePsbtSignerContext().amounts;
  const amountText = useAmountText();
  const isSeveral = groups.length > 1;
  const cards = groups.filter(group => isOnScreen(group, isSeveral));
  return (
    <>
      {cards.length > 1 ? (
        <styled.p textStyle="body.02" data-testid={SendCryptoAssetSelectors.PsbtAmountsCount}>
          {`${cards.length} amounts. They can count the same coin more than once, do not add them up.`}
        </styled.p>
      ) : null}
      {cards.map(group => (
        <GroupAmounts
          key={group.positions.join()}
          group={group}
          title={isSeveral ? cardTitle(group) : null}
        />
      ))}
      {unsigned.map(coin => (
        <styled.span
          key={coin.position}
          textStyle="body.02"
          overflowWrap="anywhere"
          data-testid={SendCryptoAssetSelectors.PsbtUnsignedCoin}
        >
          {unsignedText(coin, amountText)}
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
    </>
  );
}
