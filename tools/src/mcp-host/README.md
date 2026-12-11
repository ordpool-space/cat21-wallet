# CAT-21 wallet MCP Host

The Native Messaging Host (NMH) binary that bridges:

- the CAT-21 wallet Chrome extension (over Chrome's NMH stdio framing), and
- MCP clients (Claude Desktop, Cursor, custom) over MCP JSON-RPC.

Not connected yet (bridge pending): Chrome spawns its own host process with
stdin/stdout to the extension, an MCP client runs another one, and the
extension never sends the host's `hello`, so an agent cannot reach the wallet
through this host end to end today. The sections below describe the intended
design.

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

## Use as a pure MCP server (no extension)

For testing or when the wallet is not the data source you can run the host
in MCP-stdin-direct mode:

```sh
MCP_STDIN_DIRECT=1 node dist/mcp-host/host.js
```

Only `wallet_status` reports sensibly (`{ "extensionConnected": false }`).
`list_cats` answers `[]` without an error, which does not mean the account
holds no cats; `cat21_ord_status` and every mutating tool answer the JSON-RPC
error "extension not connected".

## Tool surface

**Read-only probes**: no popup involvement, no keychain access:

- `list_cats`: cats held by the active CAT-21 wallet account, as the extension
  last pushed them (`list_cats:result`); `[]` before any push and while the
  extension is not connected.
- `wallet_status`: answered by the host itself, `{ extensionConnected }`.
- `cat21_ord_status`: forwarded `GET /status` from cat21-ord, as the extension
  last pushed it; `{ reachable: false }` before any push.

**Mutating actions**: route through the popup-side `Cat21RpcService`
via the iter-12 NMH ⇄ popup bridge in
`apps/extension/src/background/cat21/attach-native-host-to-popup-relay.ts`.
The agent never touches the keychain directly; the popup is the
trusted boundary that signs.

- `cat21_mint(recipient, feeRate, tip?, mode?)`
- `cat21_transfer(catId, recipient, feeRate, mode?)`
- `cat21_create_offer(catId, priceSats, paymentAddress, mode?)`
- `cat21_accept_offer(offerPsbt, expectedCatId, expectedPriceSats, expectedSellerUtxo, mode?)`
- `cat21_buy(catId, catNumber, bidSats, sellerPaymentAddress, feeRate, mode?)`

The text of each mutating call's answer is the JSON of the whole result, one of:

- `{ ok: true, value: { kind: 'broadcast', txid, channel, catUtxoAssets? } }`
  (`channel: 'mempool' | 'slipstream'`; `catUtxoAssets` on a transfer and an
  accept: every cat and ord inscription on the cat's sat, which moved with it)
- `{ ok: true, value: { kind: 'listing', listing: { catId, sellerUtxo, priceSats, paymentAddress } } }`:
  only for `cat21_create_offer`; no Bitcoin tx is broadcast, the listing is
  data the agent forwards to a marketplace.
- `{ ok: true, value: { kind: 'bid', catNumber, bidSats, catTxid, catVout, psbtBase64, catUtxoAssets } }`:
  only for `cat21_buy`; the buyer-signed buy-offer PSBT posted to the Bazaar
  as a bid, no broadcast; the seller accepts and broadcasts it.
- `{ ok: false, value: { reason, detail?, ... } }` where `reason` is one of
  the `Cat21RpcDenyReason` union
  (`apps/extension/src/background/cat21/types.ts`):
  `intent-shape-invalid`, `intent-invariant-violated`, `agent-disabled`,
  `policy-denied`, `transport-not-trusted-for-autonomous`,
  `inbound-offer-mismatch`, `funding-selection-changed`,
  `asset-spend-not-permitted`, `cat-utxo-refused`, `result-unknown`,
  `broadcast-failed`. Structured fields ride on the denial so an agent
  decides from data, not from the prose in `detail`: `funding` (a funding
  block: cause, recommended coin, every candidate), `fundingSelectionChanged`
  (the previewed funding coin is gone or no longer covers, with the fresh
  recommendation), `assetSpendNotPermitted` (the funding coin carries assets
  and the policy refuses, with the coin's named assets), `catUtxoRefused:
  { outpoint, reason, message, assets, runeNames, unknownCause }` (the same
  facts the dialog shows), and `broadcastNotSent`. A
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
  installed and stops reconnecting (the wallet's Settings UI offers
  a manual install walkthrough; explicit user re-triggers restart
  the lifecycle).
