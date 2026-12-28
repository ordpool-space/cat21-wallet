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
`createLocktimePreservingReplacement(payload.original.locktime)`. The original
tx's locktime is copied verbatim, so a CAT-21 mint (locktime=21) replaced
via this flow stays a CAT-21 mint.

Inputs, recipients, amounts and locktime come from the bytes of the original
(`readOriginalTransaction`, `read-original.ts`), never from the transaction
history, which only names the txid. The service worker keeps the bytes of what
it sent in `chrome.storage.session` (`sent-transactions.ts`) until the browser
closes or the wallet is removed. For any other transaction they are read from
the bitcoin API, and the dialog says so. From either source the bytes must hash
to the txid, and every input must spend a coin of the payment addresses with a
valid SIGHASH_ALL signature of the wallet's key over the amount and script of the
output it spends (`isSignedByThisWallet`). The dialog lists every recipient with
the whole address and the amount, and what comes back at the typed fee.

Every replacement input takes sequence `0xfffffffd`
(`replacementInputSequence`): it signals RBF, sets the BIP68 disable flag so
no relative lock holds the replacement back, and stays below `0xffffffff`, so
the locktime is honored across any number of replacements. `assertReplacementKeepsLocktime(newTx, payload.original.locktime)`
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
When that second check finds a descendant the dialog did not name, nothing is
signed and the dialog lists the descendants anew (`evictsUnnamed`).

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
agent supplies. An autonomous transaction, ask or bid from the service worker
leaves only while the wallet is in the same unlock, on the same account and
network, and the policy checked at the start of the call still holds; all of it
is read once more right before each request (`lastLook` in
`background-agent-call.ts`);
the popup's autoconfirm path, which the e2e lanes drive, posts without that
second read. An ask over MCP pays the account's own payment address and nothing
else (`ask-payment-address-not-own`), and so does one from the popup sell form:
the agent passes that address and chooses only the cat and the price, and no ask
under this wallet's session points buyers elsewhere, since the wallet settles a
sale only to its own payment address.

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

## 6. The extension reaches only the servers of one table

**Status:** verified, enforced by the browser and by a guard in the code.

`apps/extension/scripts/generate-manifest.js` requests:

- `contextMenus` — for the wallet's right-click menu (inherited from Leather)
- `storage` — for wallet state
- `unlimitedStorage` — for cached cat21-ord responses + ord JSON
- `notifications` — for cat-received notifications
- `nativeMessaging` — for the MCP NMH bridge (Cat21-specific addition)

`packages/models/src/network/wallet-servers.ts` names every server the wallet
asks: address, purpose, caller and networks. Two layers hold it:

- `connect-src` and `host_permissions` are generated from the table, one policy
  for every build and for Chromium and Firefox. It names the paths of the
  servers and this computer (`localhost`, `127.0.0.1`, every port); pictures,
  fonts, scripts and workers come from the extension itself, frames are off.
  `built-servers.spec.ts` compares the finished manifests with the table, and
  `scripts/check-built-extension.js` the manifest of a built package with the
  generator.
- `src/shared/server-guard.ts` stands around `fetch`, `XMLHttpRequest` and
  `WebSocket` in the pages and the service worker and refuses every address the
  table does not name before anything is sent. A browser test in which it
  refuses something fails.

The guard sees the first address of a request only. A redirect to a foreign
host is refused by the policy (`tests/specs/cat21/server-redirect.spec.ts`).
After a redirect a policy no longer compares the path, so a listed server can
redirect to another path of a listed host. Neither layer compares the network a
page is on: the callers take their server from the table by network.

## 7. New code uses native fetch; upstream Leather code keeps axios

**Status:** verified 2026-12-08 for the call sites named here.

Code we write uses native `fetch` (HQ rule), as in
`packages/services/src/infrastructure/api/ordpool/precise-fee-rates.ts` and
`ordpool-prices.ts`. Two cat21 call sites still use axios,
`cat21-ord-api.client.ts` and `cat21-orderbook-client.ts`; they move to `fetch`
when they are next touched. Upstream Leather code keeps axios (ADR-11), since
rewriting it creates merge conflicts with no gain. The MCP host binary does no
HTTP (all I/O is stdio framing).

## 8. Conservative failure modes everywhere

- **cat21-ord unreachable** → treat UTXOs as cat-bearing (UTXOs can't
  be spent vs cats accidentally spent).
