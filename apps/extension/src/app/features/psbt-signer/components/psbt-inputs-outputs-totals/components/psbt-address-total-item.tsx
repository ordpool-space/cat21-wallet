import { Box, HStack, styled } from 'leather-styles/jsx';

import { BtcAvatarIcon, CopyIcon, Flag, Link } from '@leather.io/ui';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { BasicTooltip } from '@app/ui/components/tooltip/basic-tooltip';

interface PsbtAddressTotalItemProps {
  hoverLabel?: string;
  image?: React.JSX.Element;
  subtitle?: string;
  // HACK -- Cat21: the value in dollars stands behind the amount, in `value`. Upstream:
  // subValue?: string;
  title?: string;
  value: string;
  valueAction?(): void;
}
export function PsbtAddressTotalItem({
  hoverLabel,
  image,
  subtitle,
  // HACK -- Cat21: see PsbtAddressTotalItemProps. Upstream:
  // subValue,
  title,
  value,
  valueAction,
}: PsbtAddressTotalItemProps) {
  const { onCopy, hasCopied } = useClipboard(hoverLabel ?? '');

  return (
    <Flag img={image ? image : <BtcAvatarIcon />} mt="space.05" spacing="space.04" width="100%">
      {/* HACK -- Cat21: an amount that does not fit beside the label has its own line. Upstream:
      <HStack alignItems="center" justifyContent="space-between"> */}
      <HStack alignItems="center" flexWrap="wrap" justifyContent="space-between">
        <styled.span textStyle="label.01">{title ? title : 'Bitcoin'}</styled.span>
        {valueAction ? (
          <Link onClick={valueAction}>{value}</Link>
        ) : (
          // HACK -- Cat21: takes the room beside the label and wraps before its value in dollars.
          // Its smallest width is the amount in one piece. Upstream:
          // <styled.span textStyle="label.01">{value}</styled.span>
          <styled.span textStyle="label.01" textAlign="right" width="min-content" flexGrow={1}>
            {value}
          </styled.span>
        )}
      </HStack>
      <HStack alignItems="center" justifyContent="space-between">
        {subtitle ? (
          // HACK -- Cat21: room between the address and its copy sign. Upstream:
          // <HStack gap="space.01">
          <HStack gap="space.02">
            <styled.span mr="space.01" textStyle="caption.01">
              {subtitle}
            </styled.span>
            <BasicTooltip
              disabled={!hoverLabel}
              label={hasCopied ? 'Copied!' : hoverLabel}
              side="bottom"
            >
              <Box display="flex">
                <Link onClick={onCopy} variant="text">
                  {hoverLabel ? <CopyIcon /> : null}
                </Link>
              </Box>
            </BasicTooltip>
          </HStack>
        ) : null}
        {/* HACK -- Cat21: no second line for the value in dollars. Upstream:
        {subValue ? (
          <styled.span mr="space.01" textStyle="caption.01">
            {subValue}
          </styled.span>
        ) : null} */}
      </HStack>
    </Flag>
  );
}
