import { once } from 'node:events';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';

import type { esploraTransaction } from '../unit/esplora-tx-fetch';

/**
 * A bitcoin API on this machine that takes a broadcast and never answers it.
 * Every address is unused, and a transaction is known when `transactions` has it,
 * its outputs unspent.
 *
 * A window that closes ends the routes of its page, and the browser then sends
 * a request a route still held. So a test that closes a window while its
 * broadcast is open lets the request arrive here: nothing is held back, and
 * `posted` is what was sent.
 */
export async function startLoopbackBitcoinApi() {
  const posted: string[] = [];
  const transactions = new Map<string, ReturnType<typeof esploraTransaction>>();
  const askedAddresses: string[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === 'POST') {
      posted.push(await text(request));
      return;
    }
    const [, address] = /\/address\/([^/?]+)\/(?:txs|utxo)/u.exec(request.url ?? '') ?? [];
    if (address !== undefined) {
      askedAddresses.push(address);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('[]');
      return;
    }
    const [, txids] = /\/txs\/outspends\?txids=([^&]+)/u.exec(request.url ?? '') ?? [];
    if (txids !== undefined) {
      const spends = txids
        .split(',')
        .map(txid => transactions.get(txid)?.vout.map(() => ({ spent: false })) ?? []);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(spends));
      return;
    }
    const transaction = transactions.get(request.url?.split('/tx/')[1] ?? '');
    response.writeHead(transaction ? 200 : 404, { 'content-type': 'application/json' });
    response.end(JSON.stringify(transaction ?? 'Transaction not found'));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No port was given');
  return {
    url: `http://127.0.0.1:${address.port}`,
    /** The bodies of the broadcasts, in order. */
    posted,
    /** What it answers for a transaction id; it knows no other. */
    transactions,
    /** The addresses whose history or coins were asked for, in order. */
    askedAddresses,
    async stop() {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    },
  };
}
