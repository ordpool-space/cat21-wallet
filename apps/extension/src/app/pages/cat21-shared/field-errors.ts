type FieldErrors<Field extends string> = Record<Field, string | undefined>;

/** Why a form is not taken: a message per field, and which of those fields are merely empty. */
export interface RefusedForm<Field extends string> {
  ok: false;
  errors: FieldErrors<Field>;
  empty: readonly Field[];
}

/**
 * The messages to show under the fields. An empty field is no mistake while the
 * person still fills in the form; once a click was refused it says what is
 * missing.
 */
export function shownFieldErrors<Field extends string>(
  form: { ok: true } | RefusedForm<Field>,
  wasRefused: boolean
): Partial<FieldErrors<Field>> | null {
  if (form.ok) return null;
  if (wasRefused) return form.errors;
  const shown: Partial<FieldErrors<Field>> = { ...form.errors };
  for (const field of form.empty) shown[field] = undefined;
  return shown;
}
