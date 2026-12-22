# CAT-21 wallet — Privacy Policy

Effective: 2026-12-19

CAT-21 wallet is a Bitcoin-L1 browser-extension wallet for active CAT-21
cat trading. It is a fork of [Leather](https://github.com/leather-io/mono)
and follows the same minimum-data posture. This document is the canonical
statement of what data the extension touches, where it goes, and what it
does **not** do.

## Data CAT-21 wallet stores locally

All wallet data lives inside the Chrome extension's local storage on
your machine. Your seed phrase, private keys and your accounts'
extended-public-key descriptors never leave it. Your addresses and the
transactions you sign are sent to the services listed in the next
section, for the purposes given there.

Stored locally:

- Your **encrypted seed phrase**. Encryption uses a password only you
  know. The unencrypted seed is never persisted.
- Your **derived addresses** (taproot, native segwit).
- Cached **cat21-ord query responses** (cat metadata, the cats at an
  address). Cached for performance; refreshed automatically.
- Your **agent-mode policy** (per-action cap, daily cap, fee-rate
  ceiling, floor price, counterparty allowlist).

## Data CAT-21 wallet sends to remote services

In normal use CAT-21 wallet contacts the services below. Every request
also reveals your IP address and the time of the request to the service
that receives it, so a service can link the addresses one IP address asks
for within a short time.

| Service                                                                                   | What it receives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Why                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **cat21-ord** (`https://ord.cat21.space`, run by the CAT-21 project)                      | Your bitcoin addresses, UTXO outpoints and cat ids, in plain GET requests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Look up which cats you own and which of your coins, at any address of the account, carry a cat                                                                                                                                                                                                                                                                                                                                  |
| **ord** (`https://ord.ordpool.space`, run by the CAT-21 project)                          | The outpoints of the coins that would pay for an action, and, when the payment address does not cover a mint, transfer or bid, also those of your coins at other addresses of the account; for a transfer, a sale or a purchase, the outpoint of the cat's coin and the ids of the cats and inscriptions on it; and the names of runes shown in a funding notice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Check a funding coin for inscriptions, runes and rare sats before it is spent; say how much of the money at your other addresses you could send to the payment address; check that a cat's coin carries nothing besides what sits on the cat's sat before it is transferred, and exactly the cats and inscriptions a bid names before it is sold or bought; link a rune to its etching transaction                              |
| **ordpool API** (`https://api.ordpool.space`, run by the CAT-21 project)                  | A request for the current bitcoin price (`/api/v1/prices`), for the bitcoin price 24 hours ago (`/api/v1/historical-price`) and, on mainnet, for the current fee rates (`/api/v1/fees/precise`), which carry no account data and no identifier; on mainnet also the native-segwit and Taproot address of each account, which the wallet's notifications track over a WebSocket (`/api/v1/ws`) while notifications are on, signed transactions you broadcast and transaction lookups: each derived address of your accounts, one per request (`/api/address/<address>/txs` and `/api/address/<address>/utxo`), including unused ones up to the gap limit of 20 per chain, for balances, coins and activity, and, when you raise a fee, which transactions spend the one you replace, and, when an agent acts or asks for the wallet's status (`wallet_status`) and an earlier transaction may have spent one of your coins, whether that coin is spent (`/api/txs/outspends`), and, when a wallet is created or restored, the native-segwit and Taproot address of each account it checks; all pass through Cloudflare | The one bitcoin price the wallet shows: the US-dollar value of balances, fees and amounts, and bitcoin's 24-hour change; the fee rates the wallet offers on mainnet; on mainnet the wallet's bitcoin API: read your balances, coins and transaction history, broadcast your transactions, show transaction status and your activity, find which accounts of the seed were used, notify you when a transaction of yours confirms |
| **CAT-21 Orderbook** (`https://backend2.cat21.space`, run by the CAT-21 project)          | When you list a cat or place a bid: the cat's outpoint, the price, your payment and ordinals addresses, the signed bid, and a sign-in token that proves you control your ordinals address. When an agent asks for the open bids on your cats (`orderbook_bids`): the outpoint of each coin that carries one of your cats, in plain GET requests; when it asks for asks (`orderbook_asks`): only the page number                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Publish your asks and bids; show an agent the cats for sale and the bids on your cats                                                                                                                                                                                                                                                                                                                                           |
| **mempool.space** (`https://mempool.space`, its public test-network APIs, run by mempool) | On testnet3, testnet4 and signet: a request for the current fee rates (`/api/v1/fees/precise`), which carries nothing about you, and the requests listed for the ordpool API's bitcoin API                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | The fee rates the wallet offers on the test networks; on the test networks the wallet's bitcoin API                                                                                                                                                                                                                                                                                                                             |

Features inherited from Leather that CAT-21 wallet does not change (for
example buying bitcoin through Onramper) contact their own providers when
they run.

Stacks is switched off. The wallet makes no request to Hiro (`hiro.so`),
the BNS name service (`bnsv2.com`), Gamma (`gamma.io`) or Leather's content
service Sanity (`sanity.io`), and shows no Stacks balance, swap or link to
them. Leather's API (`api.leather.io`) is switched off the same way: the
wallet derives its addresses itself and sends no account descriptor and
no client identifier anywhere. A request to one of these hosts that any
part of the wallet's code would make is refused before it is sent.

The service endpoints are fixed in the wallet; there is no setting to
point the wallet at your own instance of any of them.

## What CAT-21 wallet does NOT do

- **No analytics.** No Mixpanel, no Segment, no Google Analytics. No
  click tracking, no error-reporting beacon. The audit of Xverse
  documented in the workspace headquarter informed this position.
- **No third-party scripts.** The extension's CSP (Content-Security-
  Policy) is set to `script-src 'self' 'wasm-unsafe-eval'` so no remote
  JavaScript can execute inside the wallet.
