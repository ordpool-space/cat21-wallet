import { paysSameScript } from './pays-same-script';

// BIP84's first two receive addresses (the BIP's test vectors).
const FIRST = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const SECOND = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';
// BIP173: one witness program on mainnet and on testnet.
const PROGRAM_MAINNET = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const PROGRAM_TESTNET = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

describe(paysSameScript.name, () => {
  it('compares the scripts, not the spelling', () => {
    expect(paysSameScript(FIRST, FIRST)).toBe(true);
    expect(paysSameScript(FIRST.toUpperCase(), FIRST)).toBe(true);
    expect(paysSameScript(FIRST, SECOND)).toBe(false);
  });

  it('holds on testnet, and never across networks', () => {
    expect(paysSameScript(PROGRAM_TESTNET, PROGRAM_TESTNET)).toBe(true);
    expect(paysSameScript(PROGRAM_MAINNET, PROGRAM_TESTNET)).toBe(false);
  });

  it('text that is no address matches nothing, not even itself', () => {
    expect(paysSameScript('', '')).toBe(false);
    expect(paysSameScript('bc1q', 'bc1q')).toBe(false);
  });
});
