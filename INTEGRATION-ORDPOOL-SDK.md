# Integration contract: ordpool-sdk ⇄ CAT-21 wallet

This file describes the surface CAT-21 wallet exposes for `ordpool-sdk` (and
any other consumer) to discover and talk to the extension. It is the source
of truth ordpool-sdk should code against. Changes here are coordinated with
the SDK side via the workspace's `PROTOCOL.md`.

## Discovery

Two namespaces live on `window` when CAT-21 wallet is installed:

| Slot | When | Purpose |
|---|---|---|
| `window.Cat21Provider` | Always | Canonical CAT-21 wallet provider. Use this. |
| `window.LeatherProvider` | Only while real Leather is absent | Backwards-compat shim for pages that know only Leather. Leather's own inpage script takes the slot in either injection order (`packages/provider/src/index.ts`). See "Politeness model" below. |
| `window.btc_providers[]` | Always | WBIP004 array. CAT-21 wallet pushes a `{ id: 'Cat21Provider', name: 'CAT-21 wallet', ... }` entry and no "Leather" entry; real Leather lists itself. |

### Recommended SDK detection (read this carefully)

```ts
function getCat21Wallet(): Provider | undefined {
  if (typeof window === 'undefined') return undefined;
  // 1. Direct slot. Always present when CAT-21 wallet is installed.
  const direct = (window as any).Cat21Provider;
  if (direct?.isCat21) return direct;
  // 2. WBIP004 lookup. Survives CAT-21 wallet sharing a page with other
  //    Bitcoin extensions. The entry is a descriptor (id, name, icon,
  //    methods); per WBIP004 its `id` names the global that holds the
  //    provider, so resolve `window[entry.id]`.
  const list = (window as any).btc_providers as { id: string }[] | undefined;
  const entry = list?.find(p => p.id === 'Cat21Provider');
  const provider = entry ? (window as any)[entry.id] : undefined;
  return provider?.isCat21 ? provider : undefined;
}
```

Do NOT assume `window.LeatherProvider === CAT-21 wallet`. If real Leather is
co-installed, `LeatherProvider` is real Leather. CAT-21 wallet always lives
at `window.Cat21Provider` and identifies itself with `isCat21: true`.

## Politeness model

We are forked from Leather; we owe upstream the courtesy of not squatting
on the `LeatherProvider` global if the real binary is on the page. The
extension implements this in two places:

- `packages/provider/src/index.ts` defines `window.LeatherProvider` only if
  it is undefined, and with `configurable: true`. Both extensions inject
  their inpage script at document_start in an order Chrome does not fix:
  when Leather's runs first the slot is taken and we leave it; when ours
  runs first, Leather's own `Object.defineProperty` (which has no
  `configurable`) replaces ours. Either way the slot is Leather's
  (`packages/provider/src/inpage-slots.spec.ts`, both orders).
- `packages/provider/src/add-leather-to-providers.ts` pushes only the
  `Cat21Provider` entry to `window.btc_providers`, never a "Leather" one.

Three gaps stay:

- A page that reads `window.LeatherProvider` after our script and before
  Leather's keeps our provider object (`getProductInfo().name === 'CAT-21
  wallet'`, `isCat21: true`).
- When our script runs first, Leather's slot stays configurable after
  Leather takes it (its descriptor names no `configurable`, so ours stays),
  so a later script could take it from Leather again. Leather alone would
  lock it.
- The deprecated `window.btc` object goes to whichever script runs first:
  ours and Leather's both set it only when it is undefined.

The same logic guards `window.StacksProvider` and `window.HiroWalletProvider`
since CAT-21 wallet doesn't ship a Stacks surface anyway.

The request channels are our own too: the inpage script hands a provider's
requests to the content script as `cat21WalletRequest` DOM events, not as
Leather's `request` event (`apps/extension/src/shared/inpage-types.ts`).
With real Leather on the page, a request a site sends to one wallet reaches
that wallet only, so one `sendTransfer` cannot open an approval in both.
Sites and the SDK never fire the event themselves; they call
`window.Cat21Provider.request`.

## API surface

`request` is the only way to ask this wallet for anything. The provider's
methods of old Stacks sites (`authenticationRequest`, `signatureRequest`,
`structuredDataSignatureRequest`, `transactionRequest`) and `psbtRequest`
reject at once and open no window; a site signs a PSBT with
`request('signPsbt')`.

CAT-21 wallet's provider implements the same JSON-RPC contract as Leather
for the Bitcoin subset, minus Stacks methods. The handler registry
(`apps/extension/src/background/messaging/rpc-message-handler.ts`) and the
WBIP004 entry's `methods` (`packages/provider/src/add-leather-to-providers.ts`)
both name these:

