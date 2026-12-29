import { useNavigate } from 'react-router';

import { styled } from 'leather-styles/jsx';

import { RouteUrls } from '@shared/route-urls';

import { TextInputFieldError } from '@app/components/field-error';

import { SelectAccountButton } from '../recipient-accounts-dialog/select-account-button';
import { RecipientAddressTypeField } from '../recipient-address-type-field';

/* HACK -- Cat21: a recipient is an address, never a name. */

export function RecipientField() {
  const navigate = useNavigate();

  return (
    <>
      <RecipientAddressTypeField
        name="recipient"
        rightLabel={
          <SelectAccountButton
            onClick={() =>
              void navigate(RouteUrls.SendCryptoAssetFormRecipientAccounts, { replace: true })
            }
          />
        }
        placeholder="Recipient"
        topInputOverlay={<styled.span color="ink.text-primary">Address</styled.span>}
      />
      <TextInputFieldError name="recipient" />
    </>
  );
}
