import { isOutpoint, isTxid } from '@shared/cat21/spent-outpoints';
import { logger } from '@shared/logger';

import type { NetworkTransaction } from './same-payment';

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
  const response = await fetch(
    `${bitcoinUrl.replace(/\/+$/u, '')}/txs/outspends?txids=${txids.join(',')}`,
    {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(OUTSPEND_TIMEOUT_MS),
    }
  );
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

/** The transaction the network says spends a coin, and whether a block has it. */
export interface CoinSpender {
  txid: string;
  isConfirmed: boolean;
}

/**
 * Who spends output `vout` by the server's answer about its transaction; null for
 * nobody, undefined when the answer does not say. A server that does not know the
 * transaction (`[]`) knows nothing that spends it.
 */
function spenderIn(outputs: unknown, vout: number): CoinSpender | null | undefined {
  if (!Array.isArray(outputs)) return undefined;
  if (outputs.length === 0) return null;
  const spend: unknown = outputs[vout];
  if (!isRecord(spend)) return undefined;
  if (spend.spent === false) return null;
  const { spent, status, txid } = spend;
  if (spent !== true || !isTxid(txid)) return undefined;
  if (!isRecord(status) || typeof status.confirmed !== 'boolean') return undefined;
  return { txid, isConfirmed: status.confirmed };
}

/** The ids in as many questions as it takes. */
function questionsFor(txids: string[]): string[][] {
  return Array.from({ length: Math.ceil(txids.length / TXIDS_PER_QUESTION) }, (_, i) =>
    txids.slice(i * TXIDS_PER_QUESTION, (i + 1) * TXIDS_PER_QUESTION)
  );
}

/**
 * Who spends each coin, asked now, whoever made the transaction: null for nobody. A coin
 * the server does not answer for is missing. It takes one question for each
 * `TXIDS_PER_QUESTION` transactions the coins come from, all at the same time, and one
 * that fails costs only its own coins.
 */
export async function readCoinSpenders(
  bitcoinUrl: string,
  outpoints: readonly string[]
): Promise<Map<string, CoinSpender | null>> {
  const coins = outpoints.map(outpoint => {
    const [txid, vout] = outpoint.split(':');
    return { outpoint, txid, vout: Number(vout) };
  });
  const txids = [...new Set(coins.map(({ txid }) => txid))];
  const answers = await Promise.all(
    questionsFor(txids).map(async question => {
      try {
        const answer = await readOutspends(bitcoinUrl, question);
        return question.map((txid, i): [string, unknown] => [txid, answer[i]]);
      } catch (err) {
        logger.error('The network did not say who spends the coins of a request', err);
        return [];
      }
    })
  );
  const outputsOf = new Map(answers.flat());
  return new Map(
    coins.flatMap(({ outpoint, txid, vout }): [string, CoinSpender | null][] => {
      const spender = spenderIn(outputsOf.get(txid), vout);
      return spender === undefined ? [] : [[outpoint, spender]];
    })
  );
}

/** A transaction of this wallet, the one it replaces on purpose, and the coins it spends. */
export interface TransactionQuestion {
  txid: string;
  replacedTxid: string | null;
  outpoints: string[];
}

/**
 * Where a transaction is. `known`: the server has it, in a block or not. `overtaken`: a
 * block holds another transaction (`by`) with one of its coins. `unknown`: neither.
 */
export type Whereabouts =
  | { is: 'known' }
  | { is: 'overtaken'; by: string }
  | { is: 'unknown'; isReplacedKnown: boolean };

/**
 * Asks where a transaction is, together with its coins. The server answers 200 for one it
 * does not know, with an empty list in its place, so only that inner list says it. A coin
 * whose own transaction the server does not know says nothing.
 */
export async function readWhereabouts(
  bitcoinUrl: string,
  { txid, replacedTxid, outpoints }: TransactionQuestion
): Promise<Whereabouts> {
  const parents = outpoints.map(outpoint => outpoint.split(':')[0]);
  const asked = [...new Set([txid, ...(replacedTxid === null ? [] : [replacedTxid]), ...parents])];
  const outputsOf = new Map<string, unknown[]>();
  for (const question of questionsFor(asked)) {
    const answers = await readOutspends(bitcoinUrl, question);
    answers.forEach((outputs, i) => {
      if (!Array.isArray(outputs)) throw new Error('outspends: an answer is no list');
      outputsOf.set(question[i], outputs);
    });
  }
  function isKnown(id: string | null) {
    return id !== null && (outputsOf.get(id) ?? []).length > 0;
  }
  if (isKnown(txid)) return { is: 'known' };
  for (const outpoint of outpoints) {
    const [parent, vout] = outpoint.split(':');
    const spender = spenderIn(outputsOf.get(parent), Number(vout));
    if (spender?.txid === txid) return { is: 'known' };
    if (spender?.isConfirmed) return { is: 'overtaken', by: spender.txid };
  }
  return { is: 'unknown', isReplacedKnown: isKnown(replacedTxid) };
}

/** What a transaction spends and pays (`GET /tx/<txid>`); rejects on any other answer. */
export async function readTransaction(
  bitcoinUrl: string,
  txid: string
): Promise<NetworkTransaction> {
  const response = await fetch(`${bitcoinUrl.replace(/\/+$/u, '')}/tx/${txid}`, {
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(OUTSPEND_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`tx: HTTP ${response.status}`);
  const answer: unknown = await response.json();
  if (
    !isRecord(answer) ||
    answer.txid !== txid ||
    typeof answer.locktime !== 'number' ||
    !Array.isArray(answer.vin) ||
    !Array.isArray(answer.vout)
  ) {
    throw new Error('tx: the answer does not match the question');
  }
  const inputs = answer.vin.map((input: unknown) => {
    if (
      !isRecord(input) ||
      !isRecord(input.prevout) ||
      typeof input.prevout.scriptpubkey !== 'string'
    ) {
      throw new Error('tx: an input does not name its coin');
    }
    const outpoint = `${String(input.txid)}:${String(input.vout)}`;
    if (!isOutpoint(outpoint)) throw new Error('tx: an input does not name its coin');
    return { outpoint, script: input.prevout.scriptpubkey };
  });
  return {
    lockTime: answer.locktime,
    outpoints: inputs.map(({ outpoint }) => outpoint),
    inputScripts: inputs.map(({ script }) => script),
    payouts: answer.vout.map((output: unknown) => {
      if (
        !isRecord(output) ||
        typeof output.scriptpubkey !== 'string' ||
        typeof output.value !== 'number'
      ) {
        throw new Error('tx: an output has no script or no amount');
      }
      return { script: output.scriptpubkey, sats: output.value };
    }),
  };
}
