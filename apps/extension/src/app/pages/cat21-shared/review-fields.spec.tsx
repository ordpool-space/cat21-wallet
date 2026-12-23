// @vitest-environment jsdom
/* What goes on to the review page of the cat forms is what the fields hold. */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { field, renderCatForm, type, wentOnTo } from '@tests/unit/cat-form-page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Cat21BuyPage } from '../cat21-buy/cat21-buy-page';
import { Cat21CreateAskPage } from '../cat21-create-ask/cat21-create-ask-page';
import { Cat21TransferPage } from '../cat21-transfer/cat21-transfer-page';

const OWN = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const OTHER = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const catIds = new Map([
  ['42', 'ab'.repeat(32)],
  ['7', 'cd'.repeat(32)],
]);

const wallet = vi.hoisted(() => ({
  accountIndex: 0,
  network: 'mainnet',
  /** One held answer per lookup, in the order they were asked. */
  lookups: new Array<{ number: string; answer(): void; fail(): void }>(),
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'a1b2c3d4', accountIndex: wallet.accountIndex }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetworkId: () => wallet.network,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useNativeSegwitAccountIndexAddressIndexZero: () => OWN,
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

beforeEach(() => {
  Object.assign(wallet, { accountIndex: 0, network: 'mainnet', lookups: [] });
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
    expect(wentOnTo()?.state?.intent).toMatchObject(form.intent);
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

  it.each([
    ['account', { accountIndex: 1 }],
    ['network', { network: 'testnet4' }],
  ])('another %s starts with an empty form, and the running lookup ends', async (_name, change) => {
    const { renderAgain } = renderCatForm(<form.page />);
    await submit();
    Object.assign(wallet, change);
    renderAgain(<form.page />);
    await answer(0);
    expect(field('Cat number').value).toBe('');
    expect(wentOnTo()).toBeNull();
  });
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
});
