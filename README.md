# CAT-21 wallet

> Hot wallet for active CAT-21 cat trading. Bitcoin L1 mainnet only.

CAT-21 wallet is a fork of [Leather](https://github.com/leather-io/mono) that has been hidden-down to BTC L1 only and rebranded around the CAT-21 protocol. It mints cats, accepts ord-style buyer-initiated offers in both directions, and exposes an MCP server so AI agents can autonomously trade cats within user-configured policy.

This is a hot wallet, not a vault. Valuable cats stay in your existing wallet (Xverse, hardware wallet, multisig). Transfer cats into CAT-21 wallet when you want to trade them; transfer them back to cold storage when you are done.

## Lineage

CAT-21 wallet is a non-fork clone of [`leather-io/mono`](https://github.com/leather-io/mono) at `a6460b4d` (the parent of [PR #2358](https://github.com/leather-io/mono/pull/2358), the last upstream commit where the inscription stack was alive). Upstream sync is via the `upstream` remote on a quarterly cadence. Original Leather commits retain their original authors; the rebranding and CAT-21 additions are authored under hans-crypto.

The plan that drives this fork lives in the workspace at [`CAT21-WALLET-FORK-PLAN.md`](https://github.com/ordpool-space/headquarter). See ADR-14 for the repo setup that keeps this repo independent of upstream Leather on GitHub's fork graph.

## Installation

There is no release to download right now. We are developing the wallet and keep making it better; until a release is out, build it from source as described below. If you still use an older release or an older build of your own, please do not sign transactions for websites with it.

## Build from source (developers)

1. `pnpm i` at the workspace root.
2. `pnpm build` inside `apps/extension`.
3. Load it into Chrome: open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick the folder `apps/extension/dist`.

See `CLAUDE.md` for the upstream Leather developer guide; the workflow conventions (Conventional Commits, verification pipeline, Code style) apply to this fork as well per ADR-11.

## Safety surface

- [`SECURITY-REVIEW.md`](./SECURITY-REVIEW.md) — Phase 7 audit walking each
  invariant (nLockTime=21 scope, sequence guards, SIGHASH_ALL coverage,
  agent-policy unbypassability, NMH origin pinning) with file:line citations.
- [`PRIVACY-POLICY.md`](./PRIVACY-POLICY.md) — what data the wallet stores,
  what it sends, and what it does not do.
- [`docs/pending/CHROME-WEB-STORE-LISTING.md`](./docs/pending/CHROME-WEB-STORE-LISTING.md) — store
  listing copy + permissions justification.

## Components and where they live

| Component | Path | What it does |
|---|---|---|
| My cats | `apps/extension/src/app/pages/cat21-list/cat21-list.tsx` | Lists the cats at both addresses of the active account from cat21-ord, on the page "My cats" and in the tab of the home screen |
| cat21-ord client | `packages/services/src/infrastructure/api/cat21-ord/` | Zod-validated HTTP client for /cat, /address, /output, /status |
| Cat-bearing UTXO protection | `packages/services/src/utxos/utxos.service.ts` | Per-output cat21-ord probe routes cat-holding UTXOs into the `protected` bucket so the BTC send flow cannot pick them |
| nLockTime preservation through RBF | `apps/extension/src/app/features/dialogs/transaction-action-dialog/hooks/use-btc-increase-fee.ts` | When the user replaces a tx via increase-fee, the original locktime is copied verbatim; hard assert refuses to sign if it diverges |
| Polite window providers | `packages/provider/src/index.ts` + `add-leather-to-providers.ts` | `window.Cat21Provider` always; `window.LeatherProvider` only when real Leather is not installed |
| MCP host (NMH bridge) | `tools/src/mcp-host/` | Over Chrome NMH: the read-only probes (wallet_status, list_cats, fee_rates, orderbook_asks, orderbook_bids, cat21_ord_status) and the five mutating actions (cat21_mint, cat21_transfer, cat21_create_ask, cat21_accept_bid, cat21_place_bid), each waiting for approval in the wallet unless agent mode signs it within the policy |

PSBT construction, broadcast orchestration, offer validation, and the
agent-mode policy gate live in
[`ordpool-sdk`](https://github.com/ordpool-space/ordpool-sdk). The
wallet signs what the SDK delivers.

See `INTEGRATION-ORDPOOL-SDK.md` for the contract dapps and the SDK
code against, including the layered-security model that defines which
validation step belongs where.

## License

[MIT](LICENSE). Original Leather code is © Leather Wallet LLC; CAT-21 specific additions are © ordpool-space contributors. All under MIT.
