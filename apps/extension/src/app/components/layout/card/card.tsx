import type { ReactNode } from 'react';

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
}

export function Card({
  children,
  dataTestId,
  header,
  footer,
  contentStyle,
  footerBorder = false,
  isFooterInFlow = false,
  ...props
}: CardProps & FlexProps) {
  return (
    <Flex
      data-testid={dataTestId}
      direction="column"
      position={{ base: 'unset', sm: 'relative' }}
      border={{ base: 'unset', sm: 'default' }}
      rounded="lg"
      overflow="hidden"
      {...props}
    >
      {header}
      <Flex
        flexDirection="column"
        width="100%"
        overflowY="auto"
        // HACK -- Cat21: upstream: footer ? token('sizes.footerHeight') : 0
        style={{ marginBottom: footer && !isFooterInFlow ? token('sizes.footerHeight') : 0 }}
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
          position={isFooterInFlow ? 'relative' : 'absolute'}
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
