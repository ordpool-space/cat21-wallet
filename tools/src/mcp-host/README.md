# CAT-21 wallet MCP Host

The Native Messaging Host (NMH) binary that bridges:

- the CAT-21 wallet Chrome extension (over Chrome's NMH stdio framing), and
- MCP clients (Claude Desktop, Cursor, custom) over MCP JSON-RPC.

## How the pieces connect

One binary runs as two processes:

- **NMH mode** (default): Chrome starts it when the extension connects. Its
  stdin and stdout carry Chrome's length-prefixed frames to and from the
  extension. It listens on the wallet socket for one MCP client at a time.
- **MCP mode** (`MCP_STDIN_DIRECT=1`): the MCP client starts it. Its stdin and
  stdout carry newline-delimited MCP JSON-RPC. It answers `initialize`,
  `ping` and `tools/list` itself and forwards every tool call over the wallet
  socket to the NMH-mode process.

The extension sends `hello` with its wire protocol version and its Bitcoin
network as soon as it connects, and again when the network changes. The host
treats the wallet as connected only after a `hello` with its own protocol
version; a host and an extension from different releases refuse each other.

The wallet socket:

- path: `CAT21_WALLET_SOCKET` if set; otherwise
  `~/Library/Application Support/cat21-wallet/mcp.sock` on macOS and
  `$XDG_RUNTIME_DIR/cat21-wallet/mcp.sock` on Linux. Without `XDG_RUNTIME_DIR`
  the host stops instead of using a shared directory.
- only the same OS user reaches it: the directory is 0700 and the socket file
  0600; the directory is checked before listening, the socket file right after
  binding, and both again on every connection; a deviation stops the host.
- the NMH-mode host exits and removes the socket once the extension closes the
  connection, so the host Chrome starts next can take it.
- set `CAT21_WALLET_SOCKET` for both processes when one machine runs several
  wallets (one per Chrome profile).

`CAT21_REQUIRE_NETWORK=regtest` on the MCP-mode process makes the wallet
refuse every tool call of that agent while the extension's `hello` names
another network. Agent test runs use it so they never reach a real wallet.

## Install (macOS / Linux)

1. Build the binary:

   ```sh
   pnpm --filter @leather.io/tools build
   chmod +x dist/mcp-host/host.js
   ```

2. Copy the manifest template, fill it in:

   ```sh
   cp src/mcp-host/native-manifests/cat21-wallet.mac-linux.json.template \
     ~/Library/Application\ Support/Google/Chrome/NativeMessagingHosts/space.cat21.wallet.json
   # Linux: ~/.config/google-chrome/NativeMessagingHosts/space.cat21.wallet.json
   ```

3. Edit the copied file:
   - `path`: absolute path to the built `dist/mcp-host/host.js` (must be
     executable; add a shebang or wrap in a shell script).
   - `allowed_origins`: replace `REPLACE_ME_EXTENSION_ID` with the
     deterministic CAT-21 wallet extension ID (`nbooeiaddbkoiekkahgekialhahgpboe`
     for the dev key pinned in `apps/extension/scripts/generate-manifest.js`).

## Install (Windows)

Windows uses a registry key per
[Chrome NMH docs](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host-location).
Template manifest is the same JSON, just at a Windows path. Not packaged in
v1; pull-request welcome.

## Connect an MCP client

The client starts the host in MCP mode, for example:

```json
{
  "command": "node",
  "args": ["/absolute/path/to/dist/mcp-host/host.js"],
  "env": { "MCP_STDIN_DIRECT": "1" }
}
```

While no wallet answers on the socket (Chrome closed, extension not
connected), `wallet_status` answers `{ "connected": false, "next": "..." }`;
`list_cats`, `fee_rates`, `orderbook_asks`, `orderbook_bids`, `cat21_ord_status`
and every mutating tool answer a
JSON-RPC error that starts "extension not connected". An agent run started with
`CAT21_REQUIRE_NETWORK` gets the network guard's error instead of either,
since no network is known without the extension.

## Tool surface

**Read-only probes**: no popup, no signature; the extension's service worker
answers each call when it comes:

- `wallet_status`: connection, lock, network, agent mode, `paymentAddress`,
  `ordinalsAddress`, the sats at the payment address (below),
  `limits: { perActionSats, remainingTodaySats }`, and `next`, one sentence on
  what to do next. While the extension is not connected the host answers
  `{ connected: false, next }`.
  - `spendableSats`: confirmed coins, checked and free of cats. Other assets
    are not looked for here; an action names them before it spends a coin.
  - `otherAddressSats`: confirmed sats without a cat at other addresses of the
    account, from a seed that is also used in another wallet. They cannot pay for
    a `cat21_*` action until the person sends them to `paymentAddress`. Other
    assets are not looked for here either, so the wallet may not send all of
    them. An action refused over the coins that would pay (none covers, or assets
    sit on them) scans these coins and says what the wallet's "Send max" would
    send in `otherAddressFunds: { sats, paymentAddress, message }`; the field is
    absent when that is nothing or could not be read within 10 seconds.
  - `protectedSats`: coins held back because a cat sits on them.
  - `uncheckedSats`: coins held back because they could not be checked, for the
    reasons in `uncheckedCauses`; they may turn spendable once they can be.
  - `heldSats`: coins that would count in `spendableSats`, held back because an
    earlier transaction of this wallet spent them, or may have, while the network
    still lists them. `next` says when to try again, and an action refused over
    the coins that would pay carries the same in `heldCoins: { sats, message }`.
    A coin with a cat, or one that could not be checked, is not in the sum: it
    would not pay once it is free either.
  - No coin counts twice. Unconfirmed coins, dust and coins already being spent
    count nowhere. Coins are checked for cats on mainnet only. The numbers can
    be up to 30 seconds old. A transaction this wallet sends itself, the agent's
    or the person's, shows at once: the coins it spent leave the other numbers,
    also when its answer was unclear, and its change counts once it is confirmed.
    When a website lets the wallet sign a PSBT and sends the transaction itself,
    the wallet is not told: the old numbers can still come back for up to 30
    seconds, and until electrs knows the transaction. All six are null, not 0,
    while the wallet is locked or its coins cannot be read.
- `list_cats`: `[{ catId, catNumber, outpoint: { txid, vout }, valueSats }]`,
  the account's cats; `{ error }` names the fix (a locked wallet: unlock it).
  cat21-ord is the mainnet indexer on every network.
- `fee_rates`: `{ fastSatPerVb, normalSatPerVb, slowSatPerVb }` from the
  wallet's fee source.
- `orderbook_asks({ page? })`: `{ items: [{ catId, catNumber, priceSats,
sellerPaymentAddress }], nextPage }`, the orderbook's open asks, 25 per page.
- `orderbook_bids({ page? })`: `{ items: [{ bidId, catId, bidSats,
buyerOrdinalsAddress }], nextPage }`, the open bids on the account's own
  cats, 10 cats per page. The cat list is read again for each page: after a
  transfer or an accept, start again at page 1.
- `cat21_ord_status`: forwarded `GET /status` from cat21-ord, the extension's
  answer to this call.

The orderbook answers carry only checked fields (whole numbers, addresses that
decode on the wallet's network, ids); a row that fails a check is left out,
and no free text from the orderbook reaches the agent. One read tool call has at
most 4 requests open at once against cat21-ord and the orderbook, and all read
tool calls together at most 8, however many an agent starts in parallel. An empty
`items` with a `nextPage` is not the end; `nextPage` null is.

A read tool the wallet does not answer within the per-call timeout gets a
JSON-RPC error that names the tool.

**Mutating actions**: `apps/extension/src/background/cat21/attach-native-host-to-popup-relay.ts`
runs a call with `mode: 'autonomous'` in the service worker, with no window
(`runAutonomousCat21Call`: agent mode, the policy's limits, the background
signer, which books the spend before it signs), and opens the confirm dialog
in the popup for any other call. The agent never touches the keys.

- `cat21_mint(recipient, feeRate, tip?, mode?)`
- `cat21_transfer(catId, recipient, feeRate, mode?)`
- `cat21_create_ask(catId, priceSats, paymentAddress, expectedCatIds, expectedInscriptionIds, mode?)`: `paymentAddress`
  must be the wallet's own payment address (`wallet_status`); any other is
  refused (`intent-invariant-violated`, `ask-payment-address-not-own`)
- `cat21_accept_bid`, in one of two forms, both run the same accept:
  - orderbook form `(catId, bidSats, expectedCatIds, expectedInscriptionIds, bidId?, mode?)`:
    accepts the open orderbook bid of `bidSats` on the own cat `catId`, the
    one `bidId` names or else the earliest of that amount, with the bid's
    PSBT. No matching bid: `intent-shape-invalid`; the cat or the bid could
    not be read in time: `broadcast-failed` with `bid-read-failed: ...`,
    nothing signed
  - pasted form `(bidPsbt, expectedCatId, expectedPriceSats, expectedSellerUtxo, expectedCatIds, expectedInscriptionIds, mode?)`
- `cat21_place_bid(catId, catNumber, bidSats, sellerPaymentAddress, feeRate, expectedCatIds, expectedInscriptionIds, mode?)`
- A cat id (`catId`, `expectedCatId`, `expectedCatIds`) is the cat's mint txid, 64 hex characters; a cat is not an inscription
- The trade tools (`cat21_create_ask`, `cat21_accept_bid`,
  `cat21_place_bid`) take `expectedCatIds`, every cat on the cat's coin by
  cat id, the tool's own cat included, and `expectedInscriptionIds`, every ord
  inscription on it by inscription id, each once (together ord's repeatable
  `offer accept --inscription`; a lockTime-21 reveal is in both). A coin that carries
  one not named, misses a named one, carries runes or carries an item away
  from its first sat is refused (`cat-utxo-refused`, its `catUtxoRefused`
  names the reason and the ids)

The text of each mutating call's answer is the JSON of the whole result, one of:

- `{ ok: true, value: { kind: 'broadcast', txid, channel, catUtxoAssets? } }`
  (`channel` is always `'mempool'`; `catUtxoAssets` on a transfer and an
  accept: every cat and ord inscription on the coin, which moved with it)
- `{ ok: true, value: { kind: 'ask', ask: { catId, sellerUtxo, priceSats, paymentAddress } } }`:
  only for `cat21_create_ask`; no Bitcoin tx is broadcast, the wallet has
  published the ask to the Orderbook (an ask the orderbook does not take is
  a `broadcast-failed` denial with `ask-publish-failed: <reason>`; with
  `network-error` the orderbook may have it all the same).
- `{ ok: true, value: { kind: 'bid', catNumber, bidSats, catTxid, catVout, psbtBase64, catUtxoAssets } }`:
  only for `cat21_place_bid`; the buyer-signed bid PSBT posted to the orderbook
  as a bid, no broadcast; the seller accepts and broadcasts it. A bid the
  orderbook does not take is a `broadcast-failed` denial with
  `bid-post-failed: <reason>`; with `network-error` the orderbook may have it
  all the same.
- `{ ok: false, value: { reason, detail?, ... } }` where `reason` is one of
  the `Cat21RpcDenyReason` union
  (`apps/extension/src/background/cat21/types.ts`):
  `intent-shape-invalid`, `intent-invariant-violated`, `agent-disabled`,
  `policy-denied`, `transport-not-trusted-for-autonomous`,
  `inbound-bid-mismatch`, `funding-selection-changed`,
  `asset-spend-not-permitted`, `cat-utxo-refused`, `result-unknown`,
  `broadcast-failed`. Structured fields ride on the denial so an agent
  decides from data, not from the prose in `detail`: `funding` (a funding
  block: cause, recommended coin, every candidate), `fundingSelectionChanged`
  (the previewed funding coin is gone or no longer covers, with the fresh
  recommendation), `assetSpendNotPermitted` (the funding coin carries assets
  and the policy refuses, with the coin's named assets), `catUtxoRefused:
{ outpoint, reason, message, assets, runeNames, runeBalances, catIds, inscriptionIds,
unknownCause }` (the same
  facts the dialog shows), `consentFacts: { code, userMessage, requests }` on
  every refusal a person's confirmation lifts (a cat coin's transfer or accept,
  a mint's landing: the requests the dialog shows, statements word for word,
  which only a person in the wallet confirms), `dailyLimit: { bookedSats, message }`
  (the spend is booked against the daily limit before the signature and never
  given back, so an attempt the node, the API or the orderbook refused, or whose
  outcome is unclear, still counts; `bookedSats` is null when it is not known
  whether the attempt counts), and `broadcastNotSent`. A
  `broadcast-failed` denial carries `broadcastNotSent: { retryAfterSeconds }`
  when the bitcoin API was busy and the node never received the transaction:
  calling again after those seconds is safe (`null` when the API named none).
- `{ ok: false, value: { reason: 'result-unknown', detail } }` when the host
  stopped waiting (`CAT21_MCP_TIMEOUT_MS`, 60 s by default): the request
  reached the wallet, whose popup can still sign and broadcast it. Check the
  wallet's transactions before trying again; a retry can mint, transfer or
  bid twice. The wallet answers the same reason when the bitcoin API's answer
  to the broadcast leaves open whether the node took the transaction. A
  request that never left the host is `broadcast-failed`.

`mode: 'autonomous'` is honored only when ALL three guards pass: (a)
the call arrived over NMH, (b) the active account has agent-mode
enabled, and (c) the SDK's agent-policy gate accepts the intent.
Any guard miss surfaces as a typed denial — never a silent downgrade
to manual.

## Per-call timeout

Mutating calls have a per-call ceiling of 60 s (manual mode may show
a confirmation dialog the user has to click). Override with
`CAT21_MCP_TIMEOUT_MS` if you're driving the wallet from automation
that needs a longer window.

## Connection lifecycle

The wallet-side NMH connection is managed by
`createNmhLifecycle` in
`apps/extension/src/background/cat21/nmh-connection-lifecycle.ts`:

- idempotent connect (re-installing the agent surface is a no-op
  when a port is alive)
- exponential backoff reconnect on disconnect (1 s, 2 s, 4 s, ...
  capped at 60 s); successful reconnect resets the budget
- install-detection heuristic: if the port disconnects within 250 ms
  of the connect call, the harness assumes the host binary isn't
  installed and stops reconnecting until the next service-worker
  start.
