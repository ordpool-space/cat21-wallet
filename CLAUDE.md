# CLAUDE.md - cat21-wallet

Single source of truth for the CAT-21 wallet (a non-fork clone of Leather `leather-io/mono@a6460b4d`). Read before touching anything. HQ `/Work/ordpool/CLAUDE.md` owns cross-repo rules; where they overlap, the more restrictive wins.

---

## HARD RULE #1: every cat-touching tx we build carries nLockTime=21
<!-- long-rule: per-operation enforcement table is the load-bearing part -->
- Protocol-vs-convention split lives in HQ `CLAUDE.md` "`nLockTime=21` is PROTOCOL for a mint, CONVENTION everywhere else". Do not restate it here.
- Local enforcement:

| Operation | Rule | Where |
|---|---|---|
| mint / transfer / bid build | post-build assert: `lockTime=21` + sequence + `SIGHASH_ALL` on inputs | `ordpool-sdk/src/cat21-{mint,transfer,bid}/*.helper.ts` |
| input sequence, tx we build | `CAT21_WALLET_INPUT_SEQUENCE=0xfffffffd` (RBF on) | `ordpool-sdk/src/cat21-protocol/cat21-sequence.ts` |
| other-wallet MINT input | `CAT21_OTHER_WALLET_MINT_INPUT_SEQUENCE=0xfffffffe` (RBF off), mint-only via `resolveCat21MintInputSequence`. Transfers and bids signal RBF for every wallet. | same |
| RBF replace our tx | replacement keeps `lockTime=21`, assert | `apps/extension/src/app/features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts` |
| cat UTXO in BTC send | refused | `apps/extension/src/app/features/plain-send-coins/` |
| inbound bid accept | sign as-is, any lockTime; the popup shows the cat and the price, never the lockTime (no protocol vocabulary reaches the user); an inbound lockTime other than 21 costs the buyer the bonus mint, not the seller anything | `apps/extension/src/background/cat21/builders/accept-bid-validator.ts`, `cat21-rpc.service.ts → acceptBid` |

- Verify builder changes: change the SDK helper in ordpool-sdk, bump the wallet's SDK sha (HARD RULE #10), then `pnpm --filter @leather.io/extension test:unit` (runs the whole extension suite, `apps/extension/src/__architecture__/architecture.spec.ts` included).
Why: skipping 21 on a non-mint costs a bonus mint, not the cat (ordinal theory); only a mempool mint RBF that drops 21 loses the mint.

## HARD RULE #2: No spend auto-spends a coin that is not proven clean
- Applies to EVERY path that spends or signs wallet coins, present or future, own or inherited from upstream Leather. Examples, not a complete list: BTC send, send max, fee estimation, fee bump, dApp `sendTransfer`, dApp `signPsbt`, the cat actions. A new spend path is covered by default; an exception needs the maintainer's yes.
- Clean means the content scan (`classifyOutpoint`: full ord + cat21-ord) found no inscription, rune, rare sat or cat. Plain sends read their coins only from `app/features/plain-send-coins/`: payment-address coins that scanned clean. A taproot coin is never chosen for a plain send.
- Network with a configured index (mainnet, regtest): fail closed. A failed, unindexed or running scan holds the coin back, and the form names it before the CTA.
- Network without one (testnet, signet): sending stays possible behind a visible "can't be checked" notice before the CTA; no coin counts as clean. Configuring an index for a network switches it to fail closed.
- Cat actions fund from the payment address's `available` + `protected` through the SDK's `recommendFunding`, which names the assets (HQ "Never let a user spend an asset to the miners by accident").
- dApp `signPsbt`: the wallet does not block, because the site chose the inputs; the dialog names what sits on each input the wallet signs, or "Content unknown".
- apps/mobile is not released until it meets this rule (architecture.spec guard).

