import { Box, styled } from 'leather-styles/jsx';

import type { Money } from '@leather.io/models';
import { Approver, Caption, ItemLayout, SkeletonLoader } from '@leather.io/ui';

import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: the fiat half is empty when no price is known.
import { formatFiat } from '@app/common/fiat-value';
import { useAccountDisplayName } from '@app/common/hooks/account/use-account-names';
import { AccountNameLayout } from '@app/components/account/account-name';
import {
  UncheckedCoinsLine,
  uncheckedAmountText,
} from '@app/components/balance/unchecked-coins-line';
import { useCurrentStacksAccount } from '@app/store/accounts/blockchain/stacks/stacks-account.hooks';
import { AccountAvatarItem } from '@app/ui/components/account/account-avatar/account-avatar-item';

/* HACK -- Cat21: the data-testid prefix of the unchecked state. */
const signingAccountUncheckedPrefix = 'signing-account-balance-unchecked';

interface SigningAccountCardProps {
  address: React.ReactNode;
  availableBalance: Money;
  /* HACK -- Cat21: null when no price is known. Upstream:
  fiatBalance: Money;
  */
  fiatBalance: Money | null;
  isLoadingBalance: boolean;
  /* HACK -- Cat21: the BTC coins the cat probe could not check; while there
     are any, the card reads "Unknown" with why. The Stacks cards have none. */
  unchecked?: readonly { cause: string }[];
}
export function SigningAccountCard({
  address,
  availableBalance,
  fiatBalance,
  isLoadingBalance,
  unchecked = [],
}: SigningAccountCardProps) {
  const account = useCurrentStacksAccount();

  const stxAddress = account?.address || '';
  const { data: name = '', isLoading: isLoadingName } = useAccountDisplayName({
    address: stxAddress,
    index: account?.accountIndex ?? 0,
  });

  /* HACK -- Cat21: an unchecked coin makes the amount unknown: "Unknown",
     why, and "Try again", never a number. */
  if (unchecked.length > 0) {
    return (
      <Approver.Section>
        <Approver.Subheader>With account</Approver.Subheader>
        <Box mb="space.03">
          <ItemLayout
            img={
              <AccountAvatarItem
                index={account?.accountIndex ?? 0}
                publicKey={account?.stxPublicKey ?? ''}
              />
            }
            titleLeft={<AccountNameLayout isLoading={isLoadingName}>{name}</AccountNameLayout>}
            captionLeft={address}
            titleRight={
              <styled.span
                textStyle="label.02"
                data-testid={`${signingAccountUncheckedPrefix}-unknown`}
              >
                {uncheckedAmountText}
              </styled.span>
            }
          />
          <UncheckedCoinsLine unchecked={unchecked} testIdPrefix={signingAccountUncheckedPrefix} />
        </Box>
      </Approver.Section>
    );
  }

  const titleRight = (
    <SkeletonLoader isLoading={isLoadingBalance} width="96px">
      <styled.span textStyle="label.02">
        {formatCurrency(availableBalance, { preset: 'pad-decimals' })}
      </styled.span>
    </SkeletonLoader>
  );

  const captionRight = (
    <SkeletonLoader isLoading={isLoadingBalance} width="48px">
      {/* HACK -- Cat21: no fiat line when no price is known. Upstream:
      <Caption>{formatCurrency(fiatBalance)}</Caption>
      */}
      {fiatBalance ? <Caption>{formatFiat(fiatBalance)}</Caption> : null}
    </SkeletonLoader>
  );

  return (
    <Approver.Section>
      <Approver.Subheader>With account</Approver.Subheader>
      <Box mb="space.03">
        <ItemLayout
          img={
            <AccountAvatarItem
              index={account?.accountIndex ?? 0}
              publicKey={account?.stxPublicKey ?? ''}
            />
          }
          titleLeft={<AccountNameLayout isLoading={isLoadingName}>{name}</AccountNameLayout>}
          captionLeft={address}
          titleRight={titleRight}
          captionRight={captionRight}
        />
      </Box>
    </Approver.Section>
  );
}
