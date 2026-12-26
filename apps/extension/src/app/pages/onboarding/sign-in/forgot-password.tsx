import { EnterMnemonic } from './enter-mnemonic';

export function ForgotPassword() {
  return (
    <EnterMnemonic
      title="Forgot password?"
      description="No worries, sign in with your Secret Keys and restore your wallet."
      // HACK -- Cat21: the stored wallet makes way once a password is set.
      canReplace
    />
  );
}
