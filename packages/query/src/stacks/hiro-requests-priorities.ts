/* HACK -- Cat21: nothing asks for raw transactions, fungible tokens, names or the state of a node,
   so they have no priority. */
export const hiroApiRequestsPriorityLevels = {
  createWalletGaiaConfig: 15,
  makeAuthResponse: 15,

  getAddressBalance: 5,

  getAccountTransactionsWithTransfers: 4,

  getAccountNonces: 4,
  getNftHoldings: 4,
  getAddressMempoolTransactions: 4,
  getTransactionById: 4,
  getContractInterface: 4,

  getNetworkBlockTimes: 3,

  postFeeTransaction: 2,
  getNftMetadata: 2,
  callReadOnlyFunction: 2,
};
