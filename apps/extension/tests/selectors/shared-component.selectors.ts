export enum SharedComponentsSelectors {
  // AddressDisplayer
  AddressDisplayer = 'address-displayer',
  AddressDisplayerPart = 'address-displayer-part',

  // AccountCard
  AccountCardBalanceText = 'account-card-balance-text',

  // InfoCard
  InfoCardAssetValue = 'info-card-asset-value',
  InfoCardRowValue = 'info-card-row-value',
  InfoCardButton = 'info-card-button',

  // Fees
  FeeRow = 'fee-row',
  CustomFeeFieldInput = 'custom-fee-field-input',
  CustomFeeSelectItem = 'custom-fee',
  FeeEstimateSelect = 'fee-estimate-select',
  FeeToBePaidLabel = 'fee-to-be-paid-label',
  LowFeeEstimateItem = 'low-fee',
  MiddleFeeEstimateItem = 'standard-fee',
  FeesListItem = 'fee-list-item',
  FeesListItemFeeValue = 'fee-list-item-fee-value',
  // HACK -- Cat21: the fee and the rate of a fee row, each on its own.
  FeeRateItemAmount = 'fee-rate-item-amount',
  FeeRateItemRate = 'fee-rate-item-rate',

  // HACK -- Cat21: a send spends a coin the wallet signed for before.
  SignedBefore = 'signed-before',
  StartAgain = 'start-again',
  // HACK -- Cat21: an earlier transaction may have been sent.
  EarlierTry = 'earlier-try',
  EarlierTryCheckbox = 'earlier-try-checkbox',

  // Error
  BroadcastErrorTitle = 'broadcast-error-title',
  HeaderBackBtn = 'header-back-button',
  HeaderCloseBtn = 'header-close-button',
}
