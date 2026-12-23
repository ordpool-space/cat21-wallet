import { useCallback, useRef } from 'react';

import type { FormikProps } from 'formik';

import { lookupCatIdByNumber } from './cat-number-field';

/**
 * The lookup between "Review" and the review page. `form` goes to Formik's
 * `innerRef`; `lookUp` answers null when the form is gone or its fields hold
 * something else than what was submitted, and then nothing goes on.
 */
export function useCatLookup<Values>() {
  const form = useRef<FormikProps<Values>>(null);
  const lookUp = useCallback(async (submitted: Values, catNumber: number) => {
    const cat = await lookupCatIdByNumber(catNumber);
    // Formik keeps the same object until a field changes.
    return form.current?.values === submitted ? cat : null;
  }, []);
  return { form, lookUp };
}
