import { builtCoinAnswers } from 'ordpool-sdk/testing';

const COUNT = 300;
/** Common sats, inside one block's subsidy. */
const FIRST_SAT = 1953000000001000;

/**
 * A coin at `address` with hundreds of inscriptions on its first sat, as both
 * indexes answer for it: more than anyone reads by name.
 */
export function countedCoin(address: string) {
  const txid = '5c'.repeat(32);
  const vout = 0;
  const value = 60_000;
  const inscriptionIds = Array.from(
    { length: COUNT },
    (_, position) => `${(position + 1).toString(16).padStart(64, 'e')}i0`
  );
  const built = builtCoinAnswers({
    outpoint: `${txid}:${vout}`,
    value,
    firstSat: FIRST_SAT,
    inscriptions: inscriptionIds.map(id => ({ id, offset: 0 })),
  });
  // The captures the answers are built from come from regtest; the scan
  // refuses an address of another network.
  const answers: typeof built = JSON.parse(
    JSON.stringify(built).replace(/bcrt1[a-z0-9]+/gu, address)
  );
  return { txid, vout, value, inscriptionIds, answers, countLabel: `${COUNT}\u00A0inscriptions` };
}