- `open`
- `getInfo`
- `supportedMethods`
- `getAddresses`
- `signPsbt`
- `signMessage`
- `sendTransfer`

The `supportedMethods` answer
(`apps/extension/src/background/messaging/rpc-methods/supported-methods.ts`)
lists the five action methods with their docs links (`open`, `getAddresses`,
`signMessage`, `sendTransfer`, `signPsbt`), not `getInfo` and
`supportedMethods` themselves.

Stacks RPCs are NOT registered, and the wallet has no swap. Calls to `stx_*`
methods and to `openSwap` get a typed `METHOD_NOT_FOUND` response, not a hang.

### Deliberate deviations from WBIP

The browser surface keeps Leather's contract where it differs from the WBIP
pages, so a dapp written for Leather works unchanged:

- The discovery array is `window.btc_providers` (Leather's name), not the
  `window.wbip_providers` the WBIP004 page names
  (`packages/provider/src/add-leather-to-providers.ts`).
- `openSwap` is neither registered nor advertised; the WBIP004 entry lists
  only the methods above.
- `signPsbt` takes Leather's parameters `{ hex, signAtIndex?, allowedSighash?,
  broadcast?, network?, account?, descriptor? }` and answers `{ hex, txid? }`
  (`packages/rpc/src/methods/bitcoin/sign-psbt.ts`), not WBIP006's
  `{ psbt, signInputs?, finalize? }`; a WBIP006-shaped call fails schema
  validation with `INVALID_PARAMS`.
- `getInfo` answers Leather's `{ version, platform }`
  (`packages/rpc/src/methods/get-info.ts`,
  `apps/extension/src/background/messaging/rpc-methods/get-info.ts`), and
  `getAddresses` answers Leather's `{ addresses: [...] }` with `BtcAddress`
  entries (`p2wpkh`, `p2tr`) (`packages/rpc/src/methods/get-addresses.ts`).
- `getAddresses` answers no `symbol: 'STX'` entry, because the wallet's Stacks
  surface is switched off
  (`apps/extension/src/app/pages/rpc-get-addresses/use-get-addresses.ts`).
  An account without a bitcoin address (a Ledger wallet with Stacks keys only)
  cannot be connected: the answer is error `-32000`, "This account has no
  bitcoin address.", never an empty list. Closing the window by
  itself answers `4001`, "User rejected request".

### Deliberate deviation from Leather: `signPsbt` and `sendTransfer` check the network

`network` names the chain the coins are on, and the wallet reads every coin
the PSBT spends, its own and those of others, from that network's bitcoin API.
A regtest coin needs `network: 'regtest'`: under `mainnet` or `testnet` its
request is refused. A request is signed as a whole or not at all:

- Every input needs its coin in the PSBT (`witnessUtxo`, or `nonWitnessUtxo`
  with the txid the input names). An input without it refuses the whole
  request, with or without `signAtIndex`. Script and amount have to be the
  network's, and a coin may be spent once.
- A coin the network does not know yet (the output of a transaction that is not
  broadcast), or could not be asked about, refuses the request, whoever it
  belongs to; the person can try again. It is accepted in two cases: the PSBT
  carries the whole transaction the coin comes from as `nonWitnessUtxo`, or
  every signature the wallet makes for the request is a taproot one without
  `ANYONECANPAY` and no coin of the wallet in it carries an older signature. So
  a site that spends the output of its own unsent transaction next to a P2WPKH
  input of the wallet, a reveal with its unsent commit for example, puts that
  transaction into the PSBT. When that transaction spends native segwit and
  taproot inputs only, this works before it is signed too, because its
  signatures do not change its txid. The dialog shows a fee only when every coin
  is known or carried this way. On a test network a coin of the wallet always
  has to be there.
- A `signAtIndex` the account has no key for, a sighash type that is neither
  the default, `ALL` nor in `allowedSighash`, and a request with no input of the
  account are errors.
- Every signature has to fix at least one output. `NONE`, with and without
  `ANYONECANPAY`, is refused, also when `allowedSighash` names it, and so is
  `SINGLE` at an input without an output at its position.
- `signMessage`, which shows the text, is the only way to a signature on a message.
  `signPsbt` refuses the forms of BIP 322 and BIP 127: an input the wallet signs
  with 0 sats, an input of anyone whose `nonWitnessUtxo` is the `to_spend` of a
  message or that has the field `PSBT_IN_POR_COMMITMENT`, and a signature that
  fixes one output only, 0 sats to `OP_RETURN` without data.
- An input the wallet signs has to show how its coin can be spent
  (`redeemScript`, `witnessScript`, or `tapInternalKey` with `tapMerkleRoot` or
  `tapLeafScript`, as its form needs). A legacy input (P2PKH, P2SH multisig)
  needs its whole parent as `nonWitnessUtxo`, because its signature does not
  cover the amount. A `descriptor` has to name the account's payment key.
- Confirm waits in every request until its end was in the window, with the folded
  parts closed; a test that clicks it scrolls the region "Transaction" to its end
  first.
- With a type that leaves something open (`SINGLE`, `ANYONECANPAY`) the dialog
  says what others can still change. It asks for a tick before Confirm when an asset on a signed input can
  go elsewhere, or when it is not known what the coin carries. Each signature
  stands for itself: what it does not fix by its own type is not counted as
  coming back. The signatures handed out are the ones the dialog showed.
- Every input that spends a coin of the wallet, of any account it lists, is shown
  as spent, whether `signAtIndex` names it or not. A coin that
  needs a key of one of these accounts next to other rules has a line with its
  amount.
- These coins count as somebody else's: coins of an account of the seed that the
  wallet does not list (after a restore with fewer accounts than before, for
  example), of an address more than the gap limit past the highest used one the
  wallet knows, and of a further address in another form than its own. A bare
  public key and a bare multisig count so too, and the wallet signs for neither. A
  coin whose script the request does not show cannot be told to need our key. A
  final input shows it in its witness or its final script, except a taproot one
  spent by its key path.
- Inputs of others stay as they came. An input that already carries a valid
  signature of the account, or is final, is not signed again and is shown as
  spent. One with a signature of the account that is not valid refuses the
  request before Confirm.
- Every script a taproot input names has to belong to its coin: the control block
  leads to the output key. That goes for every input, whoever it belongs to.

A site tells these errors apart by `error.code`:

- `4001`: the person rejected the request.
- `-32600`, "The wallet did not sign this request.": the wallet refused. The
  reason is shown to the person only.
- `4002`: nothing was sent. The window was closed after Confirm and before the
  signature, the transaction was signed and not sent, or the node refused it.
- `-32603`, "The wallet window could not be opened.": the browser opened no
  window, so nothing was signed.
- `-32603` with `data.txid`: it is not known whether the transaction was sent.
  Look the txid up before asking for another transaction.

The answer goes to the document that asked, and to no other. A page that is
reloaded before it has the answer gets none: look the coins up before asking for
another transaction. A page the person left gets it once they go back, when the
browser kept the page; when it loads the page anew, there is no answer. The
answer waits for at most 10 minutes. Locking the wallet meanwhile drops it unless
it says that a transaction was or may have been sent, and removing the wallet
drops it always and ends every open request, so a request without an
answer says nothing about the transaction: look it up. An answer can arrive
twice; the provider takes the first.

An answered request is over: the wallet signs and sends nothing more for it, so
a new attempt is a new request.

When the window closes while the transaction is being sent, the wallet asks the
network for it first and answers with the txid when it is there.

### Deliberate deviation from Leather: a site connects before it asks for more

`signPsbt`, `signMessage`, `sendTransfer` and `open` answer only a site that is
connected: one whose `getAddresses` the person approved. Every other request
opens no window and is rejected with
`error: { code: 16, message: 'This site is not connected. Call getAddresses first.' }`
(`RpcErrorCode.UNAUTHENTICATED`). Leather asks for a connection for `open` only.

- On code 16, call `getAddresses` and send the request again after its answer.
- A connection is per scheme, host and port of the page, for every network and
  every account: a connected site may name another `account` in its request, and
  the window then shows that account and the person decides.
- A frame counts as the site it comes from. A frame in a sandbox without
  `allow-same-origin` cannot connect: these methods and `getAddresses` open no
  window for it and are rejected with code 16, `This page cannot be connected.`
- The person can disconnect a site at any time; it counts from the next request on.
- `getInfo` and `supportedMethods` need no connection.

### Deliberate deviation from Leather and WBIP003

`getAddresses` sends each address's `descriptor` empty. A descriptor carries
the account's extended public key, from which a site derives every address of
the account; WBIP003 asks that the user control whether keys leave the wallet.
The address, public key and derivation path a PSBT needs stay in the answer.
A dapp that reads `descriptor` receives `''`, which Leather's schema accepts
(`apps/extension/src/app/pages/rpc-get-addresses/use-get-addresses.ts`, pinned
by `tests/specs/cat21/get-addresses-no-xpub.spec.ts`).

## MCP host tools

The CAT-21 wallet's MCP host at `tools/src/mcp-host/` exposes eight
tools to local MCP clients (Claude Desktop, Cursor): three read-only
probes plus the five cat-flow mutating actions.

Not connected yet (bridge pending): the MCP host and the host process Chrome
spawns for the extension are two processes with no connection, and the
extension never sends the host's `hello`, so this path does not work end to
end today. The rest of this section describes the intended design.

**Read-only probes**: no popup involvement, no keychain access:

- `list_cats` → the cats the extension last pushed (`[]` before any push and
  while the extension is not connected, so `[]` does not mean no cats)
- `wallet_status` → `{ extensionConnected }`, answered by the host itself
- `cat21_ord_status` → cat21-ord's `/status` snapshot as the extension last
  pushed it (a JSON-RPC error "extension not connected" while it is not connected)

**Mutating actions**: route through the popup-side
`Cat21RpcService` via the iter-12 NMH⇄popup bridge
(`apps/extension/src/background/cat21/attach-native-host-to-popup-relay.ts`).
The agent never reaches the keychain directly; the popup is the
trusted boundary that signs.

- `cat21_mint(recipient, feeRate, tip?, mode?)`
- `cat21_transfer(catId, recipient, feeRate, mode?)`
- `cat21_create_ask(catId, priceSats, paymentAddress, expectedCatIds,
  expectedInscriptionIds, mode?)`
- `cat21_accept_bid(bidPsbt, expectedCatId, expectedPriceSats,
  expectedSellerUtxo, expectedCatIds, expectedInscriptionIds, mode?)`
- `cat21_place_bid(catId, catNumber, bidSats, sellerPaymentAddress, feeRate,
  expectedCatIds, expectedInscriptionIds, mode?)`

A cat id is the cat's mint txid (64 hex characters); a cat is not an
inscription. `expectedCatIds` names every cat on the cat's coin by cat id,
`expectedInscriptionIds` every ord inscription on it by inscription id, each
once; together they are ord's repeatable `offer accept --inscription`. A
lockTime-21 reveal is in both.

The text of each mutating call's answer is the JSON of the whole result,
one of:

- `{ ok: true, value: { kind: 'broadcast', txid, channel, catUtxoAssets?, catUtxoReadInPart? } }`
  (`channel` is always `'mempool'`; `catUtxoAssets` on a transfer and an
  accept: every cat and ord inscription on the coin, which moved with it;
  `catUtxoReadInPart: true` only when the coin could not be read completely:
  there may have been more on it than `catUtxoAssets` lists)
- `{ ok: true, value: { kind: 'ask', ask: { catId, sellerUtxo, priceSats, paymentAddress } } }`
  (`cat21_create_ask` only, no broadcast)
- `{ ok: true, value: { kind: 'bid', catNumber, bidSats, catTxid, catVout, psbtBase64, catUtxoAssets } }`
  (`cat21_place_bid` only: the buyer-signed bid PSBT posted to the orderbook as a
  bid, no broadcast; the seller accepts and broadcasts it)
- `{ ok: false, value: { reason, detail?, ... } }` where `reason` is
  one of the `Cat21RpcDenyReason` union
  (`apps/extension/src/background/cat21/types.ts`): `intent-shape-invalid`,
  `intent-invariant-violated`, `agent-disabled`, `policy-denied`,
  `transport-not-trusted-for-autonomous`, `inbound-bid-mismatch`,
  `funding-selection-changed`, `asset-spend-not-permitted`,
  `cat-utxo-refused`, `coin-details-differ`, `result-unknown`,
  `broadcast-failed`. Structured
  fields ride on the denial: `funding` (a funding block: cause, recommended
  coin, every candidate), `fundingSelectionChanged` (the previewed funding
  coin is gone or no longer covers, with the fresh recommendation),
  `assetSpendNotPermitted` (the funding coin carries assets and the policy
  refuses, with the coin's named assets), `catUtxoRefused: { outpoint,
  reason, message, assets, runeNames, runeBalances, rareSats, moreRareSats,
  catIds, inscriptionIds, unknownCause }` (a transfer's coin holds something on another sat than the
  cat; a bid's coin carries a cat or inscription not named, misses a named
  one, or carries one away from its first sat; or runes, a rare sat, no cat,
  or content the indexes cannot place; nothing was signed), and `broadcastNotSent:
  { retryAfterSeconds }` on a `broadcast-failed` whose transaction never
  reached the node (calling again after those seconds is safe).
  `result-unknown` means the request is out and its answer did not come
  (the host or the background relay stopped waiting, or the bitcoin API's answer leaves open
  whether the node took the transaction): the wallet may still carry it
  out, so the agent checks the wallet's transactions before retrying.

`mode: 'autonomous'` is honored only when (a) the call arrived
over NMH, (b) the user has agent-mode enabled for the active
account, and (c) the agent-policy gate accepts the intent. Any
guard miss surfaces as a typed denial, never a silent downgrade
to manual.

Mutating actions can ALSO reach the wallet through the standard
`signPsbt` RPC on `window.Cat21Provider`: that's Path 1 (third-
party-wallet users go through `cat21.space`, which builds the PSBT
via ordpool-sdk and asks the wallet to sign it). The wallet itself
does not infer cat-shape from a generic signPsbt payload (HARD
RULE #6); cat21.space owns Path 1's UX.

## SDK-side surface that consumers build with

PSBT construction, broadcast orchestration, bid validation, and the
agent-mode policy gate all live in ordpool-sdk. The wallet signs what
the SDK delivers; dapps and bots integrate against the SDK directly.

| SDK module | Exports | Purpose |
|---|---|---|
| `src/cat21-mint/cat21.service.helper.ts` | `createTransaction`, `simulateMintTransaction` | Mint transaction with lockTime=21; the per-wallet input sequence (CAT-21 wallet → 0xfffffffd RBF-signaling, others → 0xfffffffe non-RBF) comes from `resolveCat21MintInputSequence` in `src/cat21-protocol/cat21-sequence.ts` |
| `src/cat21-bid/cat21-bid.helper.ts` (+ `cat21-bid.types.ts`) | `buildCat21BidPsbt`, `validateCat21BidPsbt`, `CAT21_BID_POSTAGE_SATS` (types) | ord-style buyer-initiated bid + seller-side validator (defence in depth) |
| `src/agent-mode/agent-policy.helper.ts` | `evaluateAgentPolicy`, types | Pure-functional autonomous-action gate (per-action cap, daily cap, fee ceiling, floor price, counterparty allowlist) |

See [ordpool-sdk README](https://github.com/ordpool-space/ordpool-sdk#readme)
for the per-module API examples and the layered security model that
governs which validation step belongs where.

## Layered security: the wallet is the last dumb step

CAT-21 safety is enforced **upstream** of the wallet. The five-step chain:

1. Agent / dapp DECLARES intent (e.g. `AgentActionContext { kind: 'cat21_place_bid', spendSats, counterparty }`)
2. `evaluateAgentPolicy(policy, action)` gates the declared intent
3. SDK builds the PSBT from the validated intent (`buildCat21BidPsbt`)
4. SDK consumer optionally re-validates the PSBT matches intent (`validateCat21BidPsbt`) before handing bytes to the wallet
5. Wallet shows Leather's standard signPsbt confirmation UI, user clicks, wallet signs

The wallet does NOT inspect PSBT bytes to figure out intent. By the time
bytes reach the wallet, the security gate is already closed upstream.
See `cat21-wallet/CLAUDE.md` HARD RULE #6 for the wallet-side framing.

What the wallet IS responsible for (NOT intent inference):

- Cat-bearing UTXO protection (BTC send never picks a UTXO holding a cat)
- nLockTime preservation through RBF (replacement carries original locktime verbatim, hard-assert)

## Versioning

`window.Cat21Provider.getProductInfo()` returns:

```ts
{
  version: string;
  name: 'CAT-21 wallet';
  meta: { tag: string; commit: string };
}
```

The provider object carries `isCat21: true` and (because CAT-21 wallet is
forked from Leather and reuses the Leather RPC contract for the Bitcoin
methods) also `isLeather: true`. SDKs should key off `isCat21` for
positive identification, not `isLeather`: `isLeather: true` would also
match real Leather, while `isCat21: true` would not.

## Verifying a CAT-21 wallet build

When ordpool-sdk wants to confirm a CAT-21 wallet build is the trusted CI
output rather than a side-loaded development copy:

```sh
gh attestation verify cat21-wallet-extension.zip \
  --repo ordpool-space/cat21-wallet
```

The trusted-build workflow in `.github/workflows/extension:trusted-build.yml`
produces the attestation. A pass means GitHub's OIDC identity signed a
provenance saying this exact byte sequence came out of this exact commit
in this exact repository on a GitHub-hosted runner.

## Workspace cross-reference

- ordpool-sdk integration code: `ordpool-sdk/` in the workspace
- CAT-21 wallet plan: `CAT21-WALLET-FORK-PLAN.md` in the workspace
- This file: lives in the wallet repo because the wallet owns the contract
