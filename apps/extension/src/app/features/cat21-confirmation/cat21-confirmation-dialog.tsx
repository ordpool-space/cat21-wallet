import { type ReactNode, useState } from 'react';

import { Flex, styled } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { ErrorLabel } from '@app/components/error-label';
import { ButtonRow, Content } from '@app/components/layout';
import { ApproveButton } from '@app/features/shown-fee/approve-button';
import { textOfShown } from '@app/features/shown-fee/text-of-shown';

import type { Cat21ConfirmationCopy } from './cat21-confirmation-copy';
import { cat21ConfirmationRows } from './cat21-confirmation-rows.recipe';
import { shownAssetText } from './shown-asset-text';

/**
 * A counterparty address (the seller's payout a bid pays) that arrived from an ask.
 * The person has nothing to compare it against, so it shows truncated by
 * default; "Show full" reveals the full grouped form, wrapping, still
 * byte-complete. Local state only: never touches the signed intent.
 */
function RevealAddressRow(props: {
  label: string;
  truncated: string;
  full: string;
  testId: string;
}) {
  const { label, truncated, full, testId } = props;
  const [shown, setShown] = useState(false);
  const values = cat21ConfirmationRows();
  return (
    <Flex direction="column" gap="space.01">
      <styled.span textStyle="label.02" color="ink.text-subdued">
        {label}
      </styled.span>
      {shown ? (
        <styled.span className={values.identifier} wordBreak="break-word" data-testid={testId}>
          {full}
        </styled.span>
      ) : (
        <Flex justifyContent="space-between" gap="space.04" alignItems="baseline">
          <styled.span className={values.identifier} data-testid={testId}>
            {truncated}
          </styled.span>
          <styled.button
            type="button"
            onClick={() => setShown(true)}
            textStyle="label.02"
            textDecoration="underline"
            cursor="pointer"
            flexShrink={0}
            data-testid={`${testId}-reveal`}
          >
            Show full
          </styled.button>
        </Flex>
      )}
    </Flex>
  );
}

interface Cat21ConfirmationDialogProps {
  /** Result of `makeCat21ConfirmationCopy(intent, catNumber)`. */
  copy: Cat21ConfirmationCopy;
  /**
   * The cat this action touches, drawn locally as an SVG data URI. Shown so the
   * user visually confirms WHICH cat before selling / sending / bidding. Absent
   * for mint (no cat yet) or when the cat cannot be drawn.
   */
  catImageSrc?: string;
  /** What the person pays and the size, rendered under the rows. Absent when
   * the action funds nothing or no transaction is simulated yet. */
  costLine?: ReactNode;
  /** Funding-safety notice, rendered between the rows and the buttons. Absent on
   * a clean funding. */
  fundingNotice?: ReactNode;
  /** What cannot be checked, with the box that confirms it, under the funding notice. */
  uncheckedNotice?: ReactNode;
  /** Gate the approve button when funding can't proceed; the reason is in
   * `fundingNotice`. Reject stays enabled. */
  approveDisabled?: boolean;
  /** Why the approve button is off, said right above the buttons; null when nothing is to say there. */
  approveHeldReason?: string | null;
  /** Reads again what `approveHeldReason` waits for; null when a read cannot change it. */
  onTryAgain?: (() => void) | null;
  /** What the slots above show of the action (`textOfShown`), without a price in fiat. */
  shown: string;
  /** Called when the user clicks the approve button. */
  onApprove(): void;
  /** Called when the user clicks the reject button. */
  onReject(): void;
  /** Disables both buttons while a sign/broadcast roundtrip is in flight. */
  isSubmitting?: boolean;
  /**
   * Error message to surface above the buttons. Set this from the
   * container when the dispatcher rejects (typed denial, broadcast
   * failure, etc.). The dialog stays open so the user can cancel or
   * retry by clicking approve again.
   */
  submitError?: string | null;
  /** The full value the error names in short (a refused address), on hover. */
  submitErrorTitle?: string | null;
  /** Opens the limits page while a limit the person lifts there is named; null otherwise. */
  onOpenLimits: (() => void) | null;
  /** The intent came from an agent over the wallet's bridge, not from the person's click. */
  requestedByAgent?: boolean;
  /**
   * The agent has its one answer: the values stay readable, nothing is approved any more and
   * only Close is left.
   */
  isAgentAnswered?: boolean;
  /** What it says instead with `isAgentAnswered` once the agent surely got nothing in time. */
  agentGoneText?: string | null;
}

