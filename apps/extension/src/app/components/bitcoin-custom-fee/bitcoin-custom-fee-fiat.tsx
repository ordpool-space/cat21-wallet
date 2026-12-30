import { Flex, styled } from 'leather-styles/jsx';

interface BitcoinCustomFeeFiatProps {
  // HACK -- Cat21: with its unit. Upstream: feeInBtc: string;
  feeAmount: string;
  fiatFeeValue: string;
}

export function BitcoinCustomFeeFiat({ feeAmount, fiatFeeValue }: BitcoinCustomFeeFiatProps) {
  return (
    <Flex justifyContent="space-between">
      <styled.span color="ink.text-subdued" textStyle="body.02">
        {fiatFeeValue}
      </styled.span>
      <styled.span color="ink.text-subdued" textStyle="body.02">
        {feeAmount}
      </styled.span>
    </Flex>
  );
}
