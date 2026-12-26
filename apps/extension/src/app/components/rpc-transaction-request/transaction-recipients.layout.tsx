// HACK -- Cat21: the test id of the amount.
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { HStack, styled } from 'leather-styles/jsx';

import type { Money } from '@leather.io/models';
import { AddressDisplayer, Approver, Avatar, ItemLayout, UserIcon } from '@leather.io/ui';

import type { TransferRecipient } from '@shared/models/form.model';

import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: the fiat half is empty when no price is known.
import { formatFiat } from '@app/common/fiat-value';
import { Divider } from '@app/components/layout/divider';

interface TransactionRecipientsLayoutProps {
  avatar: React.ReactNode;
  caption: string;
  recipients: TransferRecipient[];
  title: string;
  /* HACK -- Cat21: null when no price is known. Upstream:
  convertToFiatAmount(value: Money): Money;
  */
  convertToFiatAmount(value: Money): Money | null;
}
export function TransactionRecipientsLayout({
  avatar,
  caption,
  recipients,
  title,
  convertToFiatAmount,
}: TransactionRecipientsLayoutProps) {
  return recipients.map(({ address, amount }) => {
    const fiatAmount = convertToFiatAmount(amount);

    /* HACK -- Cat21: the amount with its test id. Upstream:
    const titleRight = formatCurrency(amount);
    */
    const titleRight = (
      <styled.span textStyle="label.02" data-testid={SendCryptoAssetSelectors.SendRequestAmount}>
        {formatCurrency(amount)}
      </styled.span>
    );
    /* HACK -- Cat21: Upstream:
    const captionRight = formatCurrency(fiatAmount);
    */
    const captionRight = formatFiat(fiatAmount);

    return (
      <Approver.Section key={address}>
        <Approver.Subheader>You'll send</Approver.Subheader>

        <ItemLayout
          img={avatar}
          titleLeft={title}
          captionLeft={caption}
          titleRight={titleRight}
          captionRight={captionRight}
        />

        <Divider mt="space.05" mb="space.04" />

        <Approver.Subheader>To address</Approver.Subheader>
        <HStack key={address} alignItems="center" gap="space.04" pb="space.03">
          <Avatar
            size="lg"
            bg="ink.component-background-hover"
            outlineColor="ink.component-background-hover"
            icon={<UserIcon />}
          />
          <AddressDisplayer
            data-testid={SharedComponentsSelectors.AddressDisplayer}
            address={address}
          />
        </HStack>
      </Approver.Section>
    );
  });
}
