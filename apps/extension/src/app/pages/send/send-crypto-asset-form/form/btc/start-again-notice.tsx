import { Stack } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { FormError } from '@app/components/form-error';

interface StartAgainNoticeProps {
  /** Why the send on this page is of no use any more. */
  text: string;
  onStartAgain(): void;
}
export function StartAgainNotice({ text, onStartAgain }: StartAgainNoticeProps) {
  return (
    <Stack gap="space.03" pt="space.04">
      <FormError text={text} />
      <Button variant="outline" onClick={onStartAgain}>
        Start again
      </Button>
    </Stack>
  );
}
