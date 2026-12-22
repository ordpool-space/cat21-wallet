# CAT-21 wallet — Security Review

This audit walks each invariant the wallet is responsible for. Every
claim cites file + line.

The wallet's responsibilities (see CLAUDE.md → "What this repo is — scope"):

  (a) display cats and respect nLockTime=21
  (b) offer an MCP server

PSBT construction, the reading of a broadcast's answer and agent-mode
policy live in `ordpool-sdk`.

## 1. RBF replacement preserves nLockTime

**Status:** verified.

`apps/extension/src/app/features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts`
constructs the replacement Transaction with
`createLocktimePreservingReplacement(payload.tx.locktime)`. The original
tx's locktime is copied verbatim, so a CAT-21 mint (locktime=21) replaced
via this flow stays a CAT-21 mint.

Every replacement input takes sequence `0xfffffffd`
(`replacementInputSequence`): it signals RBF, sets the BIP68 disable flag so
no relative lock holds the replacement back, and stays below `0xffffffff`, so
the locktime is honored across any number of replacements. `assertReplacementKeepsLocktime(newTx, payload.tx.locktime)`
at the end of `generateUnsignedTx` throws if the replacement's locktime
differs, before anything is signed. Refusing to sign in that case is the
right default: per CLAUDE.md HARD RULE #1, losing nLockTime on a CAT-21
mint is the worst class of bug this wallet can ship. The three helpers
live in `cat21-rbf-replacement.ts` next to the hook and are unit-tested
with a locktime-21 fixture (`cat21-rbf-replacement.spec.ts`).

The replacement also pays the fees of every unconfirmed descendant of the
original, which Core evicts with it (BIP125 rules 3 and 4):
`readUnconfirmedDescendants` (`cat21-rbf-descendants.ts`) walks
`/txs/outspends` and `/tx/:txid` and fails closed. A read that fails, an
answer it cannot read, or more than 100 transactions to evict (rule 5) leave
the dialog without a replacement and with the reason. So does a descendant
that spends an output of the evicted set into an ord envelope, a pending
inscription reveal (ordpool-sdk `spendsOutputIntoEnvelope`, which also blocks
on an input it cannot read): replacing the set would invalidate the signed
reveal, which can leave the funds locked in its commit output.

A fee bump needs clean inputs (`checkBump`, `cat21-bump-guard.ts`): every
input is a coin of the payment addresses with the address, script and value of
the output it spends, the content scan finds nothing on it, and the change is
the last output and not the cat a mint makes. The check runs when the dialog
opens and again, on a fresh read, right before signing. A coin that cannot be
read or scanned refuses the bump, and so does a network without content indexes.

This is the single nLockTime invariant the wallet enforces. The mint
builder itself lives in ordpool-sdk; whatever locktime the SDK puts on
a PSBT, the wallet preserves it through RBF.

A replacement has another txid, which voids every transaction signed to spend
the original. The same check therefore refuses while a descendant of any
generation spends from an address of the wallet (the person's own later
transaction), mints a cat (nLockTime 21) or cannot be read
(`readEvictableDescendants`), and when an output pays an address that is neither
the wallet's own nor a public key hash (P2WPKH, P2PKH), because a spender of
such an output may be signed already without being in the mempool.

The wallet's own addresses are derived locally from the keys of every account,
receive and change, 20 past the highest used index (`deriveOwnAddresses`). An
account without a stored key makes them unknown, which refuses the bump. The
check waits for the first scan of the current account and starts it when none
runs. Two kinds of address look foreign: one further out, which only a second wallet on the same seed
uses, until a scan since the popup opened has seen it, and one of an account
that a restore has not found.

## 2. Cat-bearing UTXOs are protected from the BTC send flow

**Status:** verified, with conservative failure mode.

`packages/services/src/utxos/utxos.service.ts` calls
`fetchCatBearingUtxoIds` on every UTXO before classification. The
per-output `/output/<txid>:<vout>` probe asks cat21-ord whether the
UTXO holds cats; if yes the UTXO lands in the `protected`
bucket and is folded into `unspendable` so the BTC send flow never
picks it.

**Failure mode (intentional):** if cat21-ord is unreachable or the
per-UTXO probe throws, `fetchCatBearingUtxoIds` returns the UTXO as
cat-bearing (file: `cat21-ord-api.client.ts`). This means a cat21-ord
outage cannot accidentally cause a cat to be spent; the BTC send
simply sees fewer available UTXOs. The user-visible cost is a balance
that appears lower until cat21-ord recovers — a UX issue, not a
safety issue.