/**
 * Generic Cat21 confirmation popup body. Renders the copy produced by
 * `makeCat21ConfirmationCopy`: the four flavours (mint / transfer /
 * create-ask / accept-bid) share this presentational shell, only
 * the inbound `copy` struct differs.
 *
 * Composition responsibility:
 *   - Caller owns route + intent resolution. The dialog is a pure
 *     prop-driven shell, so it works equally well from the address-bar
 *     route + a future deep-linked sheet pattern.
 *   - Caller owns approve/reject side effects (dispatcher call,
 *     navigation, analytics).
 *   - Dialog renders title, paragraphs, definition-list rows, action
 *     buttons. That's it.
 */
interface IntroWithWhyProps {
  paragraphs: string[];
}

/**
 * One sentence under the title (FORM-CONCEPT); the rest behind one "Why?"
 * disclosure, so the dialog stays short and nothing is lost.
 */
function IntroWithWhy({ paragraphs }: IntroWithWhyProps) {
  const [open, setOpen] = useState(false);
  const [first, ...rest] = paragraphs;
  return (
    <>
      <styled.p textStyle="body.02" data-testid="cat21-confirmation-intro">
        {first}
      </styled.p>
      {rest.length === 0 ? null : (
        <>
          <styled.button
            type="button"
            textStyle="caption.01"
            textDecoration="underline"
            alignSelf="flex-start"
            cursor="pointer"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            data-testid="cat21-confirmation-why-toggle"
          >
            Why?
          </styled.button>
          {open
            ? rest.map((paragraph, idx) => (
                <styled.p key={idx} textStyle="body.02" data-testid="cat21-confirmation-why">
                  {paragraph}
                </styled.p>
              ))
            : null}
        </>
      )}
    </>
  );
}

