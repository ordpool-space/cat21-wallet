import type { ReactNode } from 'react';

import { styled } from 'leather-styles/jsx';

interface FormFieldsProps {
  /** Every field inside is off, for as long as what they held is being worked on. */
  isOff: boolean;
  children: ReactNode;
}

export function FormFields({ isOff, children }: FormFieldsProps) {
  return (
    <styled.fieldset
      disabled={isOff}
      display="flex"
      flexDirection="column"
      gap="space.04"
      minWidth="0"
      m="0"
      p="0"
      border="none"
    >
      {children}
    </styled.fieldset>
  );
}