## 3. NMH `allowed_origins` pins our extension ID

**Status:** verified, template enforces the rule.

`tools/src/mcp-host/native-manifests/cat21-wallet.mac-linux.json.template`
ships with `"allowed_origins": ["chrome-extension://REPLACE_ME_EXTENSION_ID/"]`.
The README (`tools/src/mcp-host/README.md`) directs operators to replace
that placeholder with the deterministic extension ID
(`nbooeiaddbkoiekkahgekialhahgpboe` for the dev key in
`apps/extension/scripts/generate-manifest.js`).

The host binary itself (`tools/src/mcp-host/host.ts`) does not check
which Chrome instance opened the stdio pipe — Chrome enforces the
`allowed_origins` match before spawning the host. The defense lives at
the Chrome layer, by Chrome's design.

## 4. MCP tool calls route through the same security pipeline as JS-side RPC

**Status:** spec'd; implementation in progress.

The MCP host exposes eleven tools (`CAT21_MCP_TOOLS` in
`tools/src/mcp-host/protocol.ts`):

- read-only probes: `wallet_status`, `list_cats`, `fee_rates`,
  `orderbook_asks`, `orderbook_bids`, `cat21_ord_status` (orderbook answers carry
  checked numbers, addresses and ids only, never orderbook free text)
- mutating Cat21 actions (`CAT21_MUTATING_TOOLS`): `cat21_mint`,
  `cat21_transfer`, `cat21_create_ask`, `cat21_accept_bid`,
  `cat21_place_bid`

`cat21_accept_bid` takes a pasted bid PSBT, or names only a cat and an
amount (orderbook form). For the orderbook form the wallet reads the
cat's coin from cat21-ord and the matching bid's PSBT from the orderbook
(`accept-bid-resolver.ts`) and runs it through the same accept as a pasted bid, whose
validation is unchanged: the PSBT must spend that coin, pay the price to the
account's own payment address, and only the cat input is signed.

`cat21_create_ask` and `cat21_place_bid` publish to the CAT-21 Orderbook under a
session for the account's ordinals address. The wallet signs that session over
its own fixed message (`buildCat21SessionMessage`); the background signer
refuses any other text (`session-message-refused`), so no tool signs text an
agent supplies. An autonomous ask or bid from the service worker is
posted only while the policy checked at the start of the call still holds
(`confirmPolicy` in `background-agent-call.ts`); the popup's autoconfirm path,
which the e2e lanes drive, posts without that second read. An ask over MCP
pays the account's own payment address and nothing else
(`ask-payment-address-not-own`), and so does one from the popup sell form:
the agent passes that address and chooses only the cat and the price, and no
ask under this wallet's session points buyers elsewhere, since the wallet
settles a sale only to its own payment address.

The host process Chrome spawns for the extension listens on the wallet socket;
the host process an MCP client spawns connects to it and forwards the client's
tool calls (`tools/src/mcp-host/socket-bridge.ts`, `mcp-forwarder.ts`). Only
the same OS user reaches the socket: its directory is 0700 and the socket file
0600 (bound under umask 0177, so it never exists with wider rights); the
directory is checked before listening, the socket file right after binding, and
both again on every accepted connection, and a deviation stops the host. Node exposes no peer credentials on a Unix socket, so these
checks stand in for a peer uid check. The extension counts as connected only
after its `hello` with the host's wire protocol version; the network it names
there serves only the `CAT21_REQUIRE_NETWORK` guard of agent runs, while policy
and signing read the network from the wallet's own state.

Every intent carries only the fields of its own action: the agent policy
tells the actions apart by shape, so a stray field of another action (an
accept carrying `bidSats`) would be evaluated as that action. The service
refuses any other field as `intent-shape-invalid` before the gate, the policy
and the signer (`INTENT_FIELDS` in `cat21-rpc.service.ts`).

The five mutating tools share the same `Cat21RpcService` handler that
serves Path 2 via the wallet popup UI over Chrome's internal
`chrome.runtime` channel. The MCP-host process translates
`tools/call name=… arguments=…` into a Native Messaging message,
which the extension background dispatches to the same handler.

**Neither transport is the browser provider.** `window.Cat21Provider`
stays Leather-compatible (signPsbt, sendTransfer, etc.) — typed
cat21_* methods are NOT exposed to dapps. cat21.space and other
dapps build PSBTs via ordpool-sdk and call the standard signPsbt RPC,
identical to how they reach Xverse / Leather / Unisat.

