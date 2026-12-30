// @vitest-environment jsdom
/* Every sats field of the cat forms, as the pages render them: what a person
   types is the amount, or it is refused with the one sentence. */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { field, renderCatForm, type, wentOnTo } from '@tests/unit/cat-form-page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SAT_AMOUNT_INPUT_ERROR } from '@app/common/sat-amount-input';

import { Cat21AgentPolicyWizard } from '../cat21-agent-policy-wizard/cat21-agent-policy-wizard';
import { Cat21BuyPage } from '../cat21-buy/cat21-buy-page';
import { Cat21CreateAskPage } from '../cat21-create-ask/cat21-create-ask-page';
import { Cat21MintPage } from '../cat21-mint/cat21-mint-page';

const CAT_ID = 'ab'.repeat(32);
const OWN = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const TIP_TO = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

/** As the queries read it: they count a no-break space as a space. */
const sentence = SAT_AMOUNT_INPUT_ERROR.replaceAll('\u00a0', ' ');

const stored = vi.hoisted(() => vi.fn());

vi.mock('@app/store/agent-policy/agent-policy.hooks', () => ({
  useCurrentAgentPolicyAccountKey: () => 'a1b2c3d4:0',
  useSaveAgentPolicyFor: () => (_key: string, policy: object) => {
    stored(policy);
    return Promise.resolve({ outcome: 'stored' });
  },
}));
vi.mock('@app/store/agent-policy/use-agent-limits', () => ({
  useAgentLimits: () => ({
    shown: { state: 'read', limits: 'none', isToCheck: false },
    readAgain: () => undefined,
  }),
  useAgentModeOffTaken: () => undefined,
}));
vi.mock('@app/features/toasts/use-toast', () => ({
  useToast: () => ({ error: () => undefined, keep: () => undefined }),
}));
vi.mock('@app/common/hooks/account/use-account-names', () => ({
  useCurrentAccountDisplayName: () => ({ data: 'Account 1' }),
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'a1b2c3d4', accountIndex: 0 }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetworkId: () => 'mainnet',
  useCurrentNetwork: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useNativeSegwitAccountIndexAddressIndexZero: () => OWN,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/taproot-account.hooks', () => ({
  useCurrentAccountTaprootPayer: () => () => ({ payment: { address: OWN } }),
}));
vi.mock('../cat21-create-ask/use-cat21-ask', () => ({
  useCat21AskFor: () => ({ view: { step: 'none' }, unlist: () => undefined }),
}));
vi.mock('@leather.io/services', () => ({
  getCat21OrdApiClient: () => ({
    fetchCat21: (number: string) => Promise.resolve({ id: `${CAT_ID}i0`, number: Number(number) }),
  }),
}));
vi.mock('@app/common/cat21-orderbook/cat21-orderbook-client', () => ({
  fetchCat21AskForCat: () =>
    Promise.resolve({ ok: true, value: { askSats: 30_000, payTo: TIP_TO } }),
}));

interface SatsField {
  label: string;
  submit: string;
  open(): Promise<void>;
}

async function openBuy() {
  renderCatForm(<Cat21BuyPage />);
  type('Cat number or ask link', '42');
  fireEvent.click(screen.getByTestId('cat21-buy-lookup'));
  await screen.findByTestId('cat21-buy-form');
}
function openAsk() {
  renderCatForm(<Cat21CreateAskPage />, {
    prefilledCatNumber: 42,
    madeFor: { accountId: 'a1b2c3d4:0', networkId: 'mainnet' },
  });
  return Promise.resolve();
}
function openMint() {
  renderCatForm(<Cat21MintPage />);
  type('Tip address (optional)', TIP_TO);
  return Promise.resolve();
}
function openLimits() {
  renderCatForm(<Cat21AgentPolicyWizard />);
  return Promise.resolve();
}

const limits = { submit: 'cat21-agent-policy-save', open: openLimits };
const fields: SatsField[] = [
  { label: 'Asking price (sat)', submit: 'cat21-create-ask-form-submit', open: openAsk },
  { label: 'Your bid (sat)', submit: 'cat21-buy-form-submit', open: openBuy },
  { label: 'Tip (sat, optional)', submit: 'cat21-mint-form-submit', open: openMint },
  { label: 'Per-action cap (sat)', ...limits },
  { label: 'Daily cap (sat)', ...limits },
  { label: 'Floor price per cat (sat)', ...limits },
];

function press(testId: string) {
  return act(async () => {
    fireEvent.click(screen.getByTestId(testId));
    // A form that waits for its save ends its submit some ticks later.
    await new Promise(resolve => setTimeout(resolve));
  });
}

beforeEach(() => stored.mockReset());
afterEach(cleanup);

describe.each(fields)('$label', ({ label, submit, open }) => {
  it.each(['21,000', '21.000', '1e6', '-5', '0x10', '2100000000000001'])(
    'refuses %j with the sentence, and the form stays',
    async text => {
      await open();
      type(label, text);
      expect(field(label).value).toBe(text);
      expect(screen.getByText(sentence)).toBeTruthy();
      await press(submit);
      expect(wentOnTo()).toBeNull();
      expect(stored).not.toHaveBeenCalled();
    }
  );

  it('shows no error while it is empty', async () => {
    await open();
    type(label, '1');
    type(label, '');
    expect(screen.queryByText(sentence)).toBeNull();
    expect(screen.queryByText(/ is missing$|^Enter /u)).toBeNull();
  });
});

describe('an amount with spaces', () => {
  it('is the price of the ask', async () => {
    await openAsk();
    type('Asking price (sat)', '21 000');
    await press('cat21-create-ask-form-submit');
    await waitFor(() => expect(wentOnTo()?.state?.intent).toMatchObject({ priceSats: 21_000 }));
  });

  it('is the bid', async () => {
    await openBuy();
    type('Your bid (sat)', '21\u00a0000');
    await press('cat21-buy-form-submit');
    await waitFor(() => expect(wentOnTo()?.state?.intent).toMatchObject({ bidSats: 21_000 }));
  });

  it('is the tip', async () => {
    await openMint();
    type('Tip (sat, optional)', '21 000');
    await press('cat21-mint-form-submit');
    await waitFor(() =>
      expect(wentOnTo()?.state?.intent).toMatchObject({ tip: { address: TIP_TO, value: 21_000 } })
    );
  });

  it('is the limit', async () => {
    await openLimits();
    type('Per-action cap (sat)', '12 000');
    type('Daily cap (sat)', '120 000');
    type('Floor price per cat (sat)', '1 000 000');
    await press('cat21-agent-policy-save');
    await waitFor(() => expect(stored).toHaveBeenCalledTimes(1));
    expect(stored.mock.calls[0]).toContainEqual(
      expect.objectContaining({
        maxSpendPerActionSats: 12_000,
        dailyCapSats: 120_000,
        floorPriceSatsPerCat: 1_000_000,
      })
    );
  });
});

describe('an empty amount', () => {
  it.each([
    ['Asking price (sat)', 'cat21-create-ask-form-submit', openAsk, 'Enter a price'],
    ['Your bid (sat)', 'cat21-buy-form-submit', openBuy, 'Enter your bid'],
    ['Daily cap (sat)', 'cat21-agent-policy-save', openLimits, 'Daily cap is missing'],
  ])('%s: a click says what is missing', async (label, submit, open, message) => {
    await open();
    type(label, '');
    await press(submit);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(wentOnTo()).toBeNull();
    expect(stored).not.toHaveBeenCalled();
  });
});
