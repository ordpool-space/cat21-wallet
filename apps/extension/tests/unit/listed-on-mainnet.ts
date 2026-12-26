/**
 * Mainnet transactions as `GET /tx/<txid>` lists them, without the fields the
 * wallet does not read. Read from https://api.ordpool.space/api on 2026-12-23.
 */
export const listedOnMainnet = [
  {
    txid: '4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b',
    version: 1,
    locktime: 0,
    vin: [
      {
        txid: '0000000000000000000000000000000000000000000000000000000000000000',
        vout: 4294967295,
        scriptsig:
          '04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73',
        sequence: 4294967295,
      },
    ],
    vout: [
      {
        scriptpubkey:
          '4104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac',
        value: 5000000000,
      },
    ],
  },
  {
    txid: 'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16',
    version: 1,
    locktime: 0,
    vin: [
      {
        txid: '0437cd7f8525ceed2324359c2d0ba26006d92d856a9c20fa0241106ee5a597c9',
        vout: 0,
        scriptsig:
          '47304402204e45e16932b8af514961a1d3a1a25fdf3f4f7732e9d624c6c61548ab5fb8cd410220181522ec8eca07de4860a4acdd12909d831cc56cbbac4622082221a8768d1d0901',
        sequence: 4294967295,
      },
    ],
    vout: [
      {
        scriptpubkey:
          '4104ae1a62fe09c5f51b13905f07f06b99a2f7159b2225f374cd378d71302fa28414e7aab37397f554a7df5f142c21c1b7303b8a0626f1baded5c72a704f7e6cd84cac',
        value: 1000000000,
      },
      {
        scriptpubkey:
          '410411db93e1dcdb8a016b49840f8c53bc1eb68a382e97b1482ecad7b148a6909a5cb2e0eaddfb84ccf9744464f82e160bfa9b8b64f9d4c03f999b8643f656b412a3ac',
        value: 4000000000,
      },
    ],
  },
  {
    txid: '0e3e2357e806b6cdb1f70b54c3a3a17b6714ee1f0e68bebb44a74b1efd512098',
    version: 1,
    locktime: 0,
    vin: [
      {
        txid: '0000000000000000000000000000000000000000000000000000000000000000',
        vout: 4294967295,
        scriptsig: '04ffff001d0104',
        sequence: 4294967295,
      },
    ],
    vout: [
      {
        scriptpubkey:
          '410496b538e853519c726a2c91e61ec11600ae1390813a627c66fb8be7947be63c52da7589379515d4e0a604f8141781e62294721166bf621e73a82cbf2342c858eeac',
        value: 5000000000,
      },
    ],
  },
];
