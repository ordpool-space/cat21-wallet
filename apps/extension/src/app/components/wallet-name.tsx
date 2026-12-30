import { type HTMLStyledProps, styled } from 'leather-styles/jsx';

/** What the wallet is called, wherever a person reads it. */
export const walletName = 'CAT-21 wallet';

interface WalletSymbolProps {
  size: string;
}
/** The cat of the wallet. It stands next to the name, so it has no text of its own. */
export function WalletSymbol({ size }: WalletSymbolProps) {
  return (
    <styled.img
      src="/assets/icons/cat21-icon.svg"
      alt=""
      flexShrink={0}
      style={{ width: size, height: size }}
    />
  );
}

/** The symbol of the wallet and its name. */
export function WalletName(props: HTMLStyledProps<'span'>) {
  return (
    <styled.span
      display="inline-flex"
      alignItems="center"
      gap="space.02"
      textStyle="label.01"
      color="ink.text-primary"
      whiteSpace="nowrap"
      {...props}
    >
      <WalletSymbol size="24px" />
      {walletName}
    </styled.span>
  );
}
