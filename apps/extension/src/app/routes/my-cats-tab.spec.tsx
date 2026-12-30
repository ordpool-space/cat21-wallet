// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, the store, the queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: the tab "My cats" asks the servers for the same as the page "My cats", and only once
 *         it is open
 */
import '@tests/unit/jsdom-bytes';

import { act, fireEvent, screen } from '@testing-library/react';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { asked, lockedApp, quiet, unlock } from '@tests/unit/app-window';
import { expect, it } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

/** What the window asked for from here on, each address once. */
function askedSince(start: number) {
  return [...new Set(asked.slice(start))].sort();
}

it('the tab asks cat21-ord for the same two addresses as the page, and nobody for anything else', async () => {
  const { router } = await lockedApp('/index.html#/');
  await unlock();
  await quiet();
  // The home screen itself asks for no cats before the tab is opened.
  expect(asked.filter(url => url.includes('ord.cat21.space'))).toEqual([]);

  const beforeTab = asked.length;
  fireEvent.click(screen.getByTestId(HomePageSelectors.CollectiblesTabBtn));
  await screen.findByTestId('cat21-list-error');
  await quiet();
  const byTab = askedSince(beforeTab);

  await act(() => router.navigate(RouteUrls.Home));
  await quiet();
  const beforePage = asked.length;
  await act(() => router.navigate(RouteUrls.Cat21List));
  await screen.findByTestId('cat21-list-intro');
  await screen.findByTestId('cat21-list-error');
  await quiet();

  expect(byTab).toEqual([
    expect.stringMatching(/^GET https:\/\/ord\.cat21\.space\/address\/bc1p[a-z0-9]{58}\b/u),
    expect.stringMatching(/^GET https:\/\/ord\.cat21\.space\/address\/bc1q[a-z0-9]{38}\b/u),
  ]);
  expect(askedSince(beforePage)).toEqual(byTab);
}, 120_000);
