import { memo } from 'react';

import { type HTMLStyledProps, styled } from 'leather-styles/jsx';

/* HACK -- Cat21: the name of an account is its number, which never loads. A name too long for
   its place ends in "…". Upstream has the span with its text style alone. */

interface AccountNameLayoutProps extends HTMLStyledProps<'span'> {
  children: React.ReactNode;
}

export const AccountNameLayout = memo(function AccountNameLayout({
  children,
  ...rest
}: AccountNameLayoutProps) {
  return (
    <styled.span
      minWidth={0}
      overflow="hidden"
      textOverflow="ellipsis"
      textStyle="label.02"
      whiteSpace="nowrap"
      {...rest}
    >
      {children}
    </styled.span>
  );
});
