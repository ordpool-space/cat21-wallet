/** How long one outspend read may take: an agent's call and a send wait for it. */
export const OUTSPEND_TIMEOUT_MS = 5_000;

/** How many transactions the server takes in one question. */
const TXIDS_PER_QUESTION = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** What the network says of a coin: nothing spends it, or a transaction does, in a block or not yet. */
export type CoinSpend = 'unspent' | 'unconfirmed' | 'confirmed';

/** A coin to ask about, and the transactions of this wallet that may spend it. */
export interface CoinQuestion {
  outpoint: string;
  spentBy: string[];
}

/**
 * The spends of the outputs of each transaction in `txids`, asked now from the
 * network's bitcoin API (`GET /txs/outspends?txids=<txid>,...`: per txid, in
 * order, the spend of each output with the `status` of its transaction; 200
 * with `[]` for a transaction it does not know).
 */
async function readOutspends(bitcoinUrl: string, txids: string[]): Promise<unknown[]> {
  const response = await fetch(`${bitcoinUrl}/txs/outspends?txids=${txids.join(',')}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(OUTSPEND_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`outspends: HTTP ${response.status}`);
  const answer: unknown = await response.json();
  if (!Array.isArray(answer) || answer.length !== txids.length)
    throw new Error('outspends: the answer does not match the question');
  return answer;
}

/** The answer of one question about the coin and as many of the transactions as fit into it. */
async function askOnce(bitcoinUrl: string, outpoint: string, others: string[]): Promise<CoinSpend> {
  const [txid, vout] = outpoint.split(':');
  const [outputs, ...known] = await readOutspends(bitcoinUrl, [txid, ...others]);
  const spend: unknown = Array.isArray(outputs) ? outputs[Number(vout)] : null;
  if (!isRecord(spend) || typeof spend.spent !== 'boolean') {
    throw new Error('outspends: the answer does not name the output');
  }
  if (!spend.spent) {
    if (!known.every(Array.isArray)) throw new Error('outspends: an answer is no list');
    return known.every(list => Array.isArray(list) && list.length === 0)
      ? 'unspent'
      : 'unconfirmed';
  }
  // Only a clear word makes the spend final.
  return isRecord(spend.status) && spend.status.confirmed === true ? 'confirmed' : 'unconfirmed';
}

/**
 * What became of a coin, asked now. One question covers the coin and the
 * wallet's own transactions over it, so both are answered from the same moment;
 * more transactions than fit into one are asked about in several, each with the coin,
 * all at the same time, and an answer that names a spend counts more than one that does not.
 * `unspent` is said only when the server knows none of those transactions; one it knows
 * counts as unconfirmed. An answer that does not name the output (`[]`, or a
 * list that ends before it) rejects: it does not say the coin is unspent.
 * `/tx/<txid>/outspend/<vout>` is no way around that, it answers `spent: false`
 * for an output that does not exist.
 */
export async function readCoinSpend(
  bitcoinUrl: string,
  { outpoint, spentBy }: CoinQuestion
): Promise<CoinSpend> {
  const others = [...new Set(spentBy)];
  const perQuestion = TXIDS_PER_QUESTION - 1;
  const questions = Array.from(
    { length: Math.max(1, Math.ceil(others.length / perQuestion)) },
    (_, i) => others.slice(i * perQuestion, (i + 1) * perQuestion)
  );
  const answers = await Promise.all(
    questions.map(question => askOnce(bitcoinUrl, outpoint, question))
  );
  if (answers.includes('confirmed')) return 'confirmed';
  return answers.includes('unconfirmed') ? 'unconfirmed' : 'unspent';
}