The security boundary is the internal pipeline (intent parse → hard
invariants → mode resolver → agent-policy gate → SDK PSBT build →
post-build asserts → sign → broadcast), not the transport. The
mode-resolver uses transport (NMH vs popup) only to decide whether
the caller may request `mode: 'autonomous'`.

**Only coins at the payment address pay.** Every PSBT builder writes the script
of the payment address (receive index 0/0) on a funding input, so the script
cannot tell a coin at another address of the account. The funding list holds
only coins the scan found at that address (`catFundingCoins`), and the
background signer compares each input again with the address the scan found it
at (`checkCoinAtPaymentAddress` in `background-signer.ts`), for the agent and
for a manual cat action, before anything is booked and before a key is touched.
A coin with another or no known address is refused (`coin-not-at-payment-address`).

**An agent does not spend a coin again that this wallet's broadcast used.** The
coins of every broadcast, by the agent or in the popup, are noted in
`chrome.storage.session` (`spent-coins.ts`) before the request leaves
(`tellingSpends`), so the note stands while the answer is out and outlives a
restart of the service worker or a closed popup. The agent sends nothing when
its note is not stored, or when another broadcast noted one of the coins after
the signature. Noted coins are in no coin list of the agent and in no balance of
`wallet_status` (`agent-coins.ts`); while the network still lists them, both that
answer (`heldSats`) and a refusal over the paying coins (`heldCoins`) say that
they are held back and when to try again, so an agent does not read missing
money. Both count only coins that were available before: one with a cat, or one
that could not be checked, does not pay once it is free either. And the signer
refuses them (`coin-already-spent`, `coin-maybe-spent` while the outcome is
unclear) before it books, and once more right before the signature, since the
booking may wait its turn; what was booked then stays booked, and the denial says
so. A clear refusal (a 4xx or the busy API) takes away the note of its own
attempt and no other. Otherwise a coin is free again when a read of its account
that started after its last note no longer lists it, or when 10 minutes have
passed since that note and a fresh outspend read says it is unspent; a failed
or unclear outspend read frees nothing. One that says the coin is spent makes it
count as sent. That is final once the spending transaction is confirmed. While it
is not, the transaction may still be dropped, so the network is asked again every
hour (`UNCONFIRMED_ASK_MS`), and a later "unspent" frees the coin, a cat's coin at
the ordinals address too, which no account read of the agent lists. A coin freed
in any of these ways stays spent for an
agent call that already runs: the call chose its coins before, and our
transactions signal RBF, so sending it would replace the one that spent them.
Each call therefore takes the worker's count of spends before it reads a coin
or cat, and is refused any input spent after that, before the signature, before
the broadcast and before every POST of a signed bid or an ask (`startCall`). A
transaction or bid refused after its signature is dropped, never kept or sent
later. An ask names a cat's coin, which cat21-ord lists until the transaction that
spends it confirms, so it is refused, before anything else is asked and again
before every POST, when that coin is noted or was spent since the call started
(`askCoinCheck`, `coin-already-spent` or `coin-maybe-spent`). The popup asks the service worker the same
question for its own asks, the sell form's included, and no answer refuses. A signed
bid whose post got no answer, or a 5xx without a known refusal, may stand on the
orderbook, so neither a person nor an agent is told that nothing was sent. The
count lives in the worker's memory, which no call outlives. Two limits: a person's transaction goes
out also when its note could not be stored within 3 seconds, and such a note is
lost if the service worker stops before the storage takes writes again; and the
notes empty with the browser. When a site broadcasts a PSBT itself the wallet is not told, so
that spend is not in the list. The popup is not held to the list: a fee bump
spends the same coins on purpose. Only its asks are, as above. No source calls `setAccessLevel`, so content
scripts cannot read that storage (pinned in `architecture.spec.ts`).

## 5. No hardcoded secrets in source

**Status:** verified.

