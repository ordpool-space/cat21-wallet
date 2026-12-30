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
// HACK -- Cat21: the person's setting to hide amounts.
import { PrivateText } from '@app/components/privacy/private-text';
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
     are any, the card reads "Unknown" with why. Required, so a caller
     cannot forget it. */
  unchecked: readonly { cause: string }[];
}
export function SigningAccountCard({
  address,
  availableBalance,
  fiatBalance,
  isLoadingBalance,
  unchecked,
}: SigningAccountCardProps) {
  const account = useCurrentStacksAccount();

  const { data: name } = useAccountDisplayName({ index: account?.accountIndex ?? 0 });

  /* HACK -- Cat21: an unchecked coin makes the amount unknown: "Unknown",
     why below the row, and "Try again", never a number. Upstream:
  const titleRight = (
    <SkeletonLoader isLoading={isLoadingBalance} width="96px">
      <styled.span textStyle="label.02">
        {formatCurrency(availableBalance, { preset: 'pad-decimals' })}
      </styled.span>
    </SkeletonLoader>
  );
  */
  const isUnchecked = unchecked.length > 0;
  const titleRight = isUnchecked ? (
    <styled.span textStyle="label.02" data-testid={`${signingAccountUncheckedPrefix}-unknown`}>
      {uncheckedAmountText}
    </styled.span>
  ) : (
    <SkeletonLoader isLoading={isLoadingBalance} width="96px">
      <styled.span textStyle="label.02">
        <PrivateText>{formatCurrency(availableBalance, { preset: 'pad-decimals' })}</PrivateText>
      </styled.span>
    </SkeletonLoader>
  );

  /* HACK -- Cat21: no amount line while a coin is unchecked. Upstream:
  const captionRight = (
  */
  const captionRight = isUnchecked ? null : (
    <SkeletonLoader isLoading={isLoadingBalance} width="48px">
      {/* HACK -- Cat21: no fiat line when no price is known. Upstream:
      <Caption>{formatCurrency(fiatBalance)}</Caption>
      */}
      {fiatBalance ? (
        <Caption>
          <PrivateText>{formatFiat(fiatBalance)}</PrivateText>
        </Caption>
      ) : null}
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
          titleLeft={<AccountNameLayout>{name}</AccountNameLayout>}
          captionLeft={address}
          titleRight={titleRight}
          captionRight={captionRight}
        />
        {/* HACK -- Cat21: why the amount is unknown, and "Try again". */}
        {isUnchecked ? (
          <UncheckedCoinsLine unchecked={unchecked} testIdPrefix={signingAccountUncheckedPrefix} />
        ) : null}
      </Box>
    </Approver.Section>
  );
}
