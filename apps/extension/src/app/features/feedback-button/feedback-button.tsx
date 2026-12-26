import { Box, Flex, Stack, styled } from 'leather-styles/jsx';

import { Button, MegaphoneIcon } from '@leather.io/ui';

import { issuesPageUrl, neverSendSecretKeyText } from '@shared/issues-page';

import { useThemeSwitcher } from '@app/common/theme-provider';
import { openInNewTab } from '@app/common/utils/open-in-new-tab';

export function FeedbackButton() {
  const { theme } = useThemeSwitcher();
  return (
    <Button
      _hover={{ bg: 'ink.background-secondary' }}
      bg="ink.background-primary"
      variant="ghost"
      size="sm"
      // HACK -- Cat21: the button is as high as its two lines and their padding.
      height="auto"
      py="space.02"
      /* HACK -- Cat21: the button stands below the page's content and covers
         none of it. Upstream:
      pos="fixed"
      bottom="space.04"
      right="space.04"
      left="auto"
      top="auto"
      */
      alignSelf="center"
      mt="space.05"
      mb="space.06"
      boxShadow={
        theme === 'light'
          ? '0px 12px 24px 0px rgba(18, 16, 15, 0.08), 0px 4px 8px 0px rgba(18, 16, 15, 0.08), 0px 0px 2px 0px rgba(18, 16, 15, 0.08);'
          : undefined
      }
      filter={
        theme === 'dark'
          ? 'drop-shadow(0px 12px 24px rgba(247, 245, 243, 0.08)) drop-shadow(0px 4px 8px rgba(247, 245, 243, 0.08)) drop-shadow(0px 0px 2px rgba(247, 245, 243, 0.50));'
          : undefined
      }
      // HACK -- Cat21: Upstream:
      // zIndex={9}
      // HACK -- Cat21: feedback goes to the issues page, like Help. Upstream:
      // onClick={openFeedbackSheet}
      onClick={() => {
        openInNewTab(issuesPageUrl);
      }}
    >
      <Flex>
        <Box mr="space.01" mt="2px">
          <MegaphoneIcon variant="small" />
        </Box>
        <Stack gap="space.00" alignItems="flex-start">
          <styled.span>Give feedback</styled.span>
          <styled.span textStyle="caption.01" color="ink.text-subdued">
            {neverSendSecretKeyText}
          </styled.span>
        </Stack>
      </Flex>
    </Button>
  );
}
