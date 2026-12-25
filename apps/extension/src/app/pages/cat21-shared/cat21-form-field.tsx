import { type ChangeEvent } from 'react';

import { Flex, styled } from 'leather-styles/jsx';

import { asTyped } from '@app/common/as-typed';
import { ErrorLabel } from '@app/components/error-label';

/**
 * Shared form field for the four cat21 form pages (mint / transfer /
 * create-ask / agent-policy wizard). The superset shape supports
 * a plain text/number input, a multi-line textarea, and a checkbox.
 *
 * Kept in `pages/cat21-shared/` because all four forms have the same
 * visual language and the label / error / border styling stays
 * identical across them. A divergence will require splitting; today
 * the unified shape is the right level of abstraction.
 */
interface Cat21FormFieldProps {
  label: string;
  name: string;
  type?: 'text' | 'number' | 'checkbox';
  /** `any` for a number that may be fractional (a fee rate); the browser's default step of 1 would refuse 2.5 on a native submit. */
  step?: 'any';
  as?: 'textarea';
  value?: string;
  checked?: boolean;
  onChange(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void;
  error?: string;
}

export function Cat21FormField(props: Cat21FormFieldProps) {
  const { label, name, type, step, as, value, checked, onChange, error } = props;
  // A checkbox sits in front of its label on one row, as a checkbox list does;
  // in the column below it would stretch and float under the label.
  if (type === 'checkbox') {
    return (
      <Flex direction="column" gap="space.01">
        <Flex alignItems="center" gap="space.02">
          <styled.input
            id={name}
            name={name}
            type="checkbox"
            checked={checked}
            onChange={onChange}
          />
          <styled.label htmlFor={name} textStyle="label.02">
            {label}
          </styled.label>
        </Flex>
        {error ? <ErrorLabel>{error}</ErrorLabel> : null}
      </Flex>
    );
  }
  return (
    <Flex direction="column" gap="space.01">
      <styled.label htmlFor={name} textStyle="label.02">
        {label}
      </styled.label>
      {as === 'textarea' ? (
        <styled.textarea
          {...asTyped}
          id={name}
          name={name}
          value={value}
          onChange={onChange}
          rows={3}
          width="100%"
          padding="space.02"
          borderColor="ink.border-default"
          borderWidth="1px"
          borderRadius="xs"
        />
      ) : (
        <styled.input
          {...asTyped}
          id={name}
          name={name}
          type={type ?? 'text'}
          step={step}
          value={value}
          onChange={onChange}
          padding="space.02"
          borderColor="ink.border-default"
          borderWidth="1px"
          borderRadius="xs"
        />
      )}
      {error ? <ErrorLabel>{error}</ErrorLabel> : null}
    </Flex>
  );
}
