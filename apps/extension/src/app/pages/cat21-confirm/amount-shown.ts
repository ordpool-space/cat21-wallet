import {
  type CostLineModel,
  type ProceedsLineModel,
  tipHoldsApprove,
} from '@app/features/cat21-confirmation/cat21-cost-line.model';

import type { DeclaredCat21Intent } from './declared-cat21-intent';

/** The finished amounts on the window, each null while there is none. */
interface AmountsShown {
  /** What the person pays, worked out from the very transaction Approve signs, its fee included. */
  costLine: CostLineModel | null;
  /** What the person receives: of a sale at the value of the cat's coin, of a bid as validated. */
  proceeds: ProceedsLineModel | null;
}

/**
 * Whether the window shows the amount of its action. The one rule for every
 * kind of action: Approve is on only while it does (`approveDisabled` in
 * cat21-confirm-route.tsx). An estimate, a placeholder or the amount of another
 * preview is none.
 */
export function isAmountShown(action: DeclaredCat21Intent, shown: AmountsShown): boolean {
  switch (action.kind) {
    case 'mint':
    case 'transfer':
    case 'place_bid':
      return shown.costLine !== null;
    case 'create_ask':
    case 'accept_bid':
      return shown.proceeds !== null;
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

/** Why Approve is off while the amount is not shown, for a window that says nothing else about it. */
export function amountMissingReason(
  action: DeclaredCat21Intent,
  {
    catReadFailed,
    bidRefusal,
  }: {
    catReadFailed: boolean;
    /** What an accept of the bid is refused for, as a sentence. */
    bidRefusal: string | null;
  }
): string {
  if (action.intent.mode === 'autonomous') {
    return 'This request is confirmed by itself within your spending limits, not with this button.';
  }
  if (tipHoldsApprove(action.intent, null)) {
    return 'This mint pays a tip, and what it costs could not be worked out, so it cannot be approved. Try again in a moment.';
  }
  if (action.kind === 'accept_bid' && bidRefusal !== null) return bidRefusal;
  if (action.kind === 'create_ask' || action.kind === 'accept_bid') {
    return catReadFailed
      ? 'What you receive is not known yet, because the cat could not be read. This window tries again by itself, so you can leave it open.'
      : 'What you receive could not be worked out, so this cannot be approved. Close the window and start again.';
  }
  return 'What this costs could not be worked out, so it cannot be approved. Close the window and start again.';
}
