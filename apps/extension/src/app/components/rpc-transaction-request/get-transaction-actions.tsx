import { HStack, styled } from 'leather-styles/jsx';

import { Button, CheckmarkIcon, SkeletonLoader } from '@leather.io/ui';

interface GetTransactionActionsArgs {
  isLoading: boolean;
  isError: boolean;
  isBroadcasting: boolean;
  isSubmitted: boolean;
  /* HACK -- Cat21: names the action, and does not take it. */
  isApproveOff?: boolean;
  onCancel(): void;
  onApprove(): Promise<void> | void;
}
export function getTransactionActions({
  isError,
  isLoading,
  isBroadcasting,
  isSubmitted,
  isApproveOff = false,
  onCancel,
  onApprove,
}: GetTransactionActionsArgs) {
  if (isLoading) {
    return [
      <SkeletonLoader key="skeleton" isLoading height="40px" />,
      <SkeletonLoader key="skeleton" isLoading height="40px" />,
    ];
  }

  if (isError) return [];

  if (isBroadcasting) {
    return [
      <Button key="submitting" fullWidth aria-busy disabled>
        Submitting...
      </Button>,
    ];
  }

  if (isSubmitted) {
    return [
      <Button key="submitting" bg="green.action-primary-default" fullWidth disabled>
        <HStack justifyContent="center" alignItems="center" gap="space.02">
          <CheckmarkIcon color="ink.text-primary" variant="small" />
          <styled.span textStyle="label.02">Submitted</styled.span>
        </HStack>
      </Button>,
    ];
  }

  return [
    <Button key="cancel" onClick={onCancel} fullWidth variant="outline">
      <styled.span textStyle="label.02">Cancel</styled.span>
    </Button>,
    // HACK -- Cat21: upstream has no `disabled`.
    <Button type="submit" key="approve" onClick={onApprove} disabled={isApproveOff} fullWidth>
      <styled.span textStyle="label.02">Approve</styled.span>
    </Button>,
  ];
}
