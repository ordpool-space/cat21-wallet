// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { amountsNamedIn } from '@tests/unit/amounts-in';
import {
  WalletSettings,
  amountsOnPage,
  letTooltipsOpen,
  settingsWith,
} from '@tests/unit/hidden-amounts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BasicTooltip } from '@app/ui/components/tooltip/basic-tooltip';

const noBreakSpace = '\u00a0';

beforeEach(letTooltipsOpen);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the search for a number on a page', () => {
  it.each([
    ['50000', '50000 sats'],
    ['50000', '50,000 sats'],
    ['50000', '50 000 sats'],
    ['50000', `50${noBreakSpace}000${noBreakSpace}sats`],
    ['1234567', `1${noBreakSpace}234${noBreakSpace}567 sats`],
    ['0.0005', '0.0005 BTC'],
    ['0.0005', '0.00050000 BTC'],
    ['1234.5', '+ $1,234.50'],
    ['25', '$25.00'],
  ])('finds %s in "%s"', (amount, text) => {
    render(<p>{text}</p>);
    expect(amountsOnPage([amount])).toEqual([amount]);
  });

  it('finds a no-break space in the HTML, where it is written as &nbsp;', () => {
    render(<p title={`50${noBreakSpace}000 sats`} />);
    expect(document.body.textContent).toBe('');
    expect(document.documentElement.outerHTML).toContain('50&nbsp;000 sats');
    expect(amountsOnPage(['50000'])).toEqual(['50000']);
  });

  it.each([
    ['a title', () => <p title="50 000 sats" />],
    ['a label for a screen reader', () => <p aria-label="50 000 sats" />],
    ['hidden text', () => <p hidden>50 000 sats</p>],
    ['an amount in two parts', () => <p>50 000{<span>.00</span>}</p>],
    ['a field', () => <input defaultValue="50 000" />],
    ['a text area', () => <textarea defaultValue="50 000" />],
  ])('finds an amount in %s', (_, page) => {
    render(page());
    expect(amountsOnPage(['50000'])).toEqual(['50000']);
  });

  it.each(['50000', `50${noBreakSpace}000`])('finds "%s" typed in a field', typed => {
    render(<input aria-label="amount" />);
    screen.getByRole<HTMLInputElement>('textbox').value = typed;
    expect(document.documentElement.outerHTML).not.toContain('50');
    expect(amountsOnPage(['50000'])).toEqual(['50000']);
  });

  it('finds an amount in a tooltip', () => {
    render(
      <WalletSettings store={settingsWith({ isHidden: false })}>
        <BasicTooltip label="50 000 sats">Balance</BasicTooltip>
      </WalletSettings>
    );
    expect(document.documentElement.outerHTML).not.toContain('50 000');
    expect(amountsOnPage(['50000'])).toEqual(['50000']);
  });

  it.each(['***', '150 000 sats', '50 0001 sats', '0.50000', '50 000.5'])(
    'finds no 50000 in "%s"',
    text => {
      render(<p>{text}</p>);
      expect(amountsOnPage(['50000'])).toEqual([]);
    }
  );
});

describe('the amounts a text names', () => {
  it.each([
    ['0.051 BTC', ['0.051']],
    ['0.05100000\nBTC', ['0.051']],
    ['51,000 sats', ['51000']],
    ['51 234 sats', ['51234']],
    [`5${noBreakSpace}100${noBreakSpace}000${noBreakSpace}sats`, ['5100000']],
    ['$2 433', ['2433']],
    ['$2,433.40', ['2433.4']],
    ['$2,433.41 or $2,433', ['2433.41', '2433']],
    ['1.23M BTC', ['1.23M']],
    ['Native Segwit 0.051 $2,433.41', ['0.051', '2433.41']],
    ['$100.00, again $100', ['100']],
    ['Account 1, $0.00, 0 BTC, 2.5%, 12 coins, ***', []],
  ])('in "%s"', (text, amounts) => {
    expect(amountsNamedIn(text)).toEqual(amounts);
  });

  it('are each found where one of them stays beside the stars', () => {
    const named = amountsNamedIn('$2,433.41 or $2,433');
    render(<p>*** or $2,433</p>);
    expect(amountsOnPage(named)).toEqual(['2433']);
  });
});
