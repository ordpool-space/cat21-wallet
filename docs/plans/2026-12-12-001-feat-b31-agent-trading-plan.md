# B-31 and B-32: agent trading over MCP (plan)

Two autonomous agents trade a cat end to end over MCP, without a human:

1. Agent A mints a cat and lists it on the Bazaar.
2. Agent B finds the listing and bids (`cat21_buy`: a half-signed buy-offer PSBT posted to the Bazaar, nothing broadcast).
3. Agent A finds the bid and accepts it (`cat21_accept_bid`): the wallet signs the cat input and broadcasts. The cat goes to B, the price to A.

Decided by the maintainer on 2026-12-12; reviewed and approved with conditions by the security session the same day. Each point of this plan has a test stub in the spec commit that carries it, except the Gemma run, which is a tool run and not a test.

Acceptance:

- CI: `apps/extension/tests/specs/cat21-chain/cat21-two-agent-trade-chain.spec.ts`, deterministic, regtest, two wallets, two scripted MCP clients over the real host binary and real Chrome Native Messaging.
- Afterwards, an on-purpose tool run, never a CI gate: the installed ollama `gemma3:latest` drives both sides. No other model is downloaded. Tool names, descriptions, results and errors are written so that this small model completes the trade.

## What blocks it

The plan covers both deviation groups of the protocols mapping that stand between an agent and the wallet: B-31 (NMH-08, NMH-11) and B-32 (MCP-19, NMH-12 to NMH-15).

| #   | Gap                                                                                                                                                                                                           | Where                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| G1  | Two host processes, no link: Chrome spawns one (NMH stdio), the MCP client another (`MCP_STDIN_DIRECT=1`).                                                                                                    | `tools/src/mcp-host/host.ts:17-20`, NMH-08                        |
| G2  | The extension connects to the host at every service-worker start, but never sends `hello`, so the host never marks it connected.                                                                              | `background.ts:138`, `install-cat21-nmh-agent.ts:147`, NMH-11     |
| G3  | The host answers only `tools/list` and `tools/call`; a standard MCP client opens with `initialize`.                                                                                                           | `host.ts:159-175`                                                 |
| G4  | The extension drops a probe with a numeric MCP id; MCP allows string or integer ids.                                                                                                                          | MCP-19, NMH-12                                                    |
| G5  | `list_cats` and `cat21_ord_status` return the extension's previous push, not the answer to the call.                                                                                                          | `host.ts:207-213, 219-229`, NMH-13                                |
| G6  | `list_cats` is always `[]`: the probe has no active account address.                                                                                                                                          | NMH-14                                                            |
| G7  | An agent cannot learn its addresses, balance, network, fee rates or remaining limits; `wallet_status` returns only `{ extensionConnected }`, and the probe state collapses the network to mainnet or testnet. | `host.ts:182-194`, `decode-wallet-probe-state.ts:109-118`, NMH-15 |
| G8  | `cat21_create_offer` over MCP returns the listing without publishing it; only the popup transport publishes.                                                                                                  | `cat21-rpc.service.ts:622-624`, `cat21-confirm-route.tsx:351-363` |
| G9  | No Bazaar read tool: B cannot find listings, A cannot see bids.                                                                                                                                               | `protocol.ts:144-278`                                             |
| G10 | The autonomous chain specs write the request into `chrome.storage.session` and open the confirm page themselves, so G1 to G9 are never exercised.                                                             | `regtest-harness.ts:987`                                          |

## Bridge

