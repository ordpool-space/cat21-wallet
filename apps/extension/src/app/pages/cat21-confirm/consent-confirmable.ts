import type { DeclaredCat21Intent } from './declared-cat21-intent';

/**
 * Whether the person in this confirm dialog may confirm what leaves with the
 * coin (the SDK's `AssetConsentRequest`): a transfer or the seller's accept
 * in manual mode, whichever transport delivered the request, since the
 * person's click in this dialog is the only source of the confirmation. An
 * autonomous request never shows a box and reads the coin strictly.
 */
export function consentConfirmable(declared: DeclaredCat21Intent | null): boolean {
  if (declared == null || declared.intent.mode === 'autonomous') return false;
  return declared.kind === 'transfer' || declared.kind === 'accept_bid';
}
