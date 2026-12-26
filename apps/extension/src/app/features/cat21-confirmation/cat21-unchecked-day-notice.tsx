import { Flex, styled } from 'leather-styles/jsx';

import { DAY_NOT_CHECKED_NOTICE, DAY_NOT_CHECKED_TICK } from '@shared/cat21/damaged-spend-record';

interface Cat21UncheckedDayNoticeProps {
  isTicked: boolean;
  onChange(isTicked: boolean): void;
}

/**
 * Says that the daily limit cannot be checked, with the box a person ticks to go on
 * without it. The dialog holds Approve until it is ticked.
 */
export function Cat21UncheckedDayNotice({ isTicked, onChange }: Cat21UncheckedDayNoticeProps) {
  const id = 'cat21-unchecked-day';
  return (
    <Flex direction="column" gap="space.02" data-testid="cat21-unchecked-day-notice">
      <styled.p textStyle="body.02">{DAY_NOT_CHECKED_NOTICE}</styled.p>
      <Flex gap="space.03" alignItems="flex-start">
        <styled.input
          type="checkbox"
          id={id}
          checked={isTicked}
          onChange={event => onChange(event.target.checked)}
          mt="space.01"
          cursor="pointer"
          data-testid="cat21-unchecked-day-checkbox"
        />
        <styled.label htmlFor={id} textStyle="body.02" cursor="pointer">
          {DAY_NOT_CHECKED_TICK}
        </styled.label>
      </Flex>
    </Flex>
  );
}