- **No telemetry on agent-mode actions.** Autonomous trades are visible
  only to you, the on-chain network and, for asks and bids, the
  CAT-21 Orderbook.
- **No marketing emails.** We have no way to reach you.

## No remote configuration

The wallet's settings are built into it. It fetches no configuration
file, so no third party can switch a feature such as bitcoin sending off
or show a message or a promotion in the wallet.

## Native Messaging Host / MCP integration

If you install the CAT-21 wallet MCP host
(`tools/src/mcp-host/`), the host runs as a local binary on your
machine. It bridges:

- the Chrome extension (over Chrome's Native Messaging stdio), and
- an MCP client like Claude Desktop or Cursor (over MCP JSON-RPC stdio).

The MCP host runs locally. It does not contact any remote service. It
is sandboxed at the Chrome layer by `allowed_origins` pinned to your
specific CAT-21 wallet extension ID. An MCP client connecting to the
host can invoke both the read-only probes (`list_cats`, `wallet_status`,
`cat21_ord_status`) and the mutating cat actions (`cat21_mint`,
`cat21_transfer`, `cat21_create_ask`, `cat21_accept_bid`,
`cat21_place_bid`). A mutating action signs and broadcasts only after you
approve it in the wallet's confirmation popup, or silently within the
per-account policy limits you configure when autonomous agent mode is
enabled; it can never act while the wallet is locked.

## Data sharing

Apart from what the services listed above receive and what you approve
for a site, no data leaves your machine. Your wallet itself lives only on your machine.

A site you connect (an approved `getAddresses` request) receives the
native-segwit and Taproot address of your current account with their
public keys and derivation paths, and the account's Stacks address and
public key where it has one. No connection request gives a site your
extended public key, so a site cannot derive the account's other
addresses or follow their history. A request you approve to sign returns
its signature or signed transaction to the site. Account avatars and the
icons of requesting sites are drawn in the wallet and fetched from no service.

## Open source

The CAT-21 wallet source is public at
`https://github.com/ordpool-space/cat21-wallet`. Every line of the
extension, the PSBT builders, the agent policy, and the MCP host is
inspectable. The security review at
[`SECURITY-REVIEW.md`](./SECURITY-REVIEW.md) walks the safety
invariants with file:line citations.

## Changes

If this policy materially changes, the change will be a commit in this
repository with a clearly-labeled commit message. Material changes
include: new remote services contacted, new data persisted, change to
the "no analytics" stance.

## Contact

Questions, concerns, security disclosures: open an issue at
`https://github.com/ordpool-space/cat21-wallet/issues`. For private
security disclosure, use GitHub's security advisory feature on that
repo so the issue is visible only to the maintainer.
