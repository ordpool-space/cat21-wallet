import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';

import { type PageWithContent, startOfAction } from './start-of-action';

interface NeedsContentProps {
  page: PageWithContent;
  children: ReactNode;
}
/**
 * Shows a page only with what it was opened with; else the start of its action opens. The
 * page of an agent's request is opened with an id in its address and reads that request.
 */
export function NeedsContent({ page, children }: NeedsContentProps) {
  const { state, search } = useLocation();
  if (new URLSearchParams(search).has('cat21RequestId')) return children;
  const start = startOfAction(page, state);
  if (start) return <Navigate to={start.to} replace state={start.state} />;
  return children;
}
