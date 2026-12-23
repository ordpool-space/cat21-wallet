// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ActivityList } from './activity-list';

/* HACK -- Cat21: the activity tab in the states of its read. The query is
   mocked at its boundary, a react-query result; the virtual list, which needs a
   measured page, and the entry are mocked as layout collaborators. */

const activity = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});
vi.mock('@app/query/activity/activity.query', () => ({ useActivity: () => activity.current }));
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: () => ({}),
}));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => ({}) }));
vi.mock('react-virtuoso', () => ({
  Virtuoso: ({ data }: { data: { key: string }[] }) => (
    <p data-testid="entries">{data.map(item => item.key).join(' ')}</p>
  ),
}));
vi.mock('./components/activity-item', () => ({ ActivityItem: () => null }));

afterEach(cleanup);

function renderList(query: object) {
  activity.current = query;
  render(
    <MemoryRouter>
      <ActivityList />
    </MemoryRouter>
  );
}

const failed = { isLoading: false, isError: true };

describe('ActivityList', () => {
  it.each([
    ['nothing was read before', undefined],
    ['the read before found no entry', []],
  ])('a failed read says so and can be repeated, when %s', (_name, data) => {
    const refetch = vi.fn();
    renderList({ ...failed, data, refetch });
    expect(screen.getByTestId('activity-not-read').textContent).toBe(
      'Your activity could not be read.Try again'
    );
    expect(document.body.textContent).not.toContain('No activity yet');
    fireEvent.click(screen.getByTestId('activity-not-read-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('a first read that waits for the network says that nothing was read', () => {
    renderList({ isLoading: false, isError: false, isPaused: true, data: undefined });
    expect(screen.getByTestId('activity-not-read').textContent).toContain('could not be read');
    expect(document.body.textContent).not.toContain('No activity yet');
  });

  it('entries read before stay when a later read fails', () => {
    renderList({ ...failed, data: [{ key: 'a' }, { key: 'b' }] });
    expect(screen.getByTestId('entries').textContent).toBe('a b');
    expect(screen.queryByTestId('activity-not-read')).toBeNull();
  });

  it('an account with no activity says so', () => {
    renderList({ isLoading: false, isError: false, data: [] });
    expect(document.body.textContent).toContain('No activity yet');
    expect(screen.queryByTestId('activity-not-read')).toBeNull();
  });
});
