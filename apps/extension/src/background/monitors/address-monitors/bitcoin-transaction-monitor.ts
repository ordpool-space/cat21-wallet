/* HACK -- Cat21: served only the price fetch commented out below. Upstream:
import axios from 'axios';
*/
import { formatSatsWithFiat, reconnectDelayMs } from 'ordpool-sdk/core';

import { fetchOrdpoolPrices } from '@leather.io/services';
import { isDefined } from '@leather.io/utils';

import { DEBUG_TX_MONITOR } from '@shared/environment';
import { logger } from '@shared/logger';
import { recordMonitorSocket, startMonitorSocketLog } from '@shared/monitor-socket-log';
// HACK -- Cat21: whether the person hides amounts.
import { RootStateUnreadableError, getRootState } from '@shared/storage/get-root-state';

import type { AddressMonitor, MonitoredAddress } from '../address-monitor';
/* HACK -- Cat21: `MempoolWsBtcPrice` and `readMempooWsBtcPriceUsd` served
   only the Leather price commented out below. Upstream:
import {
  type MempoolWsBitcoinTxMessage,
  type MempoolWsBtcPrice,
  readMempooWsBtcPriceUsd,
  readMempoolWsBitcoinTxAddressResult,
} from './bitcoin-transaction-monitor/mempool-ws';
*/
import {
  type MempoolWsBitcoinTxMessage,
  readMempoolWsBitcoinTxAddressResult,
} from './bitcoin-transaction-monitor/mempool-ws';
import {
  type MonitorSocket,
  monitorSocketPlan,
} from './bitcoin-transaction-monitor/monitor-sockets';

function logTxMonitorEvent(message: string, ...args: unknown[]) {
  if (!DEBUG_TX_MONITOR) return;
  logger.debug(message, ...args);
}

/* HACK -- Cat21: the monitor tracks its addresses over the WebSocket of the
   active network's own Bitcoin API (`monitorSocketUrl`: wss://api.ordpool.space
   on mainnet, mempool.space's public paths on the test networks), one socket
   per batch of addresses the backend accepts (`monitorSocketPlan`). A closed
   socket reconnects after ordpool-sdk's `reconnectDelayMs` (2 s doubling to a
   minute, half of it random), because the backend closes with 1013 above its
   connection limit per client; the attempt count starts over once the backend
   answers. It pings in the form the backend answers (`{ action: 'ping' }`) and
   logs a refused subscription. The commented-out code below is upstream's
   connection code, one socket to a fixed host for every network; it and the
   upstream price fetch write that host, Leather's mempool instance and banned
   in this repo, as <leather-mempool-host>. */
const KEEP_ALIVE_MS = 20 * 1000;

interface MonitorConnection {
  socket: MonitorSocket;
  ws: WebSocket | null;
  /** Reconnects in a row without an answer from the backend. */
  attempt: number;
  keepAlive: ReturnType<typeof setInterval> | null;
  reconnect: ReturnType<typeof setTimeout> | null;
  /** Set when the plan no longer has this socket; it then never reconnects. */
  retired: boolean;
}

