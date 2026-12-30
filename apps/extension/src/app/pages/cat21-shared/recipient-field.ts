interface RecipientField {
  address: string;
  error: string | undefined;
}

/** The recipient of a cat form, trimmed. The address itself is checked by the SDK gate. */
export function parseRecipientField(raw: string): RecipientField {
  const address = raw.trim();
  return { address, error: address === '' ? 'Recipient address is required' : undefined };
}
