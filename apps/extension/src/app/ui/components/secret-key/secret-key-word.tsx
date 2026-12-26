import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { Flex, type FlexProps, styled } from 'leather-styles/jsx';

interface SecretKeyWordProps extends FlexProps {
  word: string;
  num: number;
}
export function SecretKeyWord({ word, num }: SecretKeyWordProps) {
  return (
    <Flex
      height="2.75rem"
      width="100%"
      gap="space.01"
      px="space.03"
      bg="ink.component-background-default"
      borderRadius="xs"
      borderWidth={1}
      borderColor="ink.border-default"
      alignItems="center"
      // HACK -- Cat21: a word that is brought into view, as by a screen reader, comes to stand above
      // the buttons at the lower edge of the window. The margin of the box does not count for its text.
      scrollMarginBottom="12rem"
    >
      <styled.span width={20} color="ink.text-non-interactive">
        {num}.
      </styled.span>
      <styled.span
        color="ink.text-primary"
        data-testid={OnboardingSelectors.SecretKey}
        // HACK -- Cat21: as on the box.
        scrollMarginBottom="12rem"
      >
        {word}
      </styled.span>
    </Flex>
  );
}
