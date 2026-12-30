import type { ReactNode } from 'react';

import { css } from 'leather-styles/css';
import { Flex, FlexProps } from 'leather-styles/jsx';
import { token } from 'leather-styles/tokens';

interface CardProps {
  children: ReactNode;
  dataTestId?: string;
  header?: ReactNode;
  footer?: ReactNode;
  footerBorder?: boolean;
  contentStyle?: FlexProps;
  /**
   * HACK -- Cat21: the footer takes its own height below the content, however
   * tall it gets. Without it the footer covers all of the content but `footerHeight`.
   */
  isFooterInFlow?: boolean;
  /**
   * HACK -- Cat21: the footer is in the flow, and the card ends with the window below a
   * `PageHeader`: a taller footer leaves the content less height to scroll in, but
   * `leastContentHeight`. In a window too low for both the card scrolls as a whole. It is never
   * wider than the window: a word that is longer than a line, as in large text, breaks.
   */
  isInWindow?: boolean;
}

/* HACK -- Cat21: the height of `PageHeader`: its padding above and below a 40px button. */
const pageHeaderHeight = '72px';
/* HACK -- Cat21: what the content keeps to scroll in above a footer of any height. */
const leastContentHeight = '160px';
const scrollsAsWhole = css({ '@media (max-height: 400px)': { flexShrink: 0 } });

export function Card({
  children,
  dataTestId,
  header,
  footer,
  contentStyle,
  footerBorder = false,
  isFooterInFlow = false,
  isInWindow = false,
  ...props
}: CardProps & FlexProps) {
  const isFooterBelow = isFooterInFlow || isInWindow;
  return (
    <Flex
      data-testid={dataTestId}
      direction="column"
      position={{ base: 'unset', sm: 'relative' }}
      border={{ base: 'unset', sm: 'default' }}
      rounded="lg"
      // HACK -- Cat21: upstream: overflow="hidden"
      overflow={isInWindow ? 'auto' : 'hidden'}
      style={
        isInWindow
          ? {
              maxHeight: `calc(100vh - ${pageHeaderHeight})`,
              maxWidth: '100vw',
              overflowWrap: 'anywhere',
            }
          : undefined
      }
      {...props}
    >
      {header}
      <Flex
        flexDirection="column"
        width="100%"
        overflowY="auto"
        // HACK -- Cat21: upstream: footer ? token('sizes.footerHeight') : 0
        style={{
          marginBottom: footer && !isFooterBelow ? token('sizes.footerHeight') : 0,
          ...(isInWindow && { maxHeight: 'none', minHeight: leastContentHeight }),
        }}
        className={isInWindow ? scrollsAsWhole : undefined}
        p="space.05"
        maxHeight={{ base: '70vh', md: '80vh' }}
        {...contentStyle}
      >
        {children}
      </Flex>
      {footer && (
        <Flex
          bottom={0}
          // HACK -- Cat21: upstream: position="absolute"
          position={isFooterBelow ? 'relative' : 'absolute'}
          flexShrink={0}
          gap="space.05"
          p="space.05"
          width="100vw"
          maxWidth="100%"
          zIndex={1}
          minHeight="footerHeight"
          bg="ink.background-primary"
          borderTop={footerBorder ? 'default' : 'unset'}
          borderBottomLeftRadius="lg"
          borderBottomRightRadius="lg"
          boxShadow="contentOverflowFade"
        >
          {footer}
        </Flex>
      )}
    </Flex>
  );
}
