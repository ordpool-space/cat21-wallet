import { describe, it } from 'vitest';

// Spec stubs for B-31 and B-32 (docs/plans/2026-12-12-001-feat-b31-agent-trading-plan.md):
// what an agent can read and do over MCP, and what it can never do.

describe('connection', () => {
  it.todo('connects at service-worker start and sends hello with protocolVersion and network');
  it.todo(
    'shows a missing host in the agent settings with install steps, once per service-worker start, without a reconnect loop'
  );
  it.todo('answers a probe that carries an integer id');
});

describe('read tools', () => {
  it.todo(
    'wallet_status names connected, unlocked, network, agent mode, both addresses, balance and remaining limits'
  );
  it.todo('wallet_status reports regtest as regtest');
  it.todo('list_cats lists the cats of the active account');
  it.todo('list_cats names catId, catNumber, outpoint, value and the listing price of each cat');
  it.todo('fee_rates answers fast, normal and slow sat/vB from the wallet fee source');
  it.todo('bazaar_listings returns only numbers, checked addresses and ids, no free text');
  it.todo(
    'bazaar_bids returns only bids on the account own cats, as numbers, checked addresses and ids'
  );
  it.todo('bazaar_listings and bazaar_bids page through results with nextPage');
  it.todo('bazaar reads use the fixed Bazaar endpoint of the active network, from the extension');
  it.todo('amounts carry their dollar value while a live price is available');
  it.todo('every error text of an agent tool names the fix');
});

describe('mutating tools', () => {
  it.todo(
    'cat21_mint defaults recipient to the account ordinals address and feeRate to the normal rate'
  );
  it.todo('cat21_create_offer publishes the listing to the Bazaar in autonomous mode');
  it.todo('cat21_create_offer publishes the listing to the Bazaar in manual mode over MCP');
  it.todo('the Bazaar session message is built by the wallet in its fixed format');
  it.todo(
    'cat21_buy reads catNumber and sellerPaymentAddress from the listing when they are omitted'
  );
  it.todo('an omitted mode over MCP means autonomous while agent mode is active');
  it.todo(
    'an omitted or autonomous mode over MCP is refused with the reason and the fix while agent mode is not active'
  );
  it.todo('an explicit manual mode over MCP goes to the confirm dialog');
  it.todo('every mutating call is refused while the wallet is locked');
});

describe('cat21_accept_bid', () => {
  it.todo(
    'accepts a matching bid through the accept_offer validation with expected fields from the own cat'
  );
  it.todo('signs only the cat input, with SIGHASH_ALL, never a payment input of the wallet');
  it.todo('sends the cat only to the buyer and the price only to the own payment address');
  it.todo('leaves the fee to the buyer');
  it.todo('refuses a bid below floorPriceSatsPerCat');
  it.todo('refuses a bid PSBT with an extra input of the wallet');
  it.todo('refuses a bid PSBT whose price output pays another address');
  it.todo('refuses a bid PSBT with a sighash other than SIGHASH_ALL');
});

describe('what no agent can do', () => {
  it.todo(
    'the tool list holds no tool that changes policy, limits, counterparties, agent mode, network or lock'
  );
  it.todo('no tool signs a message the agent supplies');
  it.todo('no answer and no error text contains a seed, an xprv or a private key');
});
