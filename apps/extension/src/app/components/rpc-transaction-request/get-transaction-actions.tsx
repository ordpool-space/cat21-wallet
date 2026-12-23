import type { ButtonHTMLAttributes } from 'react';

import { HStack, styled } from 'leather-styles/jsx';

import { Button, CheckmarkIcon, SkeletonLoader } from '@leather.io/ui';

interface GetTransactionActionsArgs {
  isLoading: boolean;
  isError: boolean;
  isBroadcasting: boolean;
  isSubmitted: boolean;
  /* HACK -- Cat21: a window that cannot be approved keeps "Cancel". */
  isCancelKept?: boolean;
  /* HACK -- Cat21: names the action, and does not take it. */
  isApproveOff?: boolean;
  /* HACK -- Cat21: the handlers of "Approve", for a window whose fee can be
     calculated anew under the pointer. */
  approveProps?: Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'onKeyDown'>;
  onCancel(): void;
  onApprove(): Promise<void> | void;
}
export function getTransactionActions({
  isError,
  isLoading,
  isBroadcasting,
  isSubmitted,
  isCancelKept = false,
  isApproveOff = false,
  approveProps,
  onCancel,
  onApprove,
}: GetTransactionActionsArgs) {
  if (isLoading) {
    return [
      <SkeletonLoader key="skeleton" isLoading height="40px" />,
      <SkeletonLoader key="skeleton" isLoading height="40px" />,
    ];
  }

  // HACK -- Cat21: "Cancel" by itself, for a window that cannot be approved.
  const cancel = (
    <Button key="cancel" onClick={onCancel} fullWidth variant="outline">
      <styled.span textStyle="label.02">Cancel</styled.span>
    </Button>
  );
  /* HACK -- Cat21: Upstream:
  if (isError) return [];
  */
  if (isError) return isCancelKept ? [cancel] : [];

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
    /* HACK -- Cat21: see `cancel`. Upstream:
    <Button key="cancel" onClick={onCancel} fullWidth variant="outline">
      <styled.span textStyle="label.02">Cancel</styled.span>
    </Button>,
    */
    cancel,
    // HACK -- Cat21: upstream has no `disabled` and no `approveProps`.
    <Button
      type="submit"
      key="approve"
      onClick={onApprove}
      disabled={isApproveOff}
      fullWidth
      {...approveProps}
    >
      <styled.span textStyle="label.02">Approve</styled.span>
    </Button>,
  ];
}
