import { Flex, styled } from 'leather-styles/jsx';

import { CloseIcon, IconButton } from '@leather.io/ui';

interface NotSignedNoticeProps {
  /** Why nothing was signed, null while there is nothing to say. */
  text: string | null;
  onClose(): void;
}
/** Stays on the page until the person closes it or tries again. */
export function NotSignedNotice({ text, onClose }: NotSignedNoticeProps) {
  if (!text) return null;
  return (
    <Flex
      role="alert"
      data-testid="not-signed-notice"
      alignItems="center"
      background="red.background-primary"
      border="1px solid"
      borderColor="red.border"
      color="red.action-primary-default"
      gap="space.03"
      pl="space.04"
      width="100%"
    >
      <styled.span flexGrow={1} textStyle="label.03">
        {text}
      </styled.span>
      <IconButton aria-label="Close" icon={<CloseIcon />} onClick={onClose} />
    </Flex>
  );
}
