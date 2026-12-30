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

- `wallet_status`: `{ connected, unlocked, network, agentMode, paymentAddress,
  ordinalsAddress, spendableSats, protectedSats, uncheckedSats,
  uncheckedCauses, heldSats, limits: { perActionSats, remainingTodaySats },
  next }`, where `next` says what to do next. The sats are those of the coins an
  action chooses from, sorted by the check that choice makes, and each coin
  counts in one amount. `spendableSats` are on coins an action pays with.
  `protectedSats` are on coins with a cat, an inscription, a rune or a rare sat,
  `uncheckedSats` on coins whose content could not be read, for the reasons in
  `uncheckedCauses` (they may turn spendable: ask again later). `heldSats` are
  on coins an earlier transaction of this wallet was signed for: those still in
  use wait for that transaction, those the network freed again wait for the
  person, and `next` says which. A coin that still waits for a block, such as
  the change of a pending transaction, and an unused one below the dust threshold
  are in no amount. The answer takes 15 s at most, and a coin without an answer by then
  is unchecked. The amounts are a view of this moment, and an action checks its
  coins again. All five are null while the wallet is locked or its coins cannot
  be listed. While the extension is not connected the host answers
  `{ connected: false, next }`.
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

- `{ ok: true, value: { kind: 'broadcast', txid, channel, catUtxoAssets?, catUtxoReadInPart? } }`
  (`channel` is always `'mempool'`; `catUtxoAssets` on a transfer and an
  accept: every cat and ord inscription on the coin, which moved with it;
  `catUtxoReadInPart: true` only when the coin could not be read completely:
  there may have been more on it than `catUtxoAssets` lists)
- `{ ok: true, value: { kind: 'ask', ask: { catId, sellerUtxo, priceSats, paymentAddress } } }`:
  only for `cat21_create_ask`; no Bitcoin tx is broadcast, the wallet has
  published the ask to the Orderbook (an ask the orderbook does not take is
  a `broadcast-failed` denial with `ask-publish-failed: <reason>`).
- `{ ok: true, value: { kind: 'bid', catNumber, bidSats, catTxid, catVout, psbtBase64, catUtxoAssets } }`:
  only for `cat21_place_bid`; the buyer-signed bid PSBT posted to the orderbook
  as a bid, no broadcast; the seller accepts and broadcasts it.
- `{ ok: false, value: { reason, detail?, ... } }` where `reason` is one of
  the `Cat21RpcDenyReason` union
  (`apps/extension/src/background/cat21/types.ts`):
  `intent-shape-invalid`, `intent-invariant-violated`, `agent-disabled`,
  `policy-denied`, `transport-not-trusted-for-autonomous`,
  `inbound-bid-mismatch`, `funding-selection-changed`,
  `asset-spend-not-permitted`, `cat-utxo-refused`, `coin-details-differ` (a
  coin is compared with the transaction it comes from), `result-unknown`,
  `broadcast-failed`. Structured fields ride on the denial so an agent
  decides from data, not from the prose in `detail`: `funding` (a funding
  block: cause, recommended coin, every candidate), `fundingSelectionChanged`
  (the previewed funding coin is gone or no longer covers, with the fresh
  recommendation), `assetSpendNotPermitted` (the funding coin carries assets
  and the policy refuses, with the coin's named assets), `catUtxoRefused:
  { outpoint, reason, message, assets, runeNames, runeBalances, rareSats,
  moreRareSats, catIds, inscriptionIds, unknownCause }` (the same
  facts the dialog shows), `consentFacts: { code, userMessage, requests }` on
  every refusal a person's confirmation lifts (a cat coin's transfer or accept,
  a mint's landing: the requests the dialog shows, statements word for word,
  which only a person in the wallet confirms; a statement shortens an
  inscription id, and `statementDetails[].counts[].items[].id` has the whole
  one), `anotherCoinNeeded` (see below), `detailCounts` (every asset
  behind a count in `detail`, such as "12 inscriptions", in the dialog's
  order), and `broadcastNotSent`. A
  `broadcast-failed` denial carries `broadcastNotSent: { retryAfterSeconds }`
  when the bitcoin API was busy and the node never received the transaction:
  calling again after those seconds is safe (`null` when the API named none).
  A `cat21_mint` denial carries `earlierTxids` when earlier transactions to its
  recipient may have been sent: these are their txids, and the person checks
  them before anybody mints there again.
  A `cat21_mint` denial carries `anotherCoinNeeded: { outpoint, message, items,
  moreRareSats, unchecked }` when the mint a person approved would be paid with a
  coin whose assets the scan cannot list in full, such as one with more than
  1,000 rare sats: no confirmation lifts that, another coin has to pay.
  An agent cannot choose the coin: it calls `cat21_mint` again, and the person
  picks another coin in the dialog.
  `message` is the dialog's sentence. `items` names the assets that leave, with
  whole ids, and can be empty. `moreRareSats` is an object here, not the boolean
  of `catUtxoRefused`: its `items` are the rare sats the scan listed, and which
  of them leave is not known. `unchecked` is set when the coin could not be
  read. `detailCounts` has `complete: false` for the rare sats: the list is only
  a part. An autonomous mint never carries this field. It stops at the choice of
  the coin: with more than 1,000 rare sats `funding` has the cause and the coin
  with `assets.moreRareSats: true`.
- `{ ok: false, value: { reason: 'result-unknown', detail } }` when the host
  stopped waiting (`CAT21_MCP_TIMEOUT_MS`, 60 s by default): the request
  reached the wallet, and what is on its way when the wallet ends it can still
  go out. Check the wallet's transactions before trying again; a retry can
  mint, transfer or bid twice. The wallet answers the same reason when the
  bitcoin API's answer to the broadcast leaves open whether the node took the
  transaction. A request that never left the host is `broadcast-failed`.

`mode: 'autonomous'` is honored only when ALL three guards pass: (a)
the call arrived over NMH, (b) the active account has agent-mode
enabled, and (c) the SDK's agent-policy gate accepts the intent.
Any guard miss surfaces as a typed denial — never a silent downgrade
to manual.

## Per-call timeout

Mutating calls have a per-call ceiling of 60 s (manual mode may show
a confirmation dialog the user has to click). Override with
`CAT21_MCP_TIMEOUT_MS` to wait longer for an answer. The wallet still
ends a request 50 s after its call arrived: what has not left by then
is not sent.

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
