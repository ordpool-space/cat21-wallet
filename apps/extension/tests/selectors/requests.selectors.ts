export enum TransactionRequestSelectors {
  BtnConfirmTransaction = 'btn-confirm-transaction',
  ErrorMessage = 'transaction-request-error-message',
  TransactionRequestPage = 'transaction-signing-page',
}

export enum PsbtSelectors {
  PsbtSignerCard = 'psbt-signer-card',
  PsbtCoinSignedBefore = 'psbt-coin-signed-before',
  PsbtSpentNotChecked = 'psbt-spent-not-checked',
  PsbtAskSpentAgain = 'psbt-ask-spent-again',
}

/* HACK -- Cat21: the end of what has to be seen before a request is approved. */
export enum EndOfRequestSelectors {
  SendTransfer = 'send-transfer-end',
  SignMessage = 'sign-message-end',
}

export enum DlcSelectors {
  DlcSelectorsCard = 'dlc-signer-card',
}
