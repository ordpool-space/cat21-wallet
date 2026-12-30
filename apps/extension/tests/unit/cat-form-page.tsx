import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

import { fireEvent, render, screen } from '@testing-library/react';

export function PageAfter() {
  const { pathname, state } = useLocation();
  return <output data-testid="page-after">{JSON.stringify({ pathname, state })}</output>;
}

/** One cat form behind the page it was opened from; every other route shows where the form went. */
export function renderCatForm(form: ReactNode, state: object = {}) {
  function tree(page: ReactNode) {
    return (
      <MemoryRouter initialEntries={['/before', { pathname: '/form', state }]} initialIndex={1}>
        <Routes>
          <Route path="/form" element={page} />
          <Route path="*" element={<PageAfter />} />
        </Routes>
      </MemoryRouter>
    );
  }
  const view = render(tree(form));
  /** The same open page once more, for what its hooks answer now. */
  return { ...view, renderAgain: (page: ReactNode) => view.rerender(tree(page)) };
}

/** The route the form went on to and the intent it handed over, or null while the form is open. */
export function wentOnTo(): { pathname: string; state: { intent?: unknown } | null } | null {
  const page = screen.queryByTestId('page-after');
  return page ? JSON.parse(page.textContent ?? 'null') : null;
}

export function field(label: string | RegExp): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>(label);
}

export function type(label: string | RegExp, value: string) {
  fireEvent.change(field(label), { target: { value } });
}
