// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { WalletSettings, settingsWith } from '@tests/unit/hidden-amounts';
import { afterEach, describe, expect, it } from 'vitest';

import type { ActivityView } from '@leather.io/features';
import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';

import { ActivityItem } from './activity-item';

afterEach(cleanup);

/** The two lines of a payment's amount. */
function linesOf(balances: ActivityView['balances'], { isHidden = false } = {}) {
  const item: ActivityView = {
    key: 'a',
    title: 'Sent',
    caption: '2h ago',
    statusLabel: null,
    balances,
    activityAvatar: 'fallback',
    statusIndicator: 'sent',
  };
  render(
    <WalletSettings store={settingsWith({ isHidden })}>
      <ActivityItem item={item} formatCurrency={formatCurrency} />
    </WalletSettings>
  );
  const dollars = screen.getByTestId('activity-dollars');
  return [dollars.previousElementSibling?.textContent, dollars.textContent];
}

const crypto = createMoney(100_000, 'BTC');
const quote = createMoney(4_746, 'USD');

describe('a payment in the history of bitcoin', () => {
  it('has its amount in bitcoin with its sign, and below it its value in dollars', () => {
    expect(linesOf({ operator: '-', crypto, quote })).toEqual([
      '- 100\u00a0000\u00a0sats',
      '$47.46',
    ]);
  });

  it('keeps the line of the dollars, empty, without a price', () => {
    expect(linesOf({ operator: '-', crypto })).toEqual(['- 100\u00a0000\u00a0sats', '']);
  });

  it('hides both while amounts are hidden', () => {
    expect(linesOf({ operator: '-', crypto, quote }, { isHidden: true })).toEqual(['***', '***']);
  });
});
