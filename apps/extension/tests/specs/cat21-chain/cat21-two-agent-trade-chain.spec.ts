import { test } from '../../fixtures/fixtures';

/**
 * CAT-21 TWO-AGENT TRADE over MCP (B-31 acceptance, regtest chain truth).
 *
 * Plan: docs/plans/2026-12-12-001-feat-b31-agent-trading-plan.md. Skeleton
 * until the bridge exists; the implementation commits fill it in and remove the
 * fixme.
 *
 * Setup: two persistent Chromium contexts, each with its own wallet (own
 * regtest mnemonic), its own `<user-data-dir>/NativeMessagingHosts` manifest
 * pointing at the real host binary, and its own `CAT21_WALLET_SOCKET` in the
 * browser environment. Each wallet is funded with `fundCleanCoin`, takes the
 * BTC price from the captured fixture
 * `tests/fixtures/live-net/api.ordpool.space-GET-exact-6d1ff313a8b1.json`, and
 * accepts the start dialog, which activates agent mode. Per side, a scripted MCP client
 * spawns the real host in MCP mode over stdio. No request is stashed and no
 * confirm page is opened by the test.
 *
 * Steps, each over MCP only:
 *   1. both: initialize, wallet_status (connected, unlocked, regtest, agent mode on)
 *   2. A: fee_rates, cat21_mint (defaults), mine, list_cats shows the cat
 *   3. A: cat21_create_ask, the ask is on the orderbook
 *   4. B: orderbook_asks finds it, cat21_place_bid, the bid is on the orderbook
 *   5. A: orderbook_bids finds it, cat21_accept_bid, mine
 *
 * Asserts on chain and indexer:
 *   - cat21-ord shows the cat at B's ordinals address
 *   - A's payment address received the price
 *   - the settle tx has nLockTime 21
 *   - each wallet booked its spend against its daily limit
 */
test.describe('CAT-21 two-agent trade over MCP (regtest chain truth)', () => {
  test.fixme('agent A mints and lists, agent B buys, agent A accepts', () => {
    throw new Error('the MCP bridge (B-31) does not exist yet');
  });
});