Grep across `packages/services/src`, `apps/extension/src`, `tools/src` for
common secret patterns (`ghp_`, `ghs_`, `sk-`, `TEST_PRIVATE_KEY=` with
hex payload) finds zero matches in our source. Our own code reads five
`process.env.*` values, all in the host binary (`tools/src/mcp-host/host.ts`,
`socket-bridge.ts`): `MCP_STDIN_DIRECT`, `CAT21_MCP_TIMEOUT_MS`,
`CAT21_WALLET_SOCKET`, `XDG_RUNTIME_DIR` and `CAT21_REQUIRE_NETWORK`. Every other read in
`apps/extension` is Leather's build-time configuration, present in upstream
`a6460b4d`: `WALLET_ENVIRONMENT` (`src/shared/environment.ts` and the files that branch on
it), `TEST_ENV` (`background/messaging/rpc-request-utils.ts`),
`REACT_QUERY_DEVTOOLS_ENABLED` (`src/app/app.tsx`), `DEBUG_PREVENT_WINDOW_CLOSE`
(`src/shared/utils.ts`), the build metadata, a debug flag and the service keys in
`src/shared/environment.ts` (each key defaults to empty when unset), and
`WALLET_ENVIRONMENT` / `PREVIEW_RELEASE` / `TARGET_BROWSER` in the manifest
generator (`apps/extension/scripts/generate-manifest.js`).

The hans-crypto PAT lives only in the headquarter (per workspace CLAUDE.md
rules), never in this repo.

## 6. Chrome extension manifest permissions are minimal

**Status:** verified, host_permissions deliberately broad.

`apps/extension/scripts/generate-manifest.js` requests:

- `contextMenus` — for the wallet's right-click menu (inherited from Leather)
- `storage` — for wallet state
- `unlimitedStorage` — for cached cat21-ord responses + ord JSON
- `notifications` — for cat-received notifications
- `nativeMessaging` — for the MCP NMH bridge (Cat21-specific addition)

`host_permissions` is narrowed to 9 explicit patterns
(cat21-ord, ordpool, the orderbook, ord.io, ordinals.com, mempool,
blockstream, and localhost as `localhost` and `127.0.0.1`).
No Hiro host is among them: Stacks is switched off
(`src/shared/stacks-switched-off.ts`). `host_permissions` does not cap the
network: the production CSP is `connect-src *`, so a host missing from the
list is still reachable wherever its CORS allows.

## 7. New code uses native fetch; upstream Leather code keeps axios

**Status:** verified 2026-12-22 for the call sites named here.

Code we write uses native `fetch` (HQ rule), as in
`packages/services/src/infrastructure/api/ordpool/precise-fee-rates.ts` and
`ordpool-prices.ts` or the orderbook client (`cat21-orderbook-client.ts`). One
cat21 call site still uses axios, `cat21-ord-api.client.ts`; it moves to `fetch`
when it is next touched. Upstream Leather code keeps axios (ADR-11), since
rewriting it creates merge conflicts with no gain. The MCP host binary does no
HTTP (all I/O is stdio framing).

## 8. Conservative failure modes everywhere

- **cat21-ord unreachable** → treat UTXOs as cat-bearing (UTXOs can't
  be spent vs cats accidentally spent).
- **/status reports wrong chain or missing index flag** → Zod schema
  throws; UI degrades to "indexer unavailable" mode.
- **The spent coins cannot be read or stored** → the agent signs nothing, or
  sends nothing when it finds out after the signature
  (`spent-coins-unreadable`); an outspend read that fails frees no coin.
- **RBF replacement locktime mismatch** → assert throws before signing.
- **Accepted bid's signed settle differs from the bid** (another
  input, the seller input unsigned, a buyer signature changed) → the
  SDK's `assertSettleMatchesBid` refuses it before broadcast, the
  checks ord's accept runs after signing.
- **Cat UTXO carries anything besides what sits on the cat's sat, or its
  content is unknown** → a transfer refuses it before signing
  (`cat-utxo-refused`), unless a person in the popup's manual dialog
  ticked the SDK's confirmation for exactly that request (its token binds
  the coin, the items and where each goes in the built transaction).
  An agent never confirms (`asset-consent-not-allowed`).
- **A bid's coin does not carry exactly the cats and inscriptions the
  bid names, carries runes, carries one away from its first sat, or its
  content is unknown** (ord's `offer accept`, `expectedCatIds` and
  `expectedInscriptionIds`) →
  buy and accept refuse it before signing, an ask before it is
  published (`cat-utxo-refused`). On the seller's accept in the popup's
  manual dialog, runes, an unnamed item or unknown content leave only
  with the seller's ticked confirmation; a name given twice, nothing on
  the coin, a named item missing or an item away from the first sat stay
  refused.

## Audit metadata

- Performed: 2026-06-14.
- Audit script: this document; spot checks in
  `packages/bitcoin/src/`, `packages/services/src/`,
  `tools/src/mcp-host/`, `apps/extension/src/app/features/dialogs/`.
- Reviewer: hans-crypto.
