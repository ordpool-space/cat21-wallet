import { memo } from 'react';
import { useSelector } from 'react-redux';

import { useFormikContext } from 'formik';

import type { AccountId } from '@leather.io/models';

import { BitcoinSendFormValues, StacksSendFormValues } from '@shared/models/form.model';

import { useAccountDisplayName } from '@app/common/hooks/account/use-account-names';
import { AccountTotalBalance } from '@app/components/account-total-balance';
import { AccountAddresses } from '@app/components/account/account-addresses';
import { AccountListItemLayout } from '@app/components/account/account-list-item.layout';
import { AccountNameLayout } from '@app/components/account/account-name';
import { useNativeSegwitPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { StacksAccount } from '@app/store/accounts/blockchain/stacks/stacks-account.models';
import { selectCurrentAccount } from '@app/store/software-keys/software-key.selectors';
import { AccountAvatarItem } from '@app/ui/components/account/account-avatar/account-avatar-item';

/* HACK -- Cat21: the active account shows what the send form shows. */
import { ActiveAccountSendBalance } from './active-account-send-balance';

interface AccountListItemProps {
  stacksAccount: StacksAccount;
  accountId: AccountId;
  onClose(): void;
  /* HACK -- Cat21: whether the Bitcoin send form opened the list. */
  isBitcoinSend: boolean;
}
export const AccountListItem = memo(function AccountListItem({
  accountId,
  stacksAccount,
  onClose,
  isBitcoinSend,
}: AccountListItemProps) {
  const { setFieldValue } = useFormikContext<BitcoinSendFormValues | StacksSendFormValues>();
  const currentAccount = useSelector(selectCurrentAccount);
  const stacksAddress = stacksAccount?.address || '';
  const { data: name = '' } = useAccountDisplayName({
    address: stacksAddress,
    index: accountId.accountIndex,
  });
  const bitcoinSigner = useNativeSegwitPayer(accountId);
  const bitcoinAddress = bitcoinSigner?.({ changeIndex: 0, addressIndex: 0 }).address || '';

  /* HACK -- Cat21: the active account is the one that pays, with its BTC only
     on the Bitcoin form. */
  const paysWithBitcoin =
    isBitcoinSend &&
    currentAccount.fingerprint === accountId.fingerprint &&
    currentAccount.accountIndex === accountId.accountIndex;

  function onSelectAccount() {
    /* HACK -- Cat21: the form decides which address is filled in, not its
       symbol: the SIP-10 form takes that from the token. Upstream:
    const isBitcoin = values.symbol === 'BTC';
    void setFieldValue('recipient', isBitcoin ? bitcoinAddress : stacksAddress, false);
    */
    void setFieldValue('recipient', isBitcoinSend ? bitcoinAddress : stacksAddress, false);
    onClose();
  }

  return (
    <AccountListItemLayout
      fingerprint={currentAccount.fingerprint}
      accountIndex={accountId.accountIndex}
      accountAddresses={<AccountAddresses accountId={accountId} />}
      accountName={<AccountNameLayout>{name}</AccountNameLayout>}
      avatar={
        <AccountAvatarItem
          index={accountId.accountIndex}
          publicKey={stacksAccount?.stxPublicKey || ''}
        />
      }
      /* HACK -- Cat21: on the Bitcoin form the active account shows what that
         form shows (what it can pay from, or why that is not known); other
         accounts, and every account on a Stacks form, show their total. Upstream:
      balanceLabel={<AccountTotalBalance accountId={accountId} />}
      */
      balanceLabel={
        paysWithBitcoin ? (
          <ActiveAccountSendBalance />
        ) : (
          <AccountTotalBalance accountId={accountId} />
        )
      }
      isSelected={false}
      isLoading={false}
      onSelectAccount={onSelectAccount}
    />
  );
});
