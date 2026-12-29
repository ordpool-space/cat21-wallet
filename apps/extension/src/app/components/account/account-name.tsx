import { memo } from 'react';

import { type HTMLStyledProps, styled } from 'leather-styles/jsx';

/* HACK -- Cat21: the name of an account is its number, which never loads. */

interface AccountNameLayoutProps extends HTMLStyledProps<'span'> {
  children: React.ReactNode;
}

export const AccountNameLayout = memo(function AccountNameLayout({
  children,
  ...rest
}: AccountNameLayoutProps) {
  return (
    <styled.span textStyle="label.02" {...rest}>
      {children}
    </styled.span>
  );
});
