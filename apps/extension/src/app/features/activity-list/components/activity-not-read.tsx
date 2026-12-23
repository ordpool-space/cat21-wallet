import { Stack, styled } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

interface ActivityNotReadProps {
  onRetry(): void;
}

/* HACK -- Cat21: the activity tab when the activity could not be read. */
export function ActivityNotRead({ onRetry }: ActivityNotReadProps) {
  return (
    <Stack
      gap="space.04"
      alignItems="center"
      py="space.07"
      px="space.05"
      data-testid="activity-not-read"
    >
      <styled.p textStyle="body.02" textAlign="center">
        Your activity could not be read.
      </styled.p>
      <Button variant="outline" onClick={() => onRetry()} data-testid="activity-not-read-retry">
        Try again
      </Button>
    </Stack>
  );
}
