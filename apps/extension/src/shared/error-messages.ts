/* HACK -- Cat21: no message for a memo, a token without decimals or a token balance. */
export enum FormErrorMessages {
  AmountRequired = 'Enter an amount',
  BnsAddressNotFound = 'Address not found',
  CannotDeterminePrecision = 'Cannot determine decimal precision',
  IncorrectNetworkAddress = 'Address is for incorrect network',
  InvalidAddress = 'Address is not valid',
  InsufficientFunds = 'Insufficient funds',
  MustBeNumber = 'Amount must be a number',
  MustBePositive = 'Amount must be greater than zero',
  SameAddress = 'Cannot send to yourself',
  TooMuchPrecision = 'Token can only have {decimals} decimals',
}
