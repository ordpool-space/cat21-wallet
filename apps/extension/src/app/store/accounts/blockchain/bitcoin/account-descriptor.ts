const descriptorFunctions = { p2wpkh: 'wpkh', p2tr: 'tr' };

/**
 * The descriptor an account's addresses are scanned by. The address scan
 * remembers its results under this string, so every reader builds it here.
 */
export function accountDescriptor(
  paymentType: keyof typeof descriptorFunctions,
  keychain: { publicExtendedKey: string }
): string {
  return `${descriptorFunctions[paymentType]}(${keychain.publicExtendedKey})`;
}
