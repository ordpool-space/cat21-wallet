import { useNavigate } from 'react-router';

import { styled } from 'leather-styles/jsx';

import { Link, Sheet, SheetHeader } from '@leather.io/ui';

import { UnsupportedBrowserImg } from '@app/features/ledger/illustrations/ledger-illu-unsupported-browser';

import { LedgerTitle } from '../../components/ledger-title';
import { LedgerWrapper } from '../../components/ledger-wrapper';

export function UnsupportedBrowserLayout() {
  const navigate = useNavigate();

  return (
    <Sheet header={<SheetHeader />} isShowing onClose={() => navigate(-1)}>
      <LedgerWrapper image={<UnsupportedBrowserImg />}>
        <LedgerTitle mb="space.03">Your browser isn't supported</LedgerTitle>
        <styled.span textStyle="label.03" color="ink.text-subdued">
          {/* HACK -- Cat21: "this wallet", where upstream names itself. */}
          {'To connect your Ledger with this wallet try '}
          {/* HACK -- Cat21: each link opens a tab of its own, outside the wallet. */}
          <Link
            textDecoration="underline"
            href="https://www.google.com/chrome/"
            target="_blank"
            rel="noreferrer"
          >
            Chrome
          </Link>
          {' or '}
          <Link
            textDecoration="underline"
            href="https://brave.com/download/"
            target="_blank"
            rel="noreferrer"
          >
            Brave
          </Link>
          .
        </styled.span>
      </LedgerWrapper>
    </Sheet>
  );
}
