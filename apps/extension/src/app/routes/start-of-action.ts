import { outcomeOfState } from '@shared/cat21/outcome-unknown';
import { isTxid } from '@shared/cat21/spent-outpoints';
import { RouteUrls } from '@shared/route-urls';

import { currentPageLoad, whyFromBefore } from '@app/common/page-load';

/** Where a page leads that cannot be shown, and what that page is opened with. */
interface StartOfAction {
  to: string;
  state: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The recipient and the amount of a send, as the fee page and the review page hold them, with
 * the account and the network they are for: the fee page compares those with the open ones.
 */
function sendOf(state: unknown) {
  if (!isRecord(state) || !isRecord(state.values)) return null;
  const { values, isSendingMax, madeFor } = state;
  if (typeof values.recipient !== 'string' || !('amount' in values)) return null;
  return { values, isSendingMax: isSendingMax === true, madeFor };
}

/** Whether a page's content was made since the wallet was opened or the page loaded. */
function isOfThisPageLoad(state: unknown) {
  return isRecord(state) && state.madeIn === currentPageLoad();
}

const sendForm = { to: RouteUrls.SendCryptoAssetForm.replace(':symbol', 'btc'), state: null };

/** The confirm page of a cat action: a second press after a lock would make a second one. */
function confirmPageOf(form: string) {
  return (state: unknown): StartOfAction | null => {
    if (!isRecord(state) || !isRecord(state.intent)) return { to: form, state: null };
    if (isOfThisPageLoad(state)) return null;
    const { catNumber, madeFor } = state;
    return {
      to: form,
      state: {
        startAgain: whyFromBefore(),
        // The form takes the cat only for the account and the network it was chosen in.
        ...(catNumber === undefined ? {} : { prefilledCatNumber: catNumber, madeFor }),
      },
    };
  };
}

/**
 * The pages that need what they were opened with. Each says where it leads without it, or
 * null while it can be shown. Pages that pay also need it to be made since the last lock or
 * reload; the others check everything anew at the click, or only show what is over.
 */
const startsOfAction = {
  [RouteUrls.SendBtcChooseFee]: state => (sendOf(state) ? null : sendForm),
  [RouteUrls.SendBtcConfirmation](state) {
    const send = sendOf(state);
    if (send === null) return sendForm;
    if (isOfThisPageLoad(state)) return null;
    return { to: RouteUrls.SendBtcChooseFee, state: { ...send, startAgain: whyFromBefore() } };
  },
  [RouteUrls.SentBtcTxSummary]: state =>
    (isRecord(state) && isRecord(state.txLink)) || outcomeOfState(state) === 'late'
      ? null
      : sendForm,
  [RouteUrls.SendBtcError]: state =>
    outcomeOfState(state) === 'none' ? { to: RouteUrls.Home, state: null } : null,
  [RouteUrls.IncreaseBtcFee]: state =>
    isRecord(state) && isTxid(state.txid) ? null : { to: RouteUrls.Activity, state: null },
  [RouteUrls.Cat21MintConfirm]: confirmPageOf(RouteUrls.Cat21Mint),
  [RouteUrls.Cat21TransferConfirm]: confirmPageOf(RouteUrls.Cat21Transfer),
  [RouteUrls.Cat21CreateAskConfirm]: confirmPageOf(RouteUrls.Cat21CreateAsk),
  [RouteUrls.Cat21BuyConfirm]: confirmPageOf(RouteUrls.Cat21Buy),
  // Only an agent asks for it; it reads its request by id.
  [RouteUrls.Cat21AcceptBidConfirm]: confirmPageOf(RouteUrls.Home),
} satisfies Partial<Record<RouteUrls, (state: unknown) => StartOfAction | null>>;

export type PageWithContent = keyof typeof startsOfAction;

export function startOfAction(page: PageWithContent, state: unknown) {
  return startsOfAction[page](state);
}
