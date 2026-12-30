import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { Virtuoso } from 'react-virtuoso';

import { Box } from 'leather-styles/jsx';

import { Sheet, SheetHeader } from '@leather.io/ui';

import { useFilteredBitcoinAccounts } from '@app/store/accounts/blockchain/bitcoin/bitcoin.ledger';
import { useStacksAccounts } from '@app/store/accounts/blockchain/stacks/stacks-account.hooks';
import { VirtuosoWrapperSheet } from '@app/ui/components/virtuoso-wrapper-sheet';

import { AccountListItem } from './account-list-item';
/* HACK -- Cat21: why the active account's amount is not known, above the list. */
import { ActiveAccountSendBalanceNotice } from './active-account-send-balance';

export function RecipientAccountsSheet() {
  const stacksAccounts = useStacksAccounts();
  const navigate = useNavigate();

  const onGoBack = useCallback(() => navigate('..', { replace: true }), [navigate]);
  const bitcoinAccounts = useFilteredBitcoinAccounts();
  const btcAddressesNum = bitcoinAccounts.length / 2;
  const stacksAddressesNum = stacksAccounts.length;

  if (stacksAddressesNum === 0 && btcAddressesNum === 0) return null;
  const accountNum = stacksAddressesNum || btcAddressesNum;

  return (
    <Sheet
      header={<SheetHeader title="My accounts" />}
      isShowing
      onClose={onGoBack}
      wrapChildren={false}
    >
      {/* HACK -- Cat21: the active account's reason and "Try again", outside
          the pressable rows. */}
      <ActiveAccountSendBalanceNotice />
      <VirtuosoWrapperSheet>
        <Virtuoso
          itemContent={index => {
            const account = stacksAccounts[index];
            if (!account) return null;
            return (
              <Box key={`${account.fingerprint}-${account.index}`} py="space.03" px="space.05">
                <AccountListItem stacksAccount={account} onClose={onGoBack} accountId={account} />
              </Box>
            );
          }}
          totalCount={accountNum}
        />
      </VirtuosoWrapperSheet>
    </Sheet>
  );
}
