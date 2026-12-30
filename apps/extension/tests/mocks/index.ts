/* HACK -- Cat21: no transaction request of a Stacks website is kept here. */
export const SECRET_KEY =
  'invite helmet save lion indicate chuckle world pride afford hard broom draft';

// ts-unused-exports:disable-next-line
export const STX_TRANSFER_DECODED = {
  stxAddress: 'ST35Z3YQCTC1WZ8Z7AKHGE91HK05WKMKPTN1KX7Q7',
  network: {
    version: 128,
    chainId: 2147483648,
    coreApiUrl: 'https://stacks-node-api.xenon.blockstack.org',
    bnsLookupUrl: 'https://core.blockstack.org',
    broadcastEndpoint: '/v2/transactions',
    transferFeeEstimateEndpoint: '/v2/fees/transfer',
    accountEndpoint: '/v2/accounts',
    contractAbiEndpoint: '/v2/contracts/interface',
    readOnlyFunctionCallEndpoint: '/v2/contracts/call-read',
  },
  authOrigin: 'http://localhost:8080',
  memo: 'From demo app',
  recipient: 'STB44HYPYAT2BB2QE513NSP81HTMYWBJP02HPGK6',
  amount: '102',
  publicKey: '02c67e6eec3c66368057320e631cff03f1f369228d24379f358a0ae8ff942e4eff',
  txType: 'token_transfer',
  appDetails: { name: 'Testing App', icon: '/assets/messenger-app-icon.png' },
} as const;
