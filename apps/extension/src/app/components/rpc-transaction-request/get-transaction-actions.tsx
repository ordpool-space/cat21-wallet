import { HStack, styled } from 'leather-styles/jsx';

import { Button, CheckmarkIcon, SkeletonLoader } from '@leather.io/ui';

import { ApproveButton } from '@app/features/shown-fee/approve-button';

interface GetTransactionActionsArgs {
  isLoading: boolean;
  isError: boolean;
  isBroadcasting: boolean;
  isSubmitted: boolean;
  /* HACK -- Cat21: a window that cannot be approved keeps "Cancel". */
  isCancelKept?: boolean;
  /* HACK -- Cat21: names the action, and does not take it. */
  isApproveOff?: boolean;
  /* HACK -- Cat21: the id of the sentence that says why "Approve" is off. */
  approveDescribedBy?: string;
  /* HACK -- Cat21: what "Approve" approves (`textOfShown`). */
  shown: string;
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
  approveDescribedBy,
  shown,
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
    // HACK -- Cat21: takes a deliberate press only. Upstream:
    // <Button type="submit" key="approve" onClick={onApprove} fullWidth>
    <ApproveButton
      type="submit"
      key="approve"
      shown={shown}
      onApprove={onApprove}
      disabled={isApproveOff}
      aria-describedby={approveDescribedBy}
      fullWidth
    >
      <styled.span textStyle="label.02">Approve</styled.span>
    </ApproveButton>,
  ];
}