- **/status reports wrong chain or missing index flag** → Zod schema
  throws; UI degrades to "indexer unavailable" mode.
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
- **Cat UTXO carries a rare sat that would leave the wallet**, the cat's
  own sat included → a transfer and the seller's accept refuse it before
  signing (`cat-utxo-refused`, the sats in `rareSats`), unless a person in
  the popup's manual dialog ticked the SDK's confirmation, which names the
  sat and where it goes. An agent never confirms. For a coin with more rare sats
  than the scan lists, the confirmation says "more than" the listed ones and
  where whatever leaves goes. A coin that was not read never gets this
  confirmation; a transfer and an accept have one of their own for contents
  that could not be checked, except where an asset on it cannot be placed:
  that stays refused. A rare sat
  that stays with the wallet is told in one line and refuses nothing; a buy
  and an ask do not name it.

## 9. A site's request signs only coins the dialog named and the network does not contradict

**Status:** verified by unit specs through the real pages and signer; the
regtest spec is `tests/specs/cat21-chain/sign-psbt-network-chain.spec.ts`.

`planPsbtSigning` (`features/psbt-signer/psbt-signing-plan.ts`) reads from the
PSBT which inputs contain one of the account's two keys: in the output script,
the redeem or witness script, the taproot internal key or a taproot leaf. The
dialog names all of them and hands the signer every coin the request spends
with what it showed about it (`approvedCoins`). `usePsbtSigningGate` runs
before every signature of `signPsbt`, of a descriptor request and of a
Ledger, and works from the PSBT again. A request is signed as a whole or not
at all:

- Only planned inputs are signed. An index the site named without a key of the
  account, an input whose coin the PSBT does not give, the same coin at two
  inputs, a PSBT that gives a coin in two ways, a sighash type the request may
  not use, or no input of the account at all refuses the request. Each has a
  sentence of its own; none of them is compared with the network first.
- Every input's coin, signed here or not, is read afresh from the named
  network's own bitcoin API (`readCoinsOnNetwork`, `coin-on-network.ts`):
  script, amount and the form of the address (bc1, tb1, bcrt1 and the legacy
  forms). Every input has to match the network. An amount that is no whole
  number of sats is an answer it cannot read.
- The network is asked who spends each coin the wallet signs for
  (`standingOf`, `spent-coins.ts`), before Confirm and once more after it. A coin
  another transaction spends is refused, whoever made that one. Without an answer the
  dialog takes a tick, and after Confirm nothing is signed without it. A coin this
  wallet signed for since the dialog opened is refused as well. When two windows sign
  for one coin at the same moment both may get a signature; only one of the two
  transactions can go through.
  - The very same transaction may be signed again.
  - A server that just started or lags behind can call a spent coin unspent, and the
    wallet cannot tell.
  - A coin signed for before is refused with "Try again" while the network does not
    answer. It gets no tick.
  - The question after Confirm ends after 15 seconds, and nothing is signed. Only where
    the fee is unknown too and the box is ticked does the wallet sign then. Its own notes
    were not read either, so a signature made in between is missed: at most two
    signatures for one coin, and one transaction goes through.

| The network's answer | Mainnet | Test networks |
|---|---|---|
| found, and the same | signed | signed |
| found, and script, amount or address differ | refused | refused |
| the read failed (timeout, 5xx, an answer it cannot read) | refused, with Try again | refused, with Try again |
| the same, and the coin is certain without the network | signed, dialog says so | the account's refused, somebody else's signed |
| not found (404) | refused, with Try again | refused; somebody else's with Try again |
| the same, and the coin is certain without the network | signed, dialog says so | the account's refused, somebody else's signed |

- A coin is certain without the network in two cases, whoever it belongs to. The
  request carries the whole transaction the coin comes from, its hash is the txid
  the input names, and its output has the script and the amount of the input. Or
  every signature the wallet makes for the request is a taproot one, by key or by
  leaf, without `ANYONECANPAY`: BIP 341 has it commit to the script and the amount
  of every input, so it is not valid for any other coin. One other signature ends
  this case for the whole request, and so does a signature of the account that an
  input carries already.
- The network is not believed for the script or the amount either. The wallet
  works out the txid of what it answers; when it is not the txid asked for, the
  read failed. This takes no further request: inputs that spend outputs of one
  transaction ask once, and four requests run at a time.
