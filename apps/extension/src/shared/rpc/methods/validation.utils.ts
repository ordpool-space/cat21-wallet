import { z } from 'zod';
import { fromError } from 'zod-validation-error';

export const RpcErrorMessage = {
  InvalidParams: 'Invalid parameters',
  NullOrigin: 'Origin is null',
  UndefinedParams: 'Undefined parameters',
  UserRejectedOperation: 'User rejected request',
  UndefinedTransaction: 'Error generating unsigned transaction',
  UnsignedTransaction: 'Error signing transaction',
  BroadcastError: 'Error broadcasting transaction',
  DisallowedSighash:
    'Request rejected: an input to sign uses a sighash type not covered by allowedSighash',
  /* HACK -- Cat21: the wallet's own answers to signPsbt and sendTransfer. None says which
   * coin, asset or address was the reason; the person reads that in the window. */
  RefusedByWallet: 'The wallet returned no signature for this request.',
  ClosedBeforeSigning:
    'The wallet window was closed before the transaction was signed. Nothing was signed.',
  NotSent: 'The transaction was not sent.',
  ClosedBeforeSending:
    'The wallet window was closed before the transaction was sent. The transaction was not sent.',
  ClosedWhileSending:
    'The wallet window was closed while the transaction was being sent. It is not known whether it was sent.',
  WindowNotOpened: 'The wallet window could not be opened.',
  SendingOutcomeUnknown: 'It is not known whether the transaction was sent.',
} as const;

// HACK -- Cat21: an account index is a position in the wallet, never below 0.
// Upstream:
// export const accountSchema = z.number().int();
export const accountSchema = z.number().int().nonnegative();

export function validateRpcParams(obj: unknown, validator: z.ZodSchema) {
  try {
    validator.parse(obj);
    return true;
  } catch {
    return false;
  }
}

export function getRpcParamErrors(obj: unknown, validator: z.ZodTypeAny) {
  try {
    validator.parse(obj);
    return [];
  } catch (e) {
    if (e instanceof z.ZodError) return [e];
    return [];
  }
}

export function formatValidationErrors(errors: z.ZodError[]) {
  return errors
    .map(error => fromError(error))
    .join('. ')
    .trim();
}

export function getRpcParamErrorsFormatted(obj: unknown, validator: z.ZodTypeAny) {
  return formatValidationErrors(getRpcParamErrors(obj, validator));
}
