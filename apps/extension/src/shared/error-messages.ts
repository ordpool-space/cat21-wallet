/* HACK -- Cat21: no message for a memo, a name, a token without decimals or a token balance. */
export enum FormErrorMessages {
  AmountRequired = 'Enter an amount',
  CannotDeterminePrecision = 'Cannot determine decimal precision',
  IncorrectNetworkAddress = 'Address is for incorrect network',
  InvalidAddress = 'Address is not valid',
  InsufficientFunds = 'Insufficient funds',
  MustBeNumber = 'Amount must be a number',
  MustBePositive = 'Amount must be greater than zero',
  TooMuchPrecision = 'Token can only have {decimals} decimals',
}
