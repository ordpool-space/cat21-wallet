import type { Money } from '@leather.io/models';

import { FormErrorMessages } from '@shared/error-messages';

/* HACK -- Cat21: only the error about too many decimals is formatted here. */

export function formatPrecisionError(num?: Money) {
  if (!num) return FormErrorMessages.CannotDeterminePrecision;
  const error = FormErrorMessages.TooMuchPrecision;
  return error.replace('{decimals}', String(num.decimals));
}