- Certain are the owner and the amount only. What a coin carries is looked up only
  when the network has the coin; otherwise it counts as unknown, and an asset
  whose way stays open needs the person's tick.
- Try again reads the coins of the same request once more, one read for any number
  of clicks. Everything shown is worked out from that read; no tick stays, and
  the request counts as not seen while it runs. The site gets no answer from it.
- The dialog shows a fee only when every coin is known: found, or carried as a
  whole parent transaction whose hash is the txid the input names. Otherwise it
  says that the fee could not be checked.
- A coin the dialog showed as found has to be there still in the read after
  Confirm.
- Confirm waits in every request until its end was in the window, below the
  amounts, what the coins carry and the fee, as they are shown now: other content
  starts unseen, and nothing counts as seen while something is still read. The
  line above the buttons says what Confirm waits for.
- After signing, `assertSignedAsShown` (`signed-as-shown.ts`) works out from the
  finished transaction what the dialog has to have shown: the inputs with the
  types in the bytes of their signatures, each card with its amounts, its coins
  and its protected output, each line about a coin, what stays open, and each box,
  which has to be ticked. It compares all of it with what was on screen and
  proves every coin once more. A difference hands out nothing. The addresses and
  keys come from the store and not from the dialog (`use-check-addresses.ts`).
- A coin of the wallet that carries an older signature has a line of its own, which
  says when that signature does not fix every output (`carried-signatures.ts`).
  It reads the type in the bytes of the signature; of several the weakest counts:
  no output, not known, one output, every output. SINGLE without an output at its
  position fixes none before taproot. Final scripts are read where the signature
  stands at a known place (P2PKH, P2WPKH, the taproot key path); where a script
  decides which signature counts, it is not known. The line refuses nothing.
  The script of a final input is read from its witness or its final script. An
  older signature on a coin of any account ends the exception for coins that the
  request does not prove, before Confirm and in the check. A taproot coin with
  further rules that is final and spent by its key path shows no script, so it
  counts as somebody else's.
- An input that already carries a valid signature of the account counts as
  signed (`existing-signature.ts`); one that is not valid refuses the
  request before Confirm, and so does one that cannot be checked: on a legacy
  input without its parent transaction,
  or on a taproot input that does not name the scripts its address allows. A
  valid one has a form nodes relay (low S; 64 bytes, or 65 with a type BIP 341
  has, for taproot). A good one with another sighash type than its input names,
  or with one other than DEFAULT and ALL where the input names none, does not
  fit the request, and refuses it with a sentence of its own. An own input that is
  final already stays as it came.
- An input that was to be signed and got no signature is an error. A Ledger is
  shown the key derivations of the inputs to sign only, and a signature on any
  other input is an error.
- Confirm runs once until the request is answered (`use-run-once.ts`), Cancel
  does nothing from then on, and a dialog closed during the read before signing
  signs nothing (`use-open-request.ts`).

`sendTransfer` checks the coins the wallet picked the same way
(`useAssertPickedCoinsOnNetwork`); there every coin has to be found. Approve and
Cancel follow the same rules. Confirm stays disabled while a coin is read or its
content scan runs.

What the site hears (`request-answers.ts`). The page keeps the answer for a
closed window in `chrome.storage.session`, and the background gives it when the
window closes (`answer-closed-request.ts`), also after the service worker was
restarted: the person's rejection is kept there too, from before the window
opens, and a note goes only once its answer is on its way. Each step is stored
before it is taken, and the note of a later step is never replaced by an earlier
one (`answer-on-window-close.ts`). A step that cannot be stored is not taken.
The dialog switches no account while it signs or sends.

A request is approved once, whatever window or tab shows it. The background
keeps it before it opens the window (`openRequestToApprove`), under a random key
of its own that the address of the page carries, because a site chooses the ids
of its requests itself. A page that finds no kept request signs nothing: after a
restart of the browser, after the request was answered and removed, and when the
background could not keep it. `approve` reads the request and takes the approval
under a lock that all pages of the wallet and the service worker share
(`withRequest`, the Web Locks API), before anything is signed, and gives what
signing and sending go on with; a request that was approved or answered before,
or that another window has, gets none (`takeApproval`). The dialog then says so
with Confirm off (`use-request-end.ts`), Cancel closes the window without a
second answer, and an error page takes the place of the request in the history.
Try again stands only in a dialog whose refusal the site has not heard: that one is
told when the window is cancelled or closed. `sendTransfer` shows its taproot
warning before the approval, so declining it leaves the request open.

