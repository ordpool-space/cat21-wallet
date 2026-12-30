import { Component, type ReactNode } from 'react';

import { styled } from 'leather-styles/jsx';

import { secretKeyNotShownText } from '@app/common/wallet-change-texts';

export function NotShown() {
  return <styled.p textStyle="label.02">{secretKeyNotShownText}</styled.p>;
}

/** After a crash the Secret Key can fail to show too, and that is said in its place. */
export class OrNotShown extends Component<{ children: ReactNode }, { hasFailed: boolean }> {
  override state = { hasFailed: false };
  static getDerivedStateFromError() {
    return { hasFailed: true };
  }
  override render() {
    return this.state.hasFailed ? <NotShown /> : this.props.children;
  }
}
