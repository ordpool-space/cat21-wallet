import { describe, it } from 'vitest';

// Spec stubs for B-31 (docs/plans/2026-12-12-001-feat-b31-agent-trading-plan.md):
// agent mode is preset after install and becomes active with the start dialog OK.

describe('start dialog', () => {
  it.todo('shows the fun-wallet dialog on first start instead of the Leather loading screen');
  it.todo(
    'carries the wording approved for cat21.space plus the preset limits, that they can change, and that OK accepts'
  );
  it.todo('keeps agent mode inactive until OK');
  it.todo('activates agent mode with OK');
});

describe('preset limits', () => {
  it.todo('converts $500 per day and $100 per action to sats once, at OK, from the live price');
  it.todo('never exceeds the hard ceiling in sats, whatever the price');
  it.todo('keeps agent mode off when the price lies outside the plausibility band');
  it.todo(
    'keeps agent mode off while no price is available, says why on the start screen, and turns it on when one arrives'
  );
  it.todo('reads the price only over https from api.ordpool.space');
  it.todo(
    'sets floorPriceSatsPerCat above zero and maxFeeRateSatPerVbyte before agent mode is active'
  );
  it.todo('leaves the counterparty list open by default, and the user can switch to a list');
});

describe('limits on the signing side', () => {
  it.todo('books a spend atomically and persistently before the broadcast');
  it.todo('counts a result-unknown as spent');
  it.todo('refuses a create_offer below floorPriceSatsPerCat');
});

describe('stop and log', () => {
  it.todo('turns agent mode off with one click');
  it.todo('lists every autonomous action in a readable log');
});