- The host Chrome spawns (NMH mode) listens on a Unix domain socket. The host an MCP client spawns (MCP mode) connects to it and forwards every MCP call over it. The socket carries the NMH framing of `protocol.ts` (length-prefixed JSON), capped at `NMH_MAX_MESSAGE_BYTES`; a larger frame closes the connection.
- Socket path: `CAT21_WALLET_SOCKET` if set; otherwise a directory per user, `~/Library/Application Support/cat21-wallet/` on macOS and `$XDG_RUNTIME_DIR/cat21-wallet/` on Linux. Without `XDG_RUNTIME_DIR` the host stops with a message; it never falls back to `/tmp`.
- A missing directory is created with mode 0700. An existing one is checked with `lstat`: it must belong to the current user, have mode 0700 and not be a symlink, or the host stops. The same check applies to the parent directory of `CAT21_WALLET_SOCKET`. The socket file is 0600.
- Every accepted connection is checked for the peer's uid (`LOCAL_PEERCRED` on macOS, `SO_PEERCRED` on Linux); a different uid is refused.
- One MCP connection at a time; a second one is refused with "another agent is connected to this wallet".
- A leftover socket file is removed only after a connect to it fails with `ECONNREFUSED`; a socket a live host answers on stays.
- When the extension goes away, every mutating call in flight gets `result-unknown`, because the wallet may still carry it out.
- Windows is out of scope; the host says so on start.
- The extension keeps connecting at service-worker start and sends `hello` first, with its `protocolVersion` and the active network; the host answers `ack`. A version mismatch is refused with both versions named. A missing host shows in the agent settings with install steps, reported once per service-worker start, without a reconnect loop. The comment in `nmh-connection-lifecycle.ts` that argues against connecting at start is corrected with the code.
- Verified on the Mac mini with Playwright's Chromium 1255: a manifest at `<user-data-dir>/NativeMessagingHosts/space.cat21.wallet.json` is found, and the browser's environment (`CAT21_WALLET_SOCKET`) reaches the spawned host. That is how the CI test runs two wallets side by side.

Socket authentication is the file permissions plus the peer uid check, without a pairing token: any process of the same user could read a token from the MCP client's configuration too.

## MCP protocol

- `initialize` (answers `protocolVersion`, `capabilities: { tools: {} }`, `serverInfo`), `notifications/initialized` (no answer), `ping`.
- Request ids are strings or integers, end to end (MCP-19, NMH-12).
- Every read tool is a request with a correlation id and a timeout, like the mutating tools. No answer comes from a cache.

## Tools

Written for a small model: few tools, few required arguments, every answer says what to do next, every error names the fix. Amounts in sats, with the dollar value next to it where the wallet has a live price.

Read tools (no popup, no signing):

| Tool              | Answer                                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wallet_status`   | connected, unlocked, network (regtest included), agent mode, payment and ordinals address, spendable balance, limit per action and remaining today |
| `list_cats`       | the account's cats: catId, catNumber, outpoint, value, listing price if listed                                                                     |
| `fee_rates`       | fast, normal and slow sat/vB from the wallet's fee source                                                                                          |
| `bazaar_listings` | open listings: catId, catNumber, priceSats, sellerPaymentAddress; paged                                                                            |
| `bazaar_bids`     | bids on the account's own cats: catId, bidSats, buyer address, bid id; paged                                                                       |

- The Bazaar reads go through the extension (fixed endpoint per network), never through the host.
- `bazaar_listings` and `bazaar_bids` return validated structured fields only: numbers, checked addresses, ids. No free text from the Bazaar (no name, no description), so a listing cannot carry instructions to the agent.

Mutating tools:

- `cat21_mint`: `recipient` optional (default: the account's ordinals address), `feeRate` optional (default: the normal rate).
- `cat21_transfer`: unchanged.
- `cat21_create_offer`: publishes the listing to the Bazaar in both modes. The wallet builds the BIP-322 message for the Bazaar session itself, in its fixed format; no tool signs text an agent supplies.
- `cat21_buy`: `catNumber` and `sellerPaymentAddress` optional when the cat is listed; the wallet reads them from the listing.
- `cat21_accept_bid({ catId, bidSats })`: fetches the matching bid and runs the validation of `cat21_accept_offer` unchanged, with `expectedCatId`, `expectedPriceSats = bidSats` and `expectedSellerUtxo` taken from the wallet's own cat. Only the cat input is signed, with `SIGHASH_ALL`, never a payment input of the wallet. The cat goes to the buyer only, the price to the wallet's own payment address, and the buyer pays the fee.
- `cat21_accept_offer`: stays, for a PSBT from elsewhere.
- `mode` over MCP: omitted means `autonomous` while agent mode is active. While agent mode is not active (before the start dialog's OK, or after the stop), an omitted or `autonomous` mode is refused with the reason and the fix ("agent mode is off: turn it on in the wallet, or send mode manual to ask the user"); an explicit `manual` goes to the confirm dialog as today.
- No tool changes the policy, the limits, the counterparty list, agent mode, the network or the lock. Those change only in the UI, behind the wallet password.
- No tool and no error text returns a seed, an xprv or a private key.
- Every mutating call needs an unlocked wallet.

## Agent mode from the start

- After install, the start screen (instead of the "Leather" loading screen) shows the fun-wallet dialog. Agent mode becomes active with its OK.
- Preset policy: `dailyCapSats` worth $500 and `maxSpendPerActionSats` worth $100, converted once at the OK from the live price at `https://api.ordpool.space/api/v1/prices` (https, this host only) and stored as sats.
- The conversion is bounded: a hard ceiling in sats applies whatever the price says, and a price outside a plausibility band keeps agent mode off. Ceiling and band are proposed with their derivation in the implementation commit and set only after the maintainer's and security's yes.
- No price: agent mode stays off, the start screen says why, and it turns on when a price arrives.
- `floorPriceSatsPerCat` greater than zero and `maxFeeRateSatPerVbyte` are set before agent mode is active: a sale below value is not spending, so without a floor a cat listed for 1 sat after a prompt injection is a loss outside every limit. The floor applies to `cat21_create_offer` and to `cat21_accept_bid`. Their defaults are derived in the implementation commit, not guessed.
- Counterparty list: open by default (the caps, the fee cap and the floor bind); the user can switch to a list.
- The extension enforces the limits on the signing side, never the host. A spend is booked atomically and persistently before the broadcast; a `result-unknown` counts as spent.
- A one-click stop in the UI turns agent mode off. A readable log lists every autonomous action.
- Copy: the start dialog and the top of the README use the wording approved for cat21.space (cat21-indexer `9163d2b`), plus what the wallet adds: the preset limits, that they can be changed at any time, and that OK accepts them.

