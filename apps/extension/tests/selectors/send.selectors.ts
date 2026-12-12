export enum SendCryptoAssetSelectors {
  AmountFieldInput = 'amount-field-input',
  // HACK -- Cat21: the notice in place of a send form while the balance is unknown.
  BtcBalanceUnknown = 'btc-balance-unknown',
  BtcBalanceRetry = 'btc-balance-retry',
  BtcBalanceUnknownCaption = 'btc-balance-unknown-caption',
  BtcBalanceUnknownReason = 'btc-balance-unknown-reason',
  BtcBalanceLoading = 'btc-balance-loading',
  BtcBalanceReject = 'btc-balance-reject',
  TaprootUtxoWarningCoinsUnknown = 'taproot-utxo-warning-coins-unknown',
  SendFiatValue = 'send-fiat-value',
  AmountFieldInputErrorLabel = 'amount-field-input-error-label',
  ConfirmationDetails = 'confirmation-details',
  ConfirmSendTxBtn = 'confirm-send-tx-btn',
  ConfirmationDetailsAmountAndSymbol = 'confirmation-details-amount-and-symbol',
  ConfirmationDetailsRecipient = 'confirmation-details-recipient',
  ConfirmationDetailsAssetValue = 'confirmation-details-asset-value',
  ConfirmationDetailsFee = 'confirmation-details-fee',
  ConfirmationDetailsMemo = 'confirmation-details-memo',
  ConfirmationDetailText = 'confirmation-detail-text',
  ChooseAssetToSendPage = 'choose-asset-to-send-page',
  FormFieldInputErrorLabel = 'form-field-input-error-label',
  MemoFieldInput = 'memo-field-input',
  PreviewSendTxBtn = 'preview-send-tx-btn',
  RecipientChooseAccountButton = 'recipient-choose-account-button',
  RecipientSelectRecipientTypeDropdown = 'recipient-select-field-dropdown-button',
  RecipientSelectFieldAddress = 'recipient-select-field-address',
  RecipientSelectFieldBnsName = 'recipient-select-field-bnsName',
  RecipientFieldInput = 'recipient-field-input',
  RecipientBnsAddressLabel = 'recipient-bns-address-label',
  RecipientBnsAddressCopyToClipboard = 'recipient-bns-address-copy-to-clipboard',
  SendForm = 'send-form',
  SendMaxBtn = 'send-max-btn',

  SendPageReady = 'send-page-ready',

  SentTransactionSummary = 'sent-transaction-summary',

  // stx high fee warning dialog
  HighFeeWarningSheet = 'high-fee-warning-sheet',
  HighFeeWarningSheetSubmit = 'high-fee-warning-sheet-submit',

  TaprootUtxoWarningDialog = 'taproot-utxo-warning-dialog',
}
