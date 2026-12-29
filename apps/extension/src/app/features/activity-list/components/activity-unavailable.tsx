import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { Box, styled } from 'leather-styles/jsx';

import { readFailureReason } from '@app/common/read-failure-reason';

interface ActivityUnavailableProps {
  /** Why the history could not be read; empty when that is not known. */
  errorMessage: string;
}

/** Stands in place of a history that could not be read, which is not an empty one. */
export function ActivityUnavailable({ errorMessage }: ActivityUnavailableProps) {
  return (
    <Box data-testid={ActivitySelectors.ActivityUnavailable}>
      <styled.p textStyle="label.02" margin="0">
        Activity unavailable
      </styled.p>
      {errorMessage && (
        <styled.p
          textStyle="caption.02"
          color="ink.text-subdued"
          margin="0"
          overflowWrap="anywhere"
        >
          Reason: {readFailureReason(errorMessage)}
        </styled.p>
      )}
    </Box>
  );
}