A request is over before its answer leaves (`takeAnswer`). A window that closes
before the browser has named it to the background is answered right after
(`followWindowOfRequest`). When the browser opens no window, the site hears that,
and the request is removed (`openRequestWindow`).

The service worker can stop before it has stored the window. The page therefore
stores its own window as it loads (`keepWindowOfPage`), and the next start of the
worker looks for what is still without one (`followLeftWindows`): the address of
an open page carries the key of its request, and a request that no open page
carries is answered and removed. That start also removes a note whose request is
gone (`removeNotesWithoutRequest`). A page in another window than the request
keeps no answer for it and withdraws none (`keepAnswerOnClose`,
`withdrawRefusalOnClose`).

Answered and delivered are two states. The page stores its answer first, and from
then on the request takes no approval and no further step (`takeAnswer`). The
answer stays kept until `chrome.tabs.sendMessage` says that the document of the
site has it (`answerDelivered`). When the page ends in between, the background
gives the kept answer as the window closes or at its next start, and a page of
the request that is loaded again gives it at once (`deliverKeptAnswer`). The
background stores its answer apart from the request, removes the request, and
only then sends it (`undelivered-answers.ts`). When it stopped in between, the
request is removed and the stored answer is the one the site gets. So a site
may get one answer twice; its provider takes the first message for a request and
listens for no second one (`request-answer.spec.ts`). When the answer cannot be
stored, an approved request keeps the answer of its last step, and one that was
not approved is removed; when that fails as well, the site hears the kept answer
once the window is closed.

An answer goes only to the document that asked: the background stored its
`documentId` before the window opened, and Chrome gives a message with that id to
no other document, also when the same tab shows another page.

The browser can keep a page the person left for the way back and show the same
document again, with its request still waiting. A message to such a page neither
arrives nor fails. Its answer stays stored, with the document, the tab, the
origin and nothing else of the request. A message that failed proves nothing while
the tab is open: those to such a page fail as the person goes on in the tab, and
the page can still come back. The answer is given once a document with that
id and that origin connects again (`answerReturnedDocument`; the content script
opens a new port then). The browser names both, for the request and for the
connection (`port.sender`); nothing a page says about itself is used, and the
content script connects again only for the browser's own `pageshow` event.

A kept answer goes:

- once the document has it, or once its tab is closed: the browser lists its tabs
  and this one is not among them (`isTabOpen`). An error of the browser proves
  nothing, and the answer stays;
