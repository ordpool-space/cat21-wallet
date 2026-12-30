import { RecipientField } from '../../../components/recipient-fields/recipient-field';

/* HACK -- Cat21: the recipient field of the bitcoin send form, which takes an address only. */

export function TransferRecipientField() {
  return <RecipientField />;
}
