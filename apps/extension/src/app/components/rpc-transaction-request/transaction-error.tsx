import { FormError } from '@app/components/form-error';

interface TransactionErrorProps {
  isInsufficientBalance: boolean;
  isLoading: boolean;
  /** HACK -- Cat21: why the balance is not enough, when the wallet knows. */
  text?: string;
}
/* HACK -- Cat21: with the reason. Upstream:
export function TransactionError({ isInsufficientBalance, isLoading }: TransactionErrorProps) {
*/
export function TransactionError({
  isInsufficientBalance,
  isLoading,
  text = 'Available balance insufficient',
}: TransactionErrorProps) {
  if (isLoading) return null;
  if (isInsufficientBalance) return <FormError text={text} />;
  return null;
}