- after 10 minutes (`undeliveredMs`), also for a page that was loaded again, the time Chrome keeps a page that was left
  (3 minutes with `Cache-Control: no-store`,
  <https://developer.chrome.com/docs/web-platform/bfcache-ccns>). It is sent once
  more as it goes. A service worker that does not run looks at its next start and
  as the next page connects; until then the entry lies in the session storage. The
  time is the clock's, so a computer that slept can end it for a page the browser
  still keeps;
- when the wallet is locked, unless it says that a transaction was or may have
  been sent (`result.txid`, `error.data.txid`, or that the outcome is not known).
  That one stays, because a site that hears nothing may ask for the same payment
  again. A refusal and a signature that was not broadcast go;
- when the wallet is removed, every one of them, with every request and its note,
  so that nothing of the wallet stays behind (`dropUndelivered`). A page that is
  there hears its answer before that answer is deleted: for a request whose
  window is still open the one that closing the window would give, and that the
  outcome is not known while a transaction is being sent. The session key, the
  stored wallet and the answers go in one step, so the wallet is gone also when
  its page closes right after the click. The removal ends once the answers are
  done, after one second at most (`removalWaitMs`), because a page that was left
  takes no message. At the end it removes by name whatever is left of a request
  or an answer, and tries that twice, so one failed read or removal leaves
  nothing behind;
- with the browser session.

A request whose window is still open is no kept answer. The lock of the wallet
leaves it, so the person can unlock the wallet and go on, and it ends with its
window. While the session holds no key of the wallet, or cannot be read, the
answer of a window that closes is sent once and not stored, unless it says that a
transaction was or may have been sent (`tell`). A wallet with Ledger accounts only
has no session key and counts as locked at all times. A page that was left
therefore loses a refusal or a signature that was not sent, and has to ask again;
an answer about a transaction that was or may have been sent is kept as with any
other wallet. Whether the key is there is said by an entry written and removed
with it (`UNLOCKED_KEY`), so the background asks without reading the key. A request whose window is closed
and whose answer could not be stored goes with the lock by the same rule
(`dropUndeliveredOnLock`). The removal of the wallet ends every request at once:
its page takes no approval and no step any more, and a window that closes later
stores nothing. At most 100 answers wait. Above that the
oldest error after which nothing was sent goes first, and any other answer only
when no such error is left. An answer that goes this way is sent as it goes, so a
page that is there hears it.

A note nobody can read counts as an approval: a refusal of the dialog does not
replace it, and the request takes no second approval (`stageOf`). When the page
says that the outcome is not known and the look-up finds the transaction, the
site gets the txid; any other answer of the page stands.

The manifest names Chrome 120 as the oldest one, for Chromium only:
`URL.canParse` (`requester-initial.ts`) is there from 120 on, and
`chrome.runtime.getContexts` from 116 on. `chrome-api-versions.spec.ts` compares
every extension API the source names with the version labels of `@types/chrome`
and fails for one that is newer than the manifest's oldest Chrome. In a browser without the latter, a
request whose window was not stored is answered and removed at the next start.

**Remaining limits, where the site cannot be told:** the document that asked is
gone, because its tab was closed or reloaded, or because the browser did not keep
the page the person left, and the answer is then dropped; the answer went before
the person was back, by its time or with the lock or removal of the wallet; the
browser was closed;
or the storage took neither the answer nor anything before the approval and the
page ended in the same moment, where nothing was signed. The addresses of
`getAddresses` and the signature of `signMessage` are sent once and not kept, so
a page that was left meanwhile has to ask again; only their rejection waits.

The answers:

| When                                                    | Answer                                   |
| ------------------------------------------------------- | ---------------------------------------- |
| the person cancels or closes the window before Confirm  | 4001, rejected by the person             |
| closed after Confirm, before the signature, Ledger too  | 4002, nothing signed                     |
| the wallet refuses, after Confirm                       | -32600, at once                          |
| the wallet refuses, in the dialog                       | -32600, when it is cancelled or closed   |
| signed, and not sent                                    | 4002, not sent                           |
| signed, and that cannot be stored                       | 4002, not sent, at once                  |
| closed while sending, and the network has the txid      | the txid                                 |
| closed while sending, and the network does not show it  | -32603, not known, with the txid         |

A refusal has one text for the site; the coin and the reason are shown to the
person only.

**Limits:** the wallet does not check the final scripts of an input that is
already final; the network does when the transaction is sent. A request whose
own inputs are all final is answered as signed.
The bitcoin API of the named network is trusted for whether a coin is there, not
for its script or its amount.
A read ends after 15 seconds, and a coin's parent transaction can be several MB,
so on a slow line the read can fail; the request is then refused.

## 10. One place sends, and it notes the coins first

**Status:** verified.

Every bitcoin transaction of this wallet leaves from the service worker
(`apps/extension/src/background/cat21/send-transaction.ts`): the windows hand it
over a port that takes only pages of the extension, the agent calls it directly.
No other module can send (`architecture.spec.ts`). A send belongs to the unlock,
the account and the network it was signed in, and is refused when one of them
changed.

Before the request leaves, the coins of the transaction are noted in
`chrome.storage.session` (`spent-coins.ts`), in one step with the check that no
other transaction holds them. When the note cannot be read or written, nothing is
sent. The coin lists of the windows and of the agent leave noted coins out.

After the note, right before what an agent signed leaves, the wallet's lock, account,
network and limits are read once more, together and within 5 seconds. When one of them
changed or cannot be read, nothing is sent and the note of this call is taken back. The
booked amount stays. A bid whose sign-in the orderbook refused is not posted a second
time when the look refuses; its coins stay noted and the outcome counts as unknown,
since the signed bid has left the wallet. A bid that was kept is posted again only while
the limits cover the amount booked for it beside the rest of the day.

- A certain refusal by the server frees the coins of that try and of no other.
- Any other outcome keeps the note, and the text says that the transaction may
  have been sent.
- After that only the network frees a coin: 10 minutes after its last note the
  server of its own network has to say twice, a minute apart at least, that
  nothing spends it and that it knows none of the noted transactions. A coin freed
  this way pays only when a person sends, after all others. An agent leaves it alone.
- Transactions that replace one another keep their notes together. Only
  "Increase fee" may replace one.

A transaction somebody else finishes, a site's or a bid's, is noted before it
leaves the wallet, as soon as one signature of ours in it is for all outputs
(`transaction-to-note.ts`, `bid-to-note.ts`). When it cannot be noted, the site
or the orderbook does not get it. When the wallet was to send and did not, the
site gets no signature.

Each send is recorded with whom it pays, in the same write as its coins
(`own-sends.ts`), and stays open until its outcome is known. An open one is named
before the person sends to the same address again. An agent's mint to that address
is refused meanwhile, with the txids in `earlierTxids`: asked before anything is
signed, and again in the step that notes the coins. When the record cannot be read,
the mint is refused too.

A signed bid is kept in memory until it is posted (`kept-bids.ts`), so the same
request posts the same bid: one signature, one booking, no further coin. The
wallet says that a bid is not posted only for the answers of the orderbook listed
in `bid-refusals.ts`, each with its own status, and only while no earlier try of
the same bid is open.

**Limits:** the notes end with the browser session, and the kept bids with the
service worker or the window. A bid holds the coins that pay for it for about
11 minutes.

## 11. Only a connected site can ask for a signature

The service worker checks each request of a site before a window opens
(`answer-unconnected.ts`, pinned by `connected-sites.spec.ts` with a row for every method).
`signPsbt`, `signMessage`, `sendTransfer` and `open` need a connection; any other site hears
code 16, "This site is not connected. Call getAddresses first."

- A site is the origin the browser names for the sender, never one the request names. Another
  port, another scheme or a frame of another origin is another site. A page whose origin is not
  http or https, such as a frame in a sandbox, cannot be connected and gets no window either.
- The list holds origin, account and time (`shared/connected-sites.ts`). Only the service
  worker writes it, for the wallet's own pages and while the wallet they show is stored.
- The site gets its addresses only after the entry is stored.
- A list that cannot be read or has another shape connects no site.
- The list goes with the wallet, in the same step, and an entry counts only while the wallet
  with its fingerprint is stored.

Limits: a window that closes between storing and answering, or in which the person presses Deny
while Confirm still stores, leaves the site connected although it hears a rejection; a request
window that is open when its site is disconnected can still be approved.

## 12. A request window names no address to a server before the approval

The windows of `getAddresses`, `signMessage` and `signPsbt` show no balance and read no coin of
the account, on no network, also with the account list open. `signPsbt` looks up what its inputs
carry by their outpoints; when that fails the content counts as unknown (section 9). A test in
the browser holds it (`tests/specs/cat21/request-windows-ask-nothing.spec.ts`).

- `sendTransfer` needs the coins for its fee and for what it keeps out. It names addresses of
  its own account only, and only a connected site gets its window (section 11).
- The address monitor hears whom to follow from the wallet's own pages only
  (`use-sync-address-monitor.ts`). The network of a request window is the one the request names,
  so from there a site could choose the server that gets the addresses of all accounts. A
  request window tells the monitor only that notifications were turned off.
- After a sent `signPsbt` the coins in the window count as old, and the next page that shows them
  reads them again. When the window closes right after sending, that mark may not be stored, and a
  page opened within 10 seconds can still show the list from before.

Limits: the window of `open` is one of a site too. An account added, a network changed or
notifications turned on in it reach the monitor with the next page the person opens. The windows
of an agent's `cat21_*` calls read the coins they spend.

The window of a site keeps the network its request names for as long as it is open, and pages
other than the request can open in it:

- The wallet is locked: a click on the logo of the password page leads to Home once the password
  is entered. Home reads the balance of the current account, at the server of that network.
- "Forgot password?" on that page restores a wallet in the same window. The search for used
  accounts then asks for the mainnet addresses of that wallet at the server of that network
  (`software-key.actions.ts`). When it fails for another wallet than the stored one, only the
  first account comes back, and the person adds the others by hand.

Without a wallet, the start page in such a window opens a tab for a new or restored wallet and
closes. The tab has the network of the wallet.

## Audit metadata

- Performed: 2026-06-14.
- Audit script: this document; spot checks in
  `packages/bitcoin/src/`, `packages/services/src/`,
  `tools/src/mcp-host/`, `apps/extension/src/app/features/dialogs/`.
- Reviewer: hans-crypto.
