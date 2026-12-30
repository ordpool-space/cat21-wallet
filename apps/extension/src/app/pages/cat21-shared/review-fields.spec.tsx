// @vitest-environment jsdom
/* What goes on to the review page of the cat forms is what the fields hold. */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { field, renderCatForm, type, wentOnTo } from '@tests/unit/cat-form-page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Cat21BuyPage } from '../cat21-buy/cat21-buy-page';
import { Cat21CreateAskPage } from '../cat21-create-ask/cat21-create-ask-page';
import { Cat21MintPage } from '../cat21-mint/cat21-mint-page';
import { Cat21TransferPage } from '../cat21-transfer/cat21-transfer-page';

const OWN = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const OTHER = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const catIds = new Map([
  ['42', 'ab'.repeat(32)],
  ['7', 'cd'.repeat(32)],
]);

const wallet = vi.hoisted(() => ({
  fingerprint: 'a1b2c3d4',
  accountIndex: 0,
  network: 'mainnet',
  /** One held answer per lookup, in the order they were asked. */
  lookups: new Array<{ number: string; answer(): void; fail(): void }>(),
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({
    fingerprint: wallet.fingerprint,
    accountIndex: wallet.accountIndex,
  }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetworkId: () => wallet.network,
  useCurrentNetwork: () => ({ chain: { bitcoin: { bitcoinNetwork: wallet.network } } }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useNativeSegwitAccountIndexAddressIndexZero: () => OWN,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/taproot-account.hooks', () => ({
  useCurrentAccountTaprootPayer: () => () => ({ payment: { address: ordinalsOf(wallet) } }),
}));
vi.mock('../cat21-create-ask/use-cat21-ask', () => ({
  useCat21AskFor: () => ({ view: { step: 'none' }, unlist: () => undefined }),
}));
vi.mock('@leather.io/services', () => ({
  getCat21OrdApiClient: () => ({
    fetchCat21: (number: string) =>
      new Promise((resolve, reject) => {
        wallet.lookups.push({
          number,
          answer: () => resolve({ id: `${catIds.get(number)}i0`, number: Number(number) }),
          fail: () => reject(new Error('no answer')),
        });
      }),
  }),
}));
vi.mock('@app/common/cat21-orderbook/cat21-orderbook-client', () => ({
  fetchCat21AskForCat: ({ catNumber }: { catNumber: number }) =>
    Promise.resolve({ ok: true, value: { askSats: catNumber * 1_000, payTo: OTHER } }),
}));

/** What the wallet answers as the ordinals address of each account on each network. */
const ORDINALS = new Map([
  ['0:mainnet', 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297'],
  ['1:mainnet', 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'],
  ['0:testnet4', 'tb1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqp3mvzv'],
]);
function ordinalsOf({ accountIndex, network }: { accountIndex: number; network: string }) {
  return ORDINALS.get(`${accountIndex}:${network}`);
}

beforeEach(() => {
  Object.assign(wallet, {
    fingerprint: 'a1b2c3d4',
    accountIndex: 0,
    network: 'mainnet',
    lookups: [],
  });
});
afterEach(cleanup);

function button(testId: string): HTMLButtonElement {
  return screen.getByTestId<HTMLButtonElement>(testId);
}
function isOff(label: string): boolean {
  return field(label).closest('fieldset')?.disabled === true;
}
/** Lets a held lookup answer, and everything that follows from it happen. */
async function answer(index: number) {
  await waitFor(() => expect(wallet.lookups.length).toBeGreaterThan(index));
  await act(async () => {
    wallet.lookups[index].answer();
    await Promise.resolve();
  });
}

interface ReviewForm {
  name: string;
  page: typeof Cat21TransferPage;
  submit: string;
  labels: string[];
  fill(): void;
  /** A field whose change makes the submitted values another set. */
  change(): void;
  intent: object;
}
const forms: ReviewForm[] = [
  {
    name: 'send a cat',
    page: Cat21TransferPage,
    submit: 'cat21-transfer-form-submit',
    labels: ['Cat number', 'Recipient address', 'Fee rate (sat/vB)'],
    fill() {
      type('Cat number', '42');
      type('Recipient address', OTHER);
    },
    change: () => type('Recipient address', OWN),
    intent: { catId: catIds.get('42'), recipient: OTHER },
  },
  {
    name: 'list a cat',
    page: Cat21CreateAskPage,
    submit: 'cat21-create-ask-form-submit',
    labels: ['Cat number', 'Asking price (sat)', 'Payment address (where the BTC lands)'],
    fill() {
      type('Cat number', '42');
      type('Asking price (sat)', '21000');
    },
    change: () => type('Asking price (sat)', '22000'),
    intent: { catId: catIds.get('42'), priceSats: 21_000 },
  },
];

const changes: [string, object][] = [
  ['another account', { accountIndex: 1 }],
  ['the same place on another key', { fingerprint: '11223344' }],
  ['another network', { network: 'testnet4' }],
];

describe.each(forms)('$name: a review shows what the fields hold', form => {
  function submit() {
    form.fill();
    fireEvent.click(button(form.submit));
    return waitFor(() => expect(wallet.lookups).toHaveLength(1));
  }

  it('the fields and the button are off while the cat is looked up', async () => {
    renderCatForm(<form.page />);
    expect(form.labels.map(isOff)).toEqual(form.labels.map(() => false));
    await submit();
    expect(form.labels.map(isOff)).toEqual(form.labels.map(() => true));
    expect(button(form.submit).disabled).toBe(true);
    await answer(0);
    expect(wentOnTo()?.state).toMatchObject({
      intent: form.intent,
      madeFor: { accountId: 'a1b2c3d4:0', networkId: 'mainnet' },
    });
  });

  it.each(changes)('a cat chosen on the list of %s is not chosen here', (_name, change) => {
    const chosen = {
      prefilledCatNumber: 42,
      madeFor: { accountId: 'a1b2c3d4:0', networkId: 'mainnet' },
    };
    const { renderAgain } = renderCatForm(<form.page />, chosen);
    expect(field('Cat number').value).toBe('42');
    Object.assign(wallet, change);
    renderAgain(<form.page />);
    expect(field('Cat number').value).toBe('');
    Object.assign(wallet, { fingerprint: 'a1b2c3d4', accountIndex: 0, network: 'mainnet' });
    renderAgain(<form.page />);
    expect(field('Cat number').value).toBe('42');
  });

  it('the fields are on again after a lookup without an answer', async () => {
    renderCatForm(<form.page />);
    await submit();
    act(() => wallet.lookups[0].fail());
    await screen.findByText('The cat could not be looked up. Try again.');
    await waitFor(() => expect(form.labels.map(isOff)).toEqual(form.labels.map(() => false)));
    expect(button(form.submit).disabled).toBe(false);
  });

  it('values that changed during the lookup stay in the form for another review', async () => {
    renderCatForm(<form.page />);
    await submit();
    form.change();
    await answer(0);
    await waitFor(() => expect(button(form.submit).disabled).toBe(false));
    expect(wentOnTo()).toBeNull();
  });

  it('a form that was left with Cancel does not go on', async () => {
    renderCatForm(<form.page />);
    await submit();
    fireEvent.click(screen.getByText('Cancel'));
    await answer(0);
    expect(wentOnTo()?.pathname).toBe('/before');
  });

  it.each(changes)(
    '%s starts with an empty form, and the running lookup ends',
    async (_name, change) => {
      const { renderAgain } = renderCatForm(<form.page />);
      await submit();
      Object.assign(wallet, change);
      renderAgain(<form.page />);
      await answer(0);
      expect(field('Cat number').value).toBe('');
      expect(wentOnTo()).toBeNull();
    }
  );
});

describe('buy: the cat below is the cat in the field', () => {
  const target = 'Cat number or ask link';

  function find(input: string) {
    type(target, input);
    fireEvent.click(button('cat21-buy-lookup'));
  }
  function shownCat() {
    return screen.queryByTestId('cat21-buy-target-ready')?.textContent ?? null;
  }

  it('an answer for another cat is dropped, whichever comes last', async () => {
    renderCatForm(<Cat21BuyPage />);
    find('42');
    find('7');
    await answer(1);
    await waitFor(() => expect(shownCat()).toContain('#7'));
    await answer(0);
    expect(shownCat()).toContain('#7');
    fireEvent.click(button('cat21-buy-form-submit'));
    await waitFor(() =>
      expect(wentOnTo()?.state?.intent).toMatchObject({ catNumber: 7, catId: catIds.get('7') })
    );
  });

  it.each(['', '421'])('the field changed to %j has no cat and no bid', async input => {
    renderCatForm(<Cat21BuyPage />);
    find('42');
    await answer(0);
    await waitFor(() => expect(shownCat()).toContain('#42'));
    type(target, input);
    expect(shownCat()).toBeNull();
    expect(screen.queryByTestId('cat21-buy-form')).toBeNull();
    expect(button('cat21-buy-lookup').disabled).toBe(input === '');
  });

  it('a field emptied during the lookup stays without a cat', async () => {
    renderCatForm(<Cat21BuyPage />);
    find('42');
    type(target, '');
    await answer(0);
    expect(shownCat()).toBeNull();
    expect(button('cat21-buy-lookup').disabled).toBe(true);
  });

  it.each(changes)(
    '%s starts without the cat that was found, and without a bid',
    async (_name, change) => {
      const { renderAgain } = renderCatForm(<Cat21BuyPage />, { prefilledTarget: '42' });
      fireEvent.click(button('cat21-buy-lookup'));
      await answer(0);
      await waitFor(() => expect(shownCat()).toContain('#42'));
      type('Your bid (sat)', '21000');
      Object.assign(wallet, change);
      renderAgain(<Cat21BuyPage />);
      expect(shownCat()).toBeNull();
      expect(screen.queryByTestId('cat21-buy-form')).toBeNull();
      // The cat of somebody else, which the page was opened for, stays named.
      expect(field(target).value).toBe('42');
    }
  );

  it('a bid goes on with the account and the network it is made for', async () => {
    Object.assign(wallet, { accountIndex: 1 });
    renderCatForm(<Cat21BuyPage />);
    find('42');
    await answer(0);
    await waitFor(() => expect(shownCat()).toContain('#42'));
    fireEvent.click(button('cat21-buy-form-submit'));
    await waitFor(() =>
      expect(wentOnTo()?.state).toMatchObject({
        madeFor: { accountId: 'a1b2c3d4:1', networkId: 'mainnet' },
      })
    );
  });
});

describe('mint: where the cat goes', () => {
  const recipient = 'Recipient address';

  it.each([
    ['another account', { accountIndex: 1 }],
    ['another network', { network: 'testnet4' }],
  ])('%s has its own address in the field, not the one before', (_name, change) => {
    const { renderAgain } = renderCatForm(<Cat21MintPage />);
    expect(field(recipient).value).toBe(ordinalsOf({ accountIndex: 0, network: 'mainnet' }));
    type('Fee rate (sat/vB)', '7');
    Object.assign(wallet, change);
    renderAgain(<Cat21MintPage />);
    expect(field(recipient).value).toBe(ordinalsOf(wallet));
    expect(field('Fee rate (sat/vB)').value).not.toBe('7');
  });

  it('the address the person entered stays, and the mint goes on with the new account', async () => {
    const { renderAgain } = renderCatForm(<Cat21MintPage />);
    type(recipient, OTHER);
    Object.assign(wallet, { accountIndex: 1 });
    renderAgain(<Cat21MintPage />);
    expect(field(recipient).value).toBe(OTHER);
    fireEvent.click(button('cat21-mint-form-submit'));
    await waitFor(() =>
      expect(wentOnTo()?.state).toMatchObject({
        intent: { recipient: OTHER },
        madeFor: { accountId: 'a1b2c3d4:1', networkId: 'mainnet' },
      })
    );
  });

  it('an entered address stays also over the account it belongs to', () => {
    const ofSecond = ordinalsOf({ accountIndex: 1, network: 'mainnet' }) ?? '';
    const { renderAgain } = renderCatForm(<Cat21MintPage />);
    type(recipient, ofSecond);
    for (const accountIndex of [1, 0]) {
      Object.assign(wallet, { accountIndex });
      renderAgain(<Cat21MintPage />);
      expect(field(recipient).value).toBe(ofSecond);
    }
  });

  it('an emptied field gets the address of the next account', () => {
    const { renderAgain } = renderCatForm(<Cat21MintPage />);
    type(recipient, '');
    Object.assign(wallet, { accountIndex: 1 });
    renderAgain(<Cat21MintPage />);
    expect(field(recipient).value).toBe(ordinalsOf(wallet));
  });
});
