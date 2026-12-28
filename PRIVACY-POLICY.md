# CAT-21 wallet — Privacy Policy

Effective: 2026-12-23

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
- The **date and time** each wallet was created or restored on this computer.
- The **answers of cat21-ord** about your cats and your addresses,
  refreshed automatically.
- Your **agent-mode settings** per account: whether it is on, the actions
  it may take, the limits per action and per day, the highest fee rate,
  the lowest price, and the addresses it may deal with.
- What the agent mode **spent per day**, for the daily limit, under a short
  fingerprint of the wallet and without addresses. This stays when you remove
  the wallet, so that removing and restoring it does not reset the limit. It is
  deleted when you remove the extension.
  If this record is damaged, the day on which that was found is kept with it.
- The **sites you connected**, the account each of them sees, and when it
  last connected.
- Your **settings**, such as the theme, the notifications, the chosen
  network, the tokens you show or hide, the messages you dismissed, the
  name of your wallet and how many accounts it has.
- After you restore a wallet, a note that the **search for its accounts** is not
  finished, until it is.

To open faster, the wallet also keeps your balances, coins and
transactions, prices and fee rates, the public keys of your accounts, your
sign-in at the orderbook (up to one hour) and a technical log. These are not encrypted.
Someone who can read this browser's files could see them, but could not
spend your bitcoin with them.

Kept in memory only and gone when you close the browser: the key that
unlocks your seed, open requests of sites and agents, with the id of
the transaction that comes of a request and, for a site, the server it
is sent to, answers a site has not picked up yet, that agent mode is
off, when this could not be stored, and a send form you have not
finished. The same goes for these notes about your transactions:

- the newest transactions the wallet sent or may have sent for you, as
  signed transactions, so that you can raise their fee. The last one
  nobody knows the outcome of can be kept once more, so that you can
  send it again. That copy is deleted when you lock the wallet, if not
  before
- for each transaction the wallet sends: its id, its coins and its lock
  time, when it was last sent or when its outcome became known, from
  which wallet and account, to whom, how much, over which network and
  server, which earlier ones it replaces or you knew of, whether Home
  still shows it, and what became of it. Once that is noted, the
  recipients and the amounts are deleted from this note. The signed
  transaction still contains them
- the coins your transactions used, also ones you only signed for in a
  bid or for a site, with the ids and times of those transactions and
  what became of them, the account, the network and the server, and
  what the network last said about each coin, so that no coin is spent
  twice

When you remove the wallet or put another one in its place, the signed
transactions and the notes of the transactions the wallet sent go with
it. If something of them is left, because the browser did not delete it
or a transaction was being sent at that moment, it goes when you open
the wallet next, or at the latest when you close the browser. The notes
of used coins stay, so that they are there when you restore it right
away.

## Data CAT-21 wallet sends to remote services

In normal use CAT-21 wallet contacts the services below. Every request
also reveals your IP address and the time of the request to the service
that receives it, so a service can link the addresses one IP address asks
for within a short time.

| Service                                                                                   | What it receives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Why                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **cat21-ord** (`https://ord.cat21.space`, run by the CAT-21 project)                      | Your bitcoin addresses, UTXO outpoints and cat ids, in plain GET requests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Look up which cats you own and which of your coins carry a cat                                                                                                                                                                                                                                                                                                                                                                  |
| **ord** (`https://ord.ordpool.space`, run by the CAT-21 project)                          | The outpoints of the coins that would pay for an action; for a transfer, a sale or a purchase, the outpoint of the cat's coin and the ids of the cats and inscriptions on it; and the names of runes shown in a funding notice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Check a funding coin for inscriptions, runes and rare sats before it is spent; check that a cat's coin carries nothing besides what sits on the cat's sat before it is transferred, and exactly the cats and inscriptions a bid names before it is sold or bought; link a rune to its etching transaction                                                                                                                       |
| **ordpool API** (`https://api.ordpool.space`, run by the CAT-21 project)                  | A request for the current bitcoin price (`/api/v1/prices`), for the bitcoin price 24 hours ago (`/api/v1/historical-price`) and, on mainnet, for the current fee rates (`/api/v1/fees/precise`), which carry no account data and no identifier; on mainnet also the native-segwit and Taproot address of each account, which the wallet's notifications track over a WebSocket (`/api/v1/ws`) while notifications are on, signed transactions you broadcast and transaction lookups: each derived address of your accounts, one per request (`/api/address/<address>/txs` and `/api/address/<address>/utxo`), including unused ones up to the gap limit of 20 per chain, for balances, coins and activity, and, when you raise a fee, which transactions spend the one you replace, whether the coins your transactions used, your coins a site asks you to sign for, the coin of a cat you transfer, list, sell or bid on (for a bid, somebody else's coin), and coins that could pay for a mint but are not known to be plain bitcoin, are spent on the network, when a site asks you to sign or send, the transaction each coin of that request comes from (`/api/tx/<txid>`), and, when a wallet is created or restored, and when you open it later if that search did not finish, the native-segwit and Taproot address of each account it checks; all pass through Cloudflare | The one bitcoin price the wallet shows: the US-dollar value of balances, fees and amounts, and bitcoin's 24-hour change; the fee rates the wallet offers on mainnet; on mainnet the wallet's bitcoin API: read your balances, coins and transaction history, broadcast your transactions, show transaction status and your activity, find which accounts of the seed were used, notify you when a transaction of yours confirms |
| **CAT-21 Orderbook** (`https://backend2.cat21.space`, run by the CAT-21 project)          | When you list a cat or place a bid: the cat's outpoint, the price, your payment and ordinals addresses, the signed bid, and a sign-in token that proves you control your ordinals address. When an agent asks for the open bids on your cats (`orderbook_bids`): the outpoint of each coin that carries one of your cats, in plain GET requests; when it asks for asks (`orderbook_asks`): only the page number                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Publish your asks and bids; show an agent the cats for sale and the bids on your cats                                                                                                                                                                                                                                                                                                                                           |
| **mempool.space** (`https://mempool.space`, its public test-network APIs, run by mempool) | On testnet3, testnet4 and signet: a request for the current fee rates (`/api/v1/fees/precise`), which carries nothing about you, and the requests listed for the ordpool API's bitcoin API                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | The fee rates the wallet offers on the test networks; on the test networks the wallet's bitcoin API                                                                                                                                                                                                                                                                                                                             |

Notifications are off until you turn them on in the settings, and you can turn
them off there again.

The wallet contacts no other service. The list is built in, and the
browser blocks every other server on the internet. Links you click open
in a separate tab, outside the wallet.

The service endpoints are fixed in the wallet; there is no setting to
point the wallet at your own instance of any of them.

## What CAT-21 wallet does NOT do

- **No analytics.** No Mixpanel, no Segment, no Google Analytics. No
  click tracking, no error-reporting beacon.
- **No third-party scripts.** The extension's CSP (Content-Security-
  Policy) is set to `script-src 'self' 'wasm-unsafe-eval'` so no remote
  JavaScript can execute inside the wallet.
- **No telemetry on agent-mode actions.** Autonomous trades are visible
  only to you, the on-chain network and, for asks and bids, the
  CAT-21 Orderbook.
- **No marketing emails.** We have no way to reach you.

## No remote configuration

The wallet fetches no configuration file. What it can do is built into
it, so nobody can switch a feature on or off from outside.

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
public keys and derivation paths. No connection request gives a site your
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
