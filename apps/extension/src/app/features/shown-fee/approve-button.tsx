import { Button, type ButtonProps } from '@leather.io/ui';

import { useDeliberatePress } from './use-deliberate-press';

interface ApproveButtonProps extends Omit<ButtonProps, 'autoFocus' | 'onClick' | 'onKeyDown'> {
  /** Everything on the screen that this button approves (`textOfShown`). */
  shown: string;
  onApprove(): unknown;
}

/**
 * The button that approves something for a site, an agent or the person: it takes
 * a deliberate press only (`useDeliberatePress`). Its second starts when it turns
 * on, so a button that waits for a read, a tick or a signature is held after that.
 */
export function ApproveButton({ shown, onApprove, disabled, ...button }: ApproveButtonProps) {
  const isBusy = button['aria-busy'] === true || button['aria-busy'] === 'true';
  const { isHeld, pressProps } = useDeliberatePress(disabled || isBusy ? null : shown);
  return <Button {...button} disabled={disabled || isHeld} {...pressProps(onApprove)} />;
}