## HARD RULE #3: We do not auto-update from upstream Leather
- Upstream sync is manual, quarterly, maintainer-only. `upstream` remote = `https://github.com/leather-io/mono`; pull to review, never auto-apply.
- Every sync checks that the inscription stack is still present, because upstream Leather removes it (#2358).
Why: Dependabot is org-banned (HQ); auto-merging upstream is a supply-chain door.

## HARD RULE #4: axios stays in upstream code, new code uses fetch
- Upstream Leather code keeps axios. New code we write uses native `fetch` (HQ rule). Existing cat21 call sites on axios (`cat21-orderbook-client.ts`, `cat21-ord-api.client.ts`) move to `fetch` when touched.
Why: rewriting upstream Leather code to fetch creates merge conflicts with no gain; code we own follows the HQ rule. Supply-chain audit happens at the lockfile during quarterly sync.

## HARD RULE #5: Do not modify existing comments - except HACK markers
- Existing upstream comments (no HACK marker): leave exactly as written, punctuation and whitespace included.
- HACK markers (`/* HACK -- Cat21: <reason> */`): add / edit / remove freely; keep them honest about the current edit.
- New comment in a new file we own: write what you need.
- If a refactor forces changing a non-HACK upstream comment (rare), call it out in the commit message.

## HARD RULE #6: The browser surface is Leather; cat21_* is internal
- Browser (`window.Cat21Provider`): Leather-compatible RPCs only - `open, getInfo, supportedMethods, getAddresses, signPsbt, signMessage, sendTransfer`. The wallet has no swap: `openSwap` → `METHOD_NOT_FOUND`. Dapps do CAT-21 via `signPsbt` with PSBTs cat21.space built + validated. Stacks `stx_*` → `METHOD_NOT_FOUND`.
- The wallet does NOT expose `cat21_mint/transfer/create_ask/accept_bid/place_bid` to dapps.
- Internal `Cat21RpcService` (background) exposes the typed `cat21_*` actions, reached by two transports, never the browser:
  - Path 2 - popup UI over `chrome.runtime`.
  - Path 3 - MCP agent over the NMH Native-Messaging bridge.
- No PSBT-shape inference on `signPsbt` (Leather standard confirm + sign). Typed `cat21_*` carry the action kind in the method name; enforce invariants on the declared intent, not on constructed bytes.
- Not intent-guessing (conservative defaults): cat-UTXO protection (`utxos.service.ts`), nLockTime preservation through RBF (`use-btc-increase-fee.ts`).
Why: a second mutating browser surface is a Sisyphean defense for no UX gain; cat21.space owns the in-browser Cat21 UI.

## HARD RULE #7: Identity separation
- Full rule at HQ `/Work/ordpool/CLAUDE.md`. Local: git user `Hans Crypto` / `johannes@haushoppe.art`, SSH alias `github-ord-dev`, `gh` needs `GH_TOKEN=<hans-crypto PAT>` (never bare `gh`). Verify: `git config user.email`.

## HARD RULE #8: Process discipline - plan first, independent review
- Non-trivial change (> one-line fix):
  1. Spec commit first (test stubs + type signatures + interface sketches), maintainer signs off, then the implementation commit. If shapes can't model a problem, raise it; do not silently redesign.
  2. Independent review of every implementation commit: spawn a `general-purpose` agent with no session context, hand it `git diff HEAD~1..HEAD` + this file, ask which rules the diff violates; paste its output into the body of the next commit message.
  3. `__architecture__/architecture.spec.ts` is executable law; change it in the same commit as the rule it encodes.
  4. `.husky/cat21-architecture-guard.js` is the pre-commit gate; `--no-verify` needs written justification in the commit.
- Diff size is uncapped; a coherent feature lands as one reviewed commit. Fix a caught violation in the same commit, never "later".

## HARD RULE #9: The architecture spec is the contract
- `apps/extension/src/__architecture__/architecture.spec.ts` encodes these rules as Vitest checks: browser RPC registry = the seven Leather methods (no cat21_*); browser code must not name any cat21_* or import `Cat21RpcService`; increase-fee hook copies + asserts locktime; BTC balances fold `utxos.protected` into unspendable; every modified upstream file carries a `HACK -- Cat21` marker; this file keeps the headings `HARD RULE #1:` to `HARD RULE #10:` and the names `cat21_mint`, `cat21_transfer`, `cat21_create_ask`, `cat21_accept_bid` by literal string.
- Change a HARD RULE here → change its spec assertion in the same commit.

## HARD RULE #10: PSBT logic comes from ordpool-sdk, imported via `/core`
<!-- long-rule: SDK core API + port mapping contract -->
- Every CAT-21 PSBT is built by `ordpool-sdk`; the wallet keeps no copies. Import from `'ordpool-sdk/core'`, never bare `'ordpool-sdk'` (the architecture spec rejects bare imports; the bare entry adds the stateful service classes).
- mint / transfer / place_bid delegate select→fee→build→sign→broadcast to the core orchestrators (`executeMint`, `executeTransfer`, `createBid`) via injected ports. `accept_bid` stays keychain-based (validate via `validateCat21BidPsbt`, sign input 0, broadcast); do NOT route it through the core (the SDK's cat21wallet signer needs `window.Cat21Provider`, absent in the background).
- The core runs content-checked funding selection over whatever `ContentScanPort` reports; the wallet wires the four-class scan (`classifyOutpoint` → full ord + cat21-ord).
- The input adapter derives the input shape from `paymentPublicKey + paymentAddress` (legacy P2PKH via `nonWitnessUtxo`); `Cat21AccountContext` carries `paymentPublicKey` (hex).
- Bid / sell-accept PSBTs sign every input `SIGHASH_ALL`: once the seller signs, every byte is committed, so a public bid cannot be spliced (sniping-proof). See HQ "Bids and asks are public, share them anywhere".

| Core fn (`ordpool-sdk/core`) | Returns |
|---|---|
| `executeMint` | `{ txid, channel, feeSats }` |
| `executeTransfer` | `{ txid, channel, feeSats, catUtxoContent }` |
| `createBid` (= `cat21_place_bid`) | `CreateBidArtifact`, no broadcast |
| `acceptBid` | `{ txid, channel, catUtxoContent }`; the wallet's own accept path reads the seller's coin via `readCatUtxoForAccept` and checks a confirmation with `assertCatUtxoConsented` |
| `simulateMint/Inscribe(params,{utxos,scan})`, `simulateTransfer/CreateAsk(params,{utxos,scan,catUtxoContent})` | preview, no signing |

| Core port | Built from `Cat21RpcDeps` |
|---|---|
| `UtxosPort.spendableUtxos` | `spendableUtxos(addr)` (the `available` bucket) |
| `ContentScanPort.classify` | `classifyOutpoint(op)` (four-class: full ord + cat21-ord) |
| `CatUtxoContentPort.inspectCatUtxo` | `catUtxoContent` (`inspectCatUtxoViaOrd`: full ord + cat21-ord); a transfer moves everything on the cat's sat as one unit; anything on another sat, runes or unknown content leaves only with a person's confirmation in the popup's manual dialog (the SDK's `AssetConsentRequest`, `assetConsents: [{ token }]`), and is refused otherwise; ask (create-ask), bid (place-bid) and accept follow ord's `offer accept` (`readBidCatUtxo` / `readCatUtxoForAccept` with `expectedCatIds` and `expectedInscriptionIds`): every cat (by cat id) and ord inscription (by inscription id) on the coin is named, and a missing one, a name given twice, nothing on the coin or an item away from the coin's first sat is refused (`cat-utxo-refused`); an unnamed one, runes or unknown content (with its `unknownCause`) is refused too, except on the seller's accept in the popup's manual dialog, where the seller's confirmation lifts it. An agent (autonomous, or a request over the native host) never confirms: `assetConsents` is no intent field, and the service denies confirmations from any other transport or mode (`asset-consent-not-allowed`). The popup's own ask and bid forms name the chosen cat; the confirm route adds what the dialog showed on the coin (`withShownCoinNames`) |
| `SignPort.sign` | mode-aware: `signWithConfirmation` (manual) / `signSilently` (autonomous) |
| `BroadcastPort.broadcast` | `deps.broadcast(hex)`: the network's bitcoin API (`broadcastViaBitcoinApi`) |
| `BidCreateSignPort.signBuyerInputs` | `deps.signBidInputs` |

- SDK is SHA-pinned in `apps/extension/package.json` (`github:ordpool-space/ordpool-sdk#<sha>`), same as other consumers; `dist/` is not checked in (generated by the SDK `prepare` hook at install; needs `ignore-scripts=false`, set workspace-wide). `dist` is ESM (`dist/package.json` `{"type":"module"}`), Webpack consumes it via the `exports` map. Bump: edit sha → `pnpm install` → `typecheck` + `test:unit` → commit both `package.json` + `pnpm-lock.yaml`. Live iteration: `npm link` a pre-built SDK.
- Pin `@scure/btc-signer` to `1.6.0` EXACTLY, never a range: it is a peer of the SDK, so a range lets the package manager resolve a different version for the whole tree. Must match `@leather.io/bitcoin`; no override needed. See HQ "Pinning a sha pins neither what it runs against nor, sometimes, itself".
- New pure helper: add under `ordpool-sdk/src/`, re-export from `core.ts`, `npm run build`, bump the wallet sha. The stateful service classes (`WalletService`, `Cat21Service`, `Cat21ApiService`, `UtxoContentScanner`) stay out of `core.ts`; the subscribe-based orchestrators (`Cat21MintOrchestrator` and its siblings) are part of `/core`.

## HARD RULE #11: Default branch is `main`; commit often, no PR ceremony
- Default branch `main`. Small commits land directly; no feature branches, no PRs. Review via the RULE #8 agent, not GitHub threads.
- CI triggers on `main`. A `production` branch is cut from a tagged `main` when we ship to the Chrome Web Store.
- A long-lived risky refactor goes on `feat/<topic>` from `main` only when the maintainer asks for it; merge back `--no-ff`, or squash when intermediate steps carry no independent audit value.

## HARD RULE #12: Caps apply to BOTH modes, no override
- The per-account agent-policy caps gate (`evaluateAgentPolicyCaps`, run in `resolveSigningMode` before the manual/autonomous split) binds Path 2 and Path 3. To raise a cap, change the policy value; there is no bypass.
- `enabled: false` gates only silent-sign, never the caps; a configured cap is absolute. No policy = no caps configured (autonomous still blocked by `agentMode.enabled`).
- `cat21_accept_bid` intent mismatch (decoded fields disagree with `expectedCatId/expectedPriceSats/expectedSellerUtxo`) is a hard error in both modes.

---

## What this repo is - scope

Bitcoin-L1-only browser-extension wallet serving three paths for mint / transfer / create-ask / accept-bid / place-bid:

- **Path 1** - third-party-wallet users reach the wallet only as `signPsbt`; cat21.space built + validated the PSBT. Upstream-Leather behaviour.
- **Path 2** - cat21-wallet manual mode: typed `cat21_*` via popup UI, cat21-themed confirm dialog, click before signing. The path the maintainer uses for deals worth human attention.
- **Path 3** - cat21-wallet YOLO / agent mode (the orderbook): an MCP bot over the NMH bridge invokes the same `cat21_*`; when transport is NMH + agent-mode enabled + policy allows, sign silently. Any guard failure = typed rejection, never a silent downgrade. `mode:'autonomous'` must be explicit. The MCP host process an agent starts reaches the extension over the wallet socket of the host process Chrome starts (`tools/src/mcp-host/README.md`); the read tools answer in the service worker (`make-read-only-probe-wires.ts`).

Across all paths: display cats from cat21-ord, refuse to spend cat UTXOs (RULE #2), set `nLockTime=21` (RULE #1).

The MCP host (`tools/src/mcp-host/`) exposes the five mutating actions (`cat21_accept_bid` takes a bid from the orderbook, resolved to its PSBT, or a pasted bid PSBT; both run the same accept) plus read-only probes `wallet_status`, `list_cats`, `fee_rates`, `orderbook_asks`, `orderbook_bids`, `cat21_ord_status`. One `Cat21RpcService` handler, two internal transports; the browser is never one.

### What stays in ordpool-sdk vs the wallet
- SDK: mint / bid / sell-accept PSBT construction, bid validation, broadcast reading (`broadcastVia`), agent-policy gate. Three consumers share it (cat21.space, wallet manual, wallet autonomous); duplication is rejected on sight.
- Wallet must NOT contain: in-extension cat21 forms for third-party users (Path 1 UX is cat21.space), a `signPsbt`-shape classifier (RULE #6), duplicate PSBT builders, duplicate agent-policy logic.

---

## Cat21 RPC architecture (Path 2 + Path 3)

Pinned; any change needs a new HARD RULE.

| Method | Intent |
|---|---|
| `cat21_mint` | `{ recipient, feeRate, tip?, mode? }` |
| `cat21_transfer` | `{ catId, recipient, feeRate, mode? }` |
| `cat21_create_ask` | `{ catId, priceSats, paymentAddress, expectedCatIds, expectedInscriptionIds, mode? }` |
| `cat21_accept_bid` | pasted form `{ bidPsbt, expectedCatId, expectedPriceSats, expectedSellerUtxo, expectedCatIds, expectedInscriptionIds, mode? }`; orderbook form over MCP `{ catId, bidSats, expectedCatIds, expectedInscriptionIds, bidId?, mode? }`, resolved to the pasted form (`accept-bid-resolver.ts`) |
| `cat21_place_bid` | `{ catId, catNumber, bidSats, sellerPaymentAddress, feeRate, expectedCatIds, expectedInscriptionIds, mode? }` |

- A cat id (`catId`, `expectedCatId`, `expectedCatIds`) is the cat's mint txid, 64 hex characters: one transaction mints one cat, and a cat is not an inscription. cat21-ord keys a cat `<txid>i0`; the extension converts only in `src/shared/cat21/cat21-ord-cats.ts`. `expectedInscriptionIds` names the real ord inscriptions on the coin; a lockTime-21 reveal is in both lists.

- Naming: `cat21_<verb>`, snake_case. `mode` defaults `'manual'`; `'autonomous'` honoured only when all mode-resolution guards pass.
- Pipeline (every method): parse+validate intent → enforce invariants → resolve what the policy checks and the intent lacks (transfer: the cat UTXO value; accept: the validated bid's `buyerAddresses`; place_bid: the seller's cat UTXO) → resolve mode (declared + transport + `policy.enabled` + `policy.evaluate`) → build via SDK → post-build assert → sign (manual = confirm dialog; autonomous = silent) → broadcast (the network's bitcoin API, nothing else) → `{ txid }`.
- Pinned decisions: agent mode is off for an account until it saves a policy in the agent-policy wizard (Settings), whose form starts with agent mode enabled; policy stored per-account (Redux, persisted in plain JSON in `chrome.storage.local` with the rest of the wallet state, not encrypted) with fields `maxSpendPerActionSats`, `dailyCapSats`, `maxFeeRateSatPerVbyte`, `floorPriceSatsPerCat`, `allowedCounterparties`, `enabled`; NMH single-tenant (one binary, one `allowed_origins` = our extension id); manual confirm is cat21-themed (cat SVG via mooncat-parser, rarity badge, truncated counterparty + copy, plain headline).
- Counterparty allowlist: every address an action pays must be listed, except the signing account's own payment and ordinals addresses (`getOwnAddresses` in `agent-policy-deps.ts`). A mint counts its recipient and a paying tip, a transfer its recipient, an ask (create-ask) its payment address, an accept the buyers the SDK's validated bid names (`buyerAddresses`), a bid the seller's payment address and the address the cat sits at (`createBidCounterparties`). Bids check the counterparty in both modes; an accept whose buyers are not resolved lists none and is denied (fail closed). The policy screen says what it checks.
- Endpoints: cat indexer `https://ord.cat21.space`; funding-coin content scan `https://ord.ordpool.space`; the bitcoin API (REST and broadcast), the BTC price and the mainnet fee rates `https://api.ordpool.space` (`/api`, `/api/v1/prices`, `/api/v1/fees/precise`) on mainnet, the public `https://mempool.space` test APIs (bitcoin API and fee rates) on testnet3, testnet4 and signet, the transaction monitor's WebSocket included; UTXOs, history and market data `https://api.leather.io`. Our own infra is preferred, so moving the Leather-hosted parts to `api.ordpool.space` is the direction. Any new outbound endpoint is a HARD-RULE question; every endpoint is listed in `PRIVACY-POLICY.md`.

### Layout
```
apps/extension/src/background/cat21/
  cat21-rpc.service.ts        ← orchestrates the pipeline (intent invariants: the SDK gate `validateCat21Operation`)
  builders/                   ← accept-bid validator, ask builder
  mode-resolver.ts            ← the security boundary
  agent-policy-deps.ts        ← Redux slice → SDK caps gate
  popup-bridge.ts / nmh-popup-relay.ts / cat21-result-bus.ts
  nmh-read-only-probes.ts / attach-native-host-to-popup-relay.ts
  background-agent-call.ts    ← an autonomous call in the service worker, no window
  accept-bid-resolver.ts      ← cat21_accept_bid → the accept_bid intent of the matching orderbook bid
  key-access.ts / background-signer.ts / spend-ledger.ts   ← keys per call, the signer's checks, the one daily-limit ledger
  manual-spend-booking.ts     ← the popup's bookings into that ledger
  cat21-dispatcher.ts / wire-cat21-dispatcher.ts   ← background entry for the typed cat21_* requests
apps/extension/src/app/pages/cat21-confirm/
  cat21-confirm-route.tsx     ← container; intent from URL (Path 3) or location.state (Path 2)
  use-cat21-rpc-deps.ts       ← wires all Cat21RpcDeps to keychain + cat21-ord + mempool
apps/extension/src/app/store/agent-policy/                           ← per-account policy (Redux)
apps/extension/src/app/pages/cat21-agent-policy-wizard/              ← policy wizard (Settings)
```

Path-3 round trip: agent → MCP-mode `tools/src/mcp-host/host.ts` → wallet socket → NMH-mode host → NMH stdio → background `attachNativeHostToPopupRelay` → read-only probes reply inline; an autonomous cat21_* runs in the service worker with no window (`runAutonomousCat21Call`: shape, unlocked, stored policy with agent mode on, then `Cat21RpcService` with the background signer, which books in the spend ledger before it signs) → port reply; a manual cat21_* stashes the intent → opens the popup `?cat21RequestId=<id>` → the person confirms → sign + broadcast → `postCat21Result` → port reply → clear storage. The MCP-mode host forwards each call over the wallet socket to the NMH-mode host; the extension's `hello` (protocol version, network) connects it. Both modes book the daily limits in one spend ledger in the service worker (`spend-ledger.ts`); the popup books through `manual-spend-booking.ts`.

---

## Repo layout (Turborepo, `@leather.io/*`)
```
apps/extension/   ← ships     apps/mobile/ ← bonus target     apps/web/ ← NOT shipped
packages/bitcoin     ← Leather PSBT and address helpers; CAT-21 PSBTs come from ordpool-sdk
packages/models      ← Cat21Asset
packages/services    ← cat21-ord client (Cat21OrdApiClient), Cat21AssetService
packages/provider    ← window.Cat21Provider + WBIP004
packages/utils, features, ui, rpc, query, state
tools/src/mcp-host/  ← the NMH bridge binary
```
Files to know: `SECURITY-REVIEW.md` (the security invariants and where each is enforced), `PRIVACY-POLICY.md`, `INTEGRATION-ORDPOOL-SDK.md`, `docs/pending/CHROME-WEB-STORE-LISTING.md`, `/Work/ordpool/CAT21-WALLET-FORK-PLAN.md` (ADR history).

## Development workflow
```sh
pnpm i && pnpm build       # Node 22+ (.nvmrc), pnpm pinned via packageManager
pnpm dev                   # load apps/extension/dist as unpacked; dev id nbooeiaddbkoiekkahgekialhahgpboe, key .keys/cat21-wallet-dev.pem (gitignored)
```
Verify before commit: `pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm knip`, `pnpm --filter @leather.io/extension lint:unused-exports`. Per-package: `pnpm --filter @leather.io/{pkg} {typecheck|test:unit}`.
- `@tanstack/query/exhaustive-deps` and `no-duplicate-imports` fire only in the turbo `repo:code-checks` lint, not the filtered `pnpm --filter … lint`. Clear `.eslintcache` before trusting a local lint pass.
- Commits: Conventional Commits, imperative. A body only for what HARD RULES #5 and #8 require (the review output, a changed upstream comment, a `--no-verify` reason) or what the maintainer asks for. HACK markers `/* HACK -- Cat21: <reason> */`; never delete upstream code you change but keep; comment it out with a marker.

## CI and trusted builds
- Active safety net: `extension:code-checks`, `extension:pr-build`, `extension:cat21-e2e` (the real extension on a mainnet test account; every non-local request is answered from captured fixtures in `tests/fixtures/live-net/` or blocked, and a test fails on any live or unstubbed request, see `tests/fixtures/live-net-stubs.ts`), `extension:cat21-chain-e2e` (real regtest + backend), `extension:cat21-dupes` (jscpd duplicate check over the cat21 code), `repo:code-checks`, `repo:all-checks-pass`, `repo:workflow-checks`, `check-locktime-framing` (greps banned nLockTime framing, sibling of cat21-indexer + ordpool-sdk), `repo:check-banned-hosts` (no tracked file names Leather's mempool instance, `scripts/check-banned-hosts.sh` with its selftest), `repo:check-mempool-space` (the family guard `scripts/check-mempool-space.sh`, copied verbatim from HQ: every line naming mempool's host needs an entry in `scripts/mempool-space-allowlist.txt`).
- Tag-gated trusted build: `.github/workflows/extension:trusted-build.yml` (GitHub-hosted only, sha-pinned actions, `--frozen-lockfile`, sigstore attestation via `actions/attest-build-provenance`, sha-pinned to v1.3.3). Verify a zip: `gh attestation verify cat21-wallet-extension.zip --repo ordpool-space/cat21-wallet`.
- Disabled (`workflow_dispatch` only, or `disabled_manually`): `extension:publish-extensions.yml`, `web:deploy.yml`, `extension:integration-tests.yml` (needs `EXTENSION_INTEGRATION_TEST_MNEMONIC`), `mobile:code-checks.yml`, `mobile:deploy-production.yml`, `mobile:lingui-checks.yml`, `packages:release-please.yml`, `packages:sanity-studio.yml`, `repo:claude-code-review.yml`, `web:check-security-headers.yml`, `web:integration-tests.yml`, `web:staging-build.yml`. Add any new workflow to one of these buckets and update this section.

## RPC surface + window providers
- `window.Cat21Provider` always present (`isCat21:true`, `isLeather:true`, `getProductInfo().name==='CAT-21 wallet'`). `window.LeatherProvider` only while real Leather is absent: the slot is configurable, so Leather's own inpage script takes it in either injection order; `window.btc_providers` lists this wallet as "CAT-21 wallet" only. Contract: `INTEGRATION-ORDPOOL-SDK.md`.
- Handled RPCs: the seven in HARD RULE #6 (`open, getInfo, supportedMethods, getAddresses, signPsbt, signMessage, sendTransfer`), named by both the handler registry (`rpc-message-handler.ts`) and the WBIP004 entry's `methods` (`add-leather-to-providers.ts`). The `supportedMethods` answer (`rpc-methods/supported-methods.ts`) lists only the five action methods (`open, getAddresses, signMessage, sendTransfer, signPsbt`), not `getInfo` and `supportedMethods` themselves. `openSwap` and `stx_*` → `METHOD_NOT_FOUND`. Deliberate deviations from WBIP: `INTEGRATION-ORDPOOL-SDK.md`.

## Mappings of foreign sources of truth
These mappings are binding. Code follows them. Deviations and changes only with the maintainer's explicit yes. Read the mapping before any change in its area.

| Mapping | Area |
|---|---|
| [`docs/cat21-wallet-protocols-mapping.md`](docs/cat21-wallet-protocols-mapping.md) | WBIP provider discovery and request API, Leather RPC handlers, MCP host, Native Messaging bridge, hosts against `PRIVACY-POLICY.md`, repo documents against the code |
| [`docs/core-policy-mapping.md`](docs/core-policy-mapping.md) | Bitcoin Core relay and fee rules: plain BTC send, fee rates, fee bump (RBF) |
| [`docs/ord-json-api-mapping.md`](docs/ord-json-api-mapping.md) | cat21-ord's JSON API as the wallet's cat21-ord client reads it |

- The same rows live as a typed code table in `apps/extension/src/__mapping__/cat21-wallet-mapping.ts`; `mapping-doc-sync.spec.ts` there fails when a doc row and the table differ in id, value, status or ref. Change both in the same commit.

## Network surfaces
Prefer our infra; Leather public endpoints will not tolerate us long-term. `host_permissions` narrowed by `generate-manifest.js`. HQ `CLAUDE.md` "No mainnet dependency on mempool.space" bans Leather's mempool instance on every network. The bitcoin API, the transaction monitor's WebSocket included, is `api.ordpool.space` on mainnet and the public mempool.space paths on the test networks.

No endpoint is configurable in the wallet; each is a constant. The wallet config is bundled (`fetchLeatherConfig` returns the bundled `cat21WalletConfig`); Leather's remote config on GitHub is never fetched, so no third party can switch features or push messages into the wallet.

| Host | Why |
|---|---|
| `https://ord.cat21.space` | cat21-ord; sole cat authority |
| `https://ord.ordpool.space` | full ord: funding-coin content scan (inscriptions, runes, rare sats), rune etching links |
| `https://backend2.cat21.space` | CAT-21 Orderbook: asks and bids |
| `https://mempool.space` | the bitcoin API (REST, broadcast, and the transaction monitor's WebSocket) and the precise fee rates of testnet3, testnet4 and signet |
| `https://api.leather.io` | UTXOs and history per account descriptor (mainnet, testnet), market data |
| `https://api.ordpool.space` | the mainnet bitcoin API (`/api`: REST, broadcast, and the transaction monitor's WebSocket `/api/v1/ws`); BTC price (`/api/v1/prices`) for sends, fees and the cat21 dialogs; no price vendor (Coingecko, Binance) is asked; and the precise mainnet fee rates (`/api/v1/fees/precise`) |
| `ord.io`, `ordinals.com` | in `host_permissions`; no current code path fetches from them |

Stacks is off: `apps/extension/src/shared/stacks-switched-off.ts` refuses every `fetch` and `XMLHttpRequest` to `hiro.so`, `bnsv2.com`, `gamma.io` and `sanity.io` (subdomains included) in the popup and the service worker (installed by each entry's first import), and the Stacks callers and surfaces of the rendered screens (account addresses, account names, activity, learn sections including the sBTC and Stacking cards, Leather's promo cards on Home, restore, home tokens, Receive, empty collectibles, the error support link) are switched off at their source (`HACK -- Cat21: Stacks off in cat21-wallet`, the surfaces gated on `stacksSwitchedOff`). The guard does not see image loads or navigations, which is why the links are gated. The e2e fixture fails a test whose pages or service worker hit the guard; the "Stacks off" block in `architecture.spec.ts` pins each switch.

`host_permissions` does not cap the network: the production CSP is `connect-src *`, so a host missing from the list is still reachable wherever its CORS allows. Check the code, not the manifest, before claiming a host is not contacted.

## Reviving / hiding an upstream file
- Revive: `git checkout a6460b4d -- <file>`, re-add HACK markers (why hid + why un-hid), `pnpm --filter @leather.io/<pkg> build`, typecheck the consumer.
- Hide: never delete; `/* HACK -- Cat21: ... */`, update routes/exports/DI to skip the symbol, re-run verification.
- Remove: a feature the maintainer removes (swap; next Stacks/SIP-10, DeFi, multisig, notifications from Leather) is deleted, not commented out: its files, the orphans knip and ts-unused-exports then report, and its dependencies. Tests of it go only with the maintainer's yes. Why: deleted code needs no maintenance through upstream merges (maintainer, 2026-12-09).

## Code style (inherited from Leather; HQ workspace rules also apply)
- No enums. `interface` for object shapes; props named `ComponentNameProps`, destructured in the signature.
- `function` declarations for top-level fns + components; arrow only for callbacks.
- No `as` casts, no `!` non-null assertions, no `any` (HQ "No non-null `!` to silence the type-checker"): use guards, type guards, or `unknown` + narrowing. Discriminated unions over `?:`-fields callers must `!`-through.
- Prefer Remeda for typed/non-trivial transforms; native for trivial. Prefer `const`; named constants over magic values. No nested ternaries. Object method shorthand.
- camelCase file-level constants; SCREAMING_SNAKE_CASE in `constants` packages. Kebab-case filenames (convention-named configs exempt, e.g. `babel.config.cjs`, `tsconfig.json`); platform suffixes `.web.tsx/.native.tsx/.shared.ts`; `*.spec.ts(x)` co-located; no `index.ts(x)` except barrels / router.

## Error handling
- `throw` only for genuinely invalid states (wrong keychain type, missing config). Expected failures return `null` / `undefined` / typed results.
- Never throw in render / reducers / selectors; use error boundaries or fallback UI.

## Circular dependencies
- Never import a package's own barrel (`index.ts`) from its sub-modules. Keep `initialState` in write/slice files; never import `store/index.ts` inside a slice. Anti-pattern: slice → utils → store → slice.

## Security (cat-specific rules at top)
- Sanitize external HTML (cat content, collectible descriptions) before render. Validate cat21-ord + untrusted responses with Zod `.passthrough()`. Never expose keys/seeds/mnemonics in errors or logs.

## Tooling
Turborepo + pnpm. Vitest (unit/integration). Playwright (extension E2E); avoid `force:true`; never nest interactive elements.