export function createBitcoinTransactionMonitor(addresses: MonitoredAddress[]): AddressMonitor {
  let _addresses: MonitoredAddress[] = [];
  let _connections: MonitorConnection[] = [];

  startMonitorSocketLog();
  syncAddresses(addresses);

  function syncAddresses(next: MonitoredAddress[]) {
    _addresses = next.filter(a => a.chain === 'bitcoin');
    const plan = monitorSocketPlan(_addresses);
    if (isCurrentPlan(plan)) return;
    logTxMonitorEvent(`Bitcoin Tx Monitor: ${plan.length} socket(s)`);
    _connections.forEach(retire);
    _connections = plan.map(open);
  }

  function isCurrentPlan(plan: MonitorSocket[]) {
    return (
      plan.length === _connections.length &&
      plan.every((socket, i) => {
        const current = _connections[i]?.socket;
        return (
          current !== undefined &&
          current.url === socket.url &&
          current.addresses.length === socket.addresses.length &&
          current.addresses.every((address, j) => address === socket.addresses[j])
        );
      })
    );
  }

  function open(socket: MonitorSocket): MonitorConnection {
    const connection: MonitorConnection = {
      socket,
      ws: null,
      attempt: 0,
      keepAlive: null,
      reconnect: null,
      retired: false,
    };
    connect(connection);
    return connection;
  }

  function connect(connection: MonitorConnection) {
    recordMonitorSocket(connection.socket.url);
    const ws = new WebSocket(connection.socket.url);
    connection.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ 'track-addresses': connection.socket.addresses }));
      ping(ws);
      connection.keepAlive = setInterval(() => ping(ws), KEEP_ALIVE_MS);
    };
    ws.onmessage = event => {
      connection.attempt = 0;
      handleMessageEvent(event);
    };
    ws.onerror = error => {
      logger.error('Bitcoin transaction monitor WebSocket error, ', connection.socket.url, error);
    };
    ws.onclose = event => {
      stopKeepAlive(connection);
      if (connection.retired) return;
      const delay = reconnectDelayMs(connection.attempt);
      connection.attempt += 1;
      logTxMonitorEvent(`Bitcoin Tx Monitor closed (${event.code}), reconnecting in ${delay} ms`);
      connection.reconnect = setTimeout(() => {
        connection.reconnect = null;
        if (!connection.retired) connect(connection);
      }, delay);
    };
  }

  function ping(ws: WebSocket) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ action: 'ping' }));
  }

  function stopKeepAlive(connection: MonitorConnection) {
    if (connection.keepAlive) clearInterval(connection.keepAlive);
    connection.keepAlive = null;
  }

  function retire(connection: MonitorConnection) {
    connection.retired = true;
    stopKeepAlive(connection);
    if (connection.reconnect) clearTimeout(connection.reconnect);
    connection.reconnect = null;
    connection.ws?.close();
    connection.ws = null;
  }

  // export function createBitcoinTransactionMonitor(addresses: MonitoredAddress[]): AddressMonitor {
  //   let _ws: WebSocket | null = null;
  //   let _addresses: MonitoredAddress[];
  //   let _keepAliveInterval: NodeJS.Timeout | null = null;
  //   /* HACK -- Cat21: the price is read per notification. Upstream:
  //   let _btcPriceUsd = 0;
  //   */
  //
  //   _addresses = filterAddresses(addresses);
  //
  //   // only connect if we have addresses at initialization
  //   if (addresses.length > 0) {
  //     connect();
  //   }
  //
  //   function syncAddresses(addresses: MonitoredAddress[]) {
  //     _addresses = filterAddresses(addresses);
  //
  //     if (_addresses.length > 0) {
  //       if (!_ws || (_ws.readyState !== _ws.CONNECTING && _ws.readyState !== _ws.OPEN)) {
  //         connect();
  //       } else if (_ws.readyState === _ws.OPEN) {
  //         sendWsTrackAddressSubscribe();
  //       }
  //     } else {
  //       logTxMonitorEvent('Disconnecting Bitcon Tx Monitor');
  //       cleanup();
  //     }
  //   }
  //
  //   function filterAddresses(addresses: MonitoredAddress[]) {
  //     return addresses.filter(a => a.chain === 'bitcoin');
  //   }
  //
  //   function startKeepAlive() {
  //     if (_keepAliveInterval) {
  //       clearInterval(_keepAliveInterval);
  //     }
  //
  //     _keepAliveInterval = setInterval(() => {
  //       if (_ws?.readyState === WebSocket.OPEN) {
  //         _ws.send(
  //           JSON.stringify({
  //             ping: 'keep-alive',
  //           })
  //         );
  //       }
  //     }, 20 * 1000);
  //   }
  //
  //   function sendWsTrackAddressSubscribe() {
  //     const addresses = _addresses.map(a => a.address);
  //     logTxMonitorEvent(`Subscribing to ${addresses.length} Track Addresses`);
  //     _ws!.send(
  //       JSON.stringify({
  //         'track-addresses': addresses,
  //       })
  //     );
  //   }
  //
  //   function cleanup() {
  //     if (_keepAliveInterval) {
  //       clearInterval(_keepAliveInterval);
  //       _keepAliveInterval = null;
  //     }
  //
  //     if (_ws) {
  //       _ws.close();
  //       _ws = null;
  //     }
  //   }
  //
  //   function connect() {
  //     logTxMonitorEvent('Connecting Bitcoin Tx Monitor');
  //
  //     cleanup();
  //
  //     _ws = new WebSocket('wss://<leather-mempool-host>/api/v1/ws');
  //
  //     _ws.onopen = () => {
  //       logTxMonitorEvent('Connected to Mempool WebSocket');
  //       sendWsTrackAddressSubscribe();
  //       startKeepAlive();
  //       /* HACK -- Cat21: the price is read per notification. Upstream:
  //       fetchBtcPrice();
  //       */
  //     };
  //
  //     _ws.onmessage = event => {
  //       handleMessageEvent(event);
  //     };
  //
  //     _ws.onerror = error => {
  //       logger.error('Mempool WebSocket Error, ', error);
  //     };
  //
  //     _ws.onclose = event => {
  //       logTxMonitorEvent('Disconnected from Mempool WebSocket.', event.reason);
  //       if (_addresses.length > 0) {
  //         setTimeout(() => {
  //           connect();
  //         }, 300);
  //       }
  //     };
  //   }

  /* HACK -- Cat21: the BTC price is ordpool's (`fetchOrdpoolPrices`), the one
     price the wallet shows everywhere, read when a notification goes out
     (see `handleTransactionMessage`). Upstream:
  function fetchBtcPrice() {
    axios
      .get<MempoolWsBtcPrice>('https://<leather-mempool-host>/api/v1/prices')
      .then(res => {
        _btcPriceUsd = readMempooWsBtcPriceUsd(res.data);
      })
      .catch(e => {
        logTxMonitorEvent('Unable to fetch BTC price, ', e);
      });
  }
  */

  function handleMessageEvent(event: MessageEvent<any>) {
    const message = JSON.parse(event.data);
    // HACK -- Cat21: a refused subscription tracks nothing, so it is an error.
    if (message['track-addresses-error']) {
      logger.error(
        'Bitcoin transaction monitor: subscription refused, ',
        message['track-addresses-error']
      );
    }
    if (message['multi-address-transactions']) {
      handleTransactionMessage(message);
    }
    /* HACK -- Cat21: the price stays ordpool's; the WebSocket's conversions
       (Leather's mempool) do not overwrite it. Upstream:
    } else if (message['conversions']) {
      _btcPriceUsd = readMempooWsBtcPriceUsd(message['conversions']);
    }
    */
  }

  function handleTransactionMessage(msg: MempoolWsBitcoinTxMessage) {
    try {
      for (const address of Object.keys(msg['multi-address-transactions'])
        .filter(address => msg['multi-address-transactions'][address].confirmed.length > 0) // only confirmed transactions
        .map(address => _addresses.find(a => a.address === address)) // only currently monitored addresses
        .filter(isDefined)) {
        const transaction = msg['multi-address-transactions'][address.address].confirmed[0];

        const result = readMempoolWsBitcoinTxAddressResult(address.address, transaction);

        /* HACK -- Cat21: the price is read when the notification goes out (one
           shared answer a minute), and without one the dollar part is left
           out rather than shown as $0.00. The amount goes apart from the text, see
           `sendNotification`. Upstream:
        if (result.satValue > 0) {
          const btcValue = result.satValue / 100_000_000;
          const usdValue = btcValue * _btcPriceUsd;
          sendNotification(
            `You ${result.isSender ? 'sent' : 'received'} Bitcoin!`,
            `Account ${address.accountIndex + 1} ${result.isSender ? 'sent' : 'received'} ${btcValue} BTC ($${usdValue.toFixed(2)})`
          );
        }
        */
        if (result.satValue > 0) {
          const title = `You ${result.isSender ? 'sent' : 'received'} Bitcoin!`;
          const text = `Account ${address.accountIndex + 1} ${result.isSender ? 'sent' : 'received'}`;
          fetchOrdpoolPrices()
            .then(prices => prices.USD)
            .catch((e: unknown) => {
              logTxMonitorEvent('Unable to fetch BTC price, ', e);
              return null;
            })
            .then(rate =>
              sendNotification(
                title,
                text,
                formatSatsWithFiat(result.satValue, rate, { currency: 'USD' })
              )
            )
            .catch((e: unknown) => logger.error('Unable to show a notification, ', e));
        }
      }
    } catch (e) {
      logger.error('Unable to handle WS message: ', e);
    }
  }

  /* HACK -- Cat21: a notification stands outside the wallet, where others can read it. The
     setting counts as it is when the notification appears; one that cannot be read hides the
     amount. The log names the kind of error alone, never what is stored. */
  async function areAmountsHidden() {
    try {
      const root = await getRootState();
      if (root === null) throw new RootStateUnreadableError();
      return root.settings.isPrivateMode ?? false;
    } catch (e) {
      const kind = e instanceof Error ? e.name : typeof e;
      logger.error('Unable to read whether amounts are hidden, ', kind);
      return true;
    }
  }

  /* HACK -- Cat21: names the amount only while amounts are shown, and ends with the answer of
     the browser, so a refusal is logged. Upstream:
  function sendNotification(title: string, message: string) {
  */
  async function sendNotification(title: string, text: string, amount: string) {
    const message = `${text} ${(await areAmountsHidden()) ? 'bitcoin' : amount}`;
    const iconUrl = chrome.runtime.getURL('assets/icons/cat21-icon-128.png');
    // The browser answers with a promise, which its types here do not name.
    await Promise.resolve(
      chrome.notifications.create({
        type: 'basic',
        iconUrl,
        title,
        message,
        priority: 0,
      })
    );
  }

  return {
    syncAddresses,
  };
}
