import * as btc from '@scure/btc-signer';
import {
  psbtOf,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';

import { getPsbtTxInputs } from '@leather.io/bitcoin';

import { planPsbtSigning } from './psbt-signing-plan';
import { whatCanChange } from './what-can-change';

const home = segwitPayment().address ?? '';
const { ALL_ANYONECANPAY, SINGLE, SINGLE_ANYONECANPAY } = btc.SigHash;

describe('the token of a tick', () => {
  function tokensOf(psbtHex: string, types: (number | undefined)[]) {
    const script = taprootPayment().script;
    const tx = psbtOf(
      types.map((sighashType, index) => ({
        txid: 'ab'.repeat(32),
        index,
        witnessUtxo: { script, amount: 5_000n },
        sighashType,
      })),
      types.map(() => ({ script: segwitPayment().script, amount: 4_000n }))
    );
    const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
    const plan = planPsbtSigning(getPsbtTxInputs(tx), types.length, keys, { kind: 'own-inputs' }, [
      ALL_ANYONECANPAY,
      SINGLE,
      SINGLE_ANYONECANPAY,
    ]);
    expect(plan.refusal).toBeNull();
    // Every coin says the same: that nobody knows what it carries.
    return whatCanChange({
      psbtHex,
      plan,
      outputs: types.map(() => ({ address: home, amount: 4_000n })),
      ownAddresses: [home],
      contentOf: () => ({ state: 'unknown', reason: 'HTTP 503' }),
    }).assets.map(({ token }) => token);
  }

  it('is the same for the same request', () => {
    expect(tokensOf('aa', [SINGLE])).toEqual(tokensOf('aa', [SINGLE]));
  });

  it('is another one for another request, input or sighash type', () => {
    const tokens = [
      ...tokensOf('aa', [SINGLE_ANYONECANPAY, SINGLE_ANYONECANPAY]),
      ...tokensOf('bb', [SINGLE_ANYONECANPAY]),
      ...tokensOf('aa', [ALL_ANYONECANPAY]),
    ];
    expect(new Set(tokens).size).toBe(4);
  });
});