export function Cat21ConfirmationDialog(props: Cat21ConfirmationDialogProps) {
  const {
    copy,
    catImageSrc,
    costLine,
    fundingNotice,
    uncheckedNotice,
    approveDisabled: isHeld,
    approveHeldReason,
    onTryAgain,
    shown,
    onApprove,
    onReject,
    isSubmitting,
    submitError,
    submitErrorTitle,
    onOpenLimits,
    requestedByAgent,
    isAgentAnswered = false,
    agentGoneText = null,
  } = props;
  const approveDisabled = isHeld || isAgentAnswered;
  const rowValues = cat21ConfirmationRows();
  return (
    <Content>
      <Flex direction="column" gap="space.05" px="space.05">
        {requestedByAgent ? (
          <styled.p
            textStyle="caption.01"
            color="ink.text-subdued"
            data-testid="cat21-confirmation-requested-by-agent"
          >
            Requested by your agent
          </styled.p>
        ) : null}
        <styled.h1 textStyle="heading.03" data-testid="cat21-confirmation-title">
          {copy.title}
        </styled.h1>
        {catImageSrc ? (
          <styled.img
            src={catImageSrc}
            alt={copy.title}
            data-testid="cat21-confirmation-cat-image"
            alignSelf="center"
            width="120px"
            height="120px"
            borderRadius="sm"
            backgroundColor="ink.background-secondary"
          />
        ) : null}
        <Flex direction="column" gap="space.03">
          <IntroWithWhy paragraphs={copy.paragraphs} />
        </Flex>
        <Flex
          direction="column"
          gap="space.02"
          borderTopWidth="1px"
          borderTopColor="ink.border-default"
          pt="space.04"
          data-testid="cat21-confirmation-rows"
        >
          {copy.rows.map((row, idx) => {
            const testId = `cat21-confirmation-row-${row.label.toLowerCase().replace(/\s+/u, '-')}`;
            // A `verify` row is a destination address the person commits
            // value to. It renders on its own line, full and left-aligned,
            // wrapping at the 4-char group boundaries so every character is
            // on screen: address poisoning forges only the head and tail,
            // and a truncated head…tail rendering hides the swapped middle.
            if (row.verify) {
              return (
                <Flex key={idx} direction="column" gap="space.01">
                  <styled.span textStyle="label.02" color="ink.text-subdued">
                    {row.label}
                  </styled.span>
                  <styled.span
                    className={rowValues.identifier}
                    wordBreak="break-word"
                    data-testid={testId}
                  >
                    {row.value}
                  </styled.span>
                </Flex>
              );
            }
            // A `reveal` row is a counterparty address from an ask: truncated
            // by default (nothing to compare it against), full form on demand.
            if (row.reveal) {
              return (
                <RevealAddressRow
                  key={idx}
                  label={row.label}
                  truncated={row.value}
                  full={row.reveal}
                  testId={testId}
                />
              );
            }
            return (
              <Flex key={idx} justifyContent="space-between" gap="space.05">
                <styled.span textStyle="label.02" color="ink.text-subdued">
                  {row.label}
                </styled.span>
                <styled.span
                  className={row.identifier ? rowValues.identifier : rowValues.amount}
                  textAlign="right"
                  title={row.title}
                  data-testid={testId}
                >
                  {row.value}
                </styled.span>
              </Flex>
            );
          })}
        </Flex>
        {costLine}
        {fundingNotice || uncheckedNotice ? (
          // Off as a whole once the agent has its answer: no pick, no tick and no new read.
          <styled.fieldset disabled={isAgentAnswered} display="contents">
            {fundingNotice}
            {uncheckedNotice}
          </styled.fieldset>
        ) : null}
        {submitError ? (
          <ErrorLabel
            data-testid="cat21-confirmation-error"
            title={submitErrorTitle ?? undefined}
            overflowWrap="anywhere"
          >
            {shownAssetText(submitError)}
          </ErrorLabel>
        ) : null}
        {isAgentAnswered ? (
          <styled.p textStyle="body.02" data-testid="cat21-confirmation-agent-answered">
            {agentGoneText ??
              'The agent already has its answer to this request, so nothing more happens here.'}
          </styled.p>
        ) : null}
        {onOpenLimits ? (
          <Button
            variant="ghost"
            type="button"
            onClick={onOpenLimits}
            data-testid="cat21-confirmation-open-limits"
          >
            Open your spending limits
          </Button>
        ) : null}
        {approveHeldReason && !isAgentAnswered ? (
          <styled.p textStyle="body.02" data-testid="cat21-confirmation-held">
            {approveHeldReason}
          </styled.p>
        ) : null}
        {onTryAgain && !isAgentAnswered ? (
          <styled.button
            type="button"
            onClick={onTryAgain}
            textStyle="label.02"
            textDecoration="underline"
            cursor="pointer"
            alignSelf="flex-start"
            data-testid="cat21-confirmation-try-again"
          >
            Try again
          </styled.button>
        ) : null}
        <ButtonRow flexDirection="row" pt="space.05">
          <Button
            variant="outline"
            flexGrow={1}
            onClick={onReject}
            disabled={isSubmitting}
            type="button"
            data-testid="cat21-confirmation-reject"
          >
            {isAgentAnswered ? 'Close' : copy.rejectButtonLabel}
          </Button>
          <ApproveButton
            // Outlined once an error shows: a solid button under a red "you
            // can't continue" reads as a confident "go" it is not. An error a
            // retry can fix leaves it live; a held action (funding, a policy
            // refusal) disables it, drawn faded so it does not read like
            // Cancel beside it.
            variant={submitError || approveDisabled ? 'outline' : 'solid'}
            opacity={approveDisabled ? 0.4 : 1}
            cursor={approveDisabled ? 'not-allowed' : 'pointer'}
            flexGrow={1}
            disabled={isSubmitting || approveDisabled}
            type="button"
            data-testid="cat21-confirmation-approve"
            shown={textOfShown([copy, catImageSrc, submitError, shown])}
            onApprove={onApprove}
          >
            {copy.approveButtonLabel}
          </ApproveButton>
        </ButtonRow>
      </Flex>
    </Content>
  );
}