## Rules and mappings that change

These change in the same commit as the code they describe (HARD RULE #9):

- Wallet `CLAUDE.md`, "Cat21 RPC architecture" is pinned and changes only with a new HARD RULE. Proposed HARD RULE #13, "An agent trades from the start, inside the preset limits", covering: agent mode active after the start dialog's OK; `mode` over MCP as above; `cat21_accept_bid` and the read tools; the optional arguments of `cat21_mint` and `cat21_buy`; `cat21_create_offer` publishing; no tool changes settings. The pinned decision "agent mode is off for an account until it saves a policy" is replaced by it.
- `architecture.spec.ts`: the MCP tool list, the "no tool changes settings" check, and the new HARD RULE heading.
- `docs/cat21-wallet-protocols-mapping.md` and `cat21-wallet-mapping.ts`: NMH-08, NMH-11 to NMH-15 and MCP-19 move to `match` as each is implemented; the MCP tool rows gain the new tools.

## Gemma run

- A script outside the test suite: one ollama `gemma3:latest` loop per side over the real MCP host, writing a report with the success rate as counts over repeated runs.
- Regtest only. The host started with `CAT21_REQUIRE_NETWORK=regtest` refuses every tool call while the network from the extension's `hello` is not regtest, so the guard sits in the host, not only in the script.

## Interface sketches

```ts
// NMH and socket handshake
interface HelloMessage {
  type: 'hello';
  payload: {
    protocolVersion: number;
    network: 'mainnet' | 'testnet' | 'testnet4' | 'signet' | 'regtest';
  };
}
interface AckMessage {
  type: 'ack';
  payload: { protocolVersion: number };
}

// tools/src/mcp-host: socket path
function resolveWalletSocketPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  home: string
): { path: string } | { error: string };

// Read tools
interface WalletStatusAnswer {
  connected: boolean;
  unlocked: boolean;
  network: HelloMessage['payload']['network'];
  agentMode: 'active' | 'off';
  paymentAddress: string;
  ordinalsAddress: string;
  spendableSats: number;
  limits: { perActionSats: number; remainingTodaySats: number };
}
interface ListedCat {
  catId: string;
  catNumber: number;
  outpoint: { txid: string; vout: number };
  valueSats: number;
  listedPriceSats: number | null;
}
interface FeeRatesAnswer {
  fastSatPerVb: number;
  normalSatPerVb: number;
  slowSatPerVb: number;
}
interface BazaarListing {
  catId: string;
  catNumber: number;
  priceSats: number;
  sellerPaymentAddress: string;
}
interface BazaarBid {
  bidId: string;
  catId: string;
  bidSats: number;
  buyerOrdinalsAddress: string;
}
interface Page<T> {
  items: T[];
  nextPage: number | null;
}

// Mutating tools
interface Cat21MintArgs {
  recipient?: string;
  feeRate?: number;
  tip?: { address: string; value: number };
  mode?: 'manual' | 'autonomous';
}
interface Cat21BuyArgs {
  catId: string;
  bidSats: number;
  feeRate?: number;
  catNumber?: number;
  sellerPaymentAddress?: string;
  mode?: 'manual' | 'autonomous';
}
interface Cat21AcceptBidArgs {
  catId: string;
  bidSats: number;
  mode?: 'manual' | 'autonomous';
}
```

## The background runs the agent, without a popup

Decided by the maintainer on 2026-12-12 (a proper read API, route A; no popup in autonomous mode, not even to sign) and approved with the conditions below by the security session the same day.

What the real extension does today, verified on the Mac mini (the unit tests drive the background with fakes and do not see it):

| #   | Gap                                                                                                                                                                                                                                             | Where                                                                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| G11 | The agent surface never starts: `getCat21OrdApiClient()` needs the services container, which only the popup initialises, so the call throws before `installCat21NmhAgent` runs. With the host manifest installed, the extension starts no host. | `background.ts:148`, `inversify.config.ts:83-87, 199-201`, `init-app-services.ts:18` |
| G12 | The probe state is never read: redux-persist stores the slices as objects (`serialize: false`), the decoder expects JSON strings and returns its defaults.                                                                                      | `redux-persist.ts:21-23`, `decode-wallet-probe-state.ts:96`                          |
| G13 | A software wallet persists no public key material; descriptors are derived from the decrypted seed in the popup.                                                                                                                                | `software-key.slice.ts`, `in-memory-key.selectors.ts:42-51`                          |
| G14 | Every autonomous call opens a popup window, which confirms itself and signs.                                                                                                                                                                    | `nmh-popup-relay.ts`, `cat21-confirm-route.tsx`                                      |

Design:

- The services container runs in the background too, with background implementations of the settings and cache services. The background answers with the same services the popup uses (`UtxosService` with its cat protection, `Cat21AssetService`, the fee client), so a person and an agent get one answer from one code path. No new host and no new host permission.
- One background module, "key access", is the only place outside the popup's session restore that decrypts the seed: it reads `chrome.storage.session.encryptionKey`, decrypts `softwareKeys[].encryptedSecretKey` with the code `session-restore.ts` uses, and derives what the call needs. Signer and read tools share it.
  - Read tools: only after the call is proven to come from the NMH port; only public values leave the module (addresses, descriptors without private parts, balances).
  - Signer: in this order, and only then: the call comes from the NMH port, agent mode is active, policy and limits pass, the wallet is unlocked. A refused call never touches the secret.
  - Nothing outlives the call: no memoised account, key, seed or descriptor, not in module state, closures or SDK singletons. Key bytes are `Uint8Array` and overwritten with `fill(0)` after use where the SDK allows; in JavaScript this is best effort, since strings cannot be wiped.
  - SDK and decryption errors become typed errors of our own; their raw text never reaches the agent or a log.
- Locked means no `encryptionKey` in `chrome.storage.session`: every call answers `locked`. Everywhere in the background outside the key-access module, only the existence of `encryptionKey` is checked, never its value. `chrome.storage.session` keeps its default access level (trusted contexts).
- Autonomous signatures run one at a time: book the limit, sign, broadcast. Two concurrent calls cannot both pass the daily limit.
- The manual mode over MCP keeps its confirm dialog in the popup, where a person clicks. The autonomous mode opens no window.
- A Ledger account cannot sign autonomously and gets a typed refusal.
- No handler for content scripts or web pages (`runtime.onMessage`, `onMessageExternal`, `onConnect`) reaches key access, the signer or the read API.
- The probe-state decoder reads the object form redux-persist stores; its specs take that form from a captured `persist:root` of a regtest run (maintainer's yes to re-point them).
- The rule "unlocked keys live only in the popup" (`architecture.spec.ts`, `popup-bridge.ts`) becomes: unlocked keys live in the popup, or for the duration of one autonomous call in the background's key access, nowhere else.

## Commits

1. Spec commit: this plan, test stubs for every point, the two-agent e2e as a `fixme` skeleton.
2. Bridge and protocol (G1 to G5).
3. The background starts the agent surface in the real extension (G11, G12): services container in the background, the decoder on the stored form, a real-Chrome test that the extension starts the host and the host sees its `hello`.
4. Key access and the autonomous signer in the background, no popup (G13, G14), with every security test.
5. Read tools, publishing `cat21_create_offer`, `cat21_accept_bid` (G6 to G9).
6. Agent mode from the start, start screen, README, HARD RULE #13.
7. Two-agent e2e green. Each wallet takes the price from the captured fixture `tests/fixtures/live-net/api.ordpool.space-GET-exact-6d1ff313a8b1.json` (no real system in a test) and accepts the start dialog.
8. Gemma run, and the tool and prompt changes it shows.
