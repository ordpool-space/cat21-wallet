import { ComponentType, ReactNode } from 'react';

import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { Box, BoxProps, Flex, HStack, Stack, styled } from 'leather-styles/jsx';

import type { Money } from '@leather.io/models';
import { Button, DashedHr } from '@leather.io/ui';
import { isString } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';

interface InfoCardRowProps {
  title?: string;
  value: ReactNode;
  titleAdditionalElement?: ReactNode;
  /* HACK -- Cat21: a value that does not fit beside the title stands below it, at the right. */
  isValueBelowWhenWide?: boolean;
}
export function InfoCardRow({
  title,
  value,
  titleAdditionalElement,
  isValueBelowWhenWide = false,
  ...props
}: InfoCardRowProps) {
  return (
    <HStack
      alignItems="start"
      fontSize="14px"
      justifyContent="space-between"
      flexWrap={isValueBelowWhenWide ? 'wrap' : undefined}
      {...props}
    >
      <Flex alignItems="center" gap="space.01">
        <styled.span color="ink.text-subdued" mr="space.01" textStyle="body.02">
          {title}
        </styled.span>
        {titleAdditionalElement && titleAdditionalElement}
      </Flex>
      {isString(value) ? (
        <styled.span
          color="ink.text-primary"
          textStyle="label.02"
          ml={isValueBelowWhenWide ? 'auto' : undefined}
          textAlign={isValueBelowWhenWide ? 'right' : undefined}
          fontVariant="tabular-nums"
          data-testid={SharedComponentsSelectors.InfoCardRowValue}
        >
          {value}
        </styled.span>
      ) : (
        value
      )}
    </HStack>
  );
}

export function InfoCardSeparator() {
  return <DashedHr my="space.04" />;
}

/* HACK -- Cat21: how many characters of the large size fit in a window of 360px. */
const longestLargeValue = 15;

// InfoCardAssetValue
interface InfoCardAssetValueProps extends BoxProps {
  value: Money | string;
  fiatValue?: string;
  fiatSymbol?: string;
  symbol?: string;
  icon?: ReactNode;
  /* HACK -- Cat21: the line of the fiat value keeps its height without one, so that a price
     that arrives moves nothing below it. */
  isFiatLineKept?: boolean;
}
export function InfoCardAssetValue({
  value,
  fiatValue,
  fiatSymbol,
  symbol,
  icon,
  isFiatLineKept = false,
  ...props
}: InfoCardAssetValueProps) {
  const displayValue = isString(value)
    ? [value, symbol].filter(Boolean).join('\u00A0')
    : formatCurrency(value);
  const fiatDisplayValue = [`~ ${fiatValue}`, fiatSymbol].filter(Boolean).join('\u00A0');

  return (
    <Box width="100%" {...props}>
      <Stack alignItems="center" width="100%" py="space.05">
        {icon && icon}

        <Flex alignItems="center" flexDirection="column">
          <styled.h1
            data-testid={SharedComponentsSelectors.InfoCardAssetValue}
            mb="space.01"
            // HACK -- Cat21: a longer value is smaller, so that it stays in one piece. Upstream:
            // textStyle="heading.03"
            textStyle={displayValue.length > longestLargeValue ? 'heading.05' : 'heading.03'}
          >
            {displayValue}
          </styled.h1>
          {fiatValue && <styled.span textStyle="label.01">{fiatDisplayValue}</styled.span>}
          {/* HACK -- Cat21: see `isFiatLineKept`. */}
          {!fiatValue && isFiatLineKept ? (
            <styled.span textStyle="label.01" aria-hidden>
              {'\u00A0'}
            </styled.span>
          ) : null}
        </Flex>
      </Stack>
    </Box>
  );
}

interface InfoCardBtnProps {
  icon: ComponentType;
  label: string;
  onClick(): void;
}
export function InfoCardBtn({ icon, label, onClick }: InfoCardBtnProps) {
  return (
    <Button onClick={onClick} flex="1" iconEnd={icon}>
      {label}
    </Button>
  );
}

interface InfoCardFooterProps {
  children: ReactNode;
}
export function InfoCardFooter({ children }: InfoCardFooterProps) {
  return (
    <Flex
      alignItems="center"
      bg={['ink.background-primary', '', '']}
      bottom="0"
      left="0"
      justifyContent="center"
      p="space.05"
      position={['fixed', 'unset', 'unset']}
      width="100%"
      zIndex={999}
    >
      {children}
    </Flex>
  );
}
