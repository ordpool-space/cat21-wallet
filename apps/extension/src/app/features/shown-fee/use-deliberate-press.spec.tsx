// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToastsProvider } from '@app/features/toasts/toasts-provider';
import { useToast } from '@app/features/toasts/use-toast';

import { useDeliberatePress } from './use-deliberate-press';

const onPress = vi.fn();

function Approve({ shown }: { shown: string }) {
  const { isHeld, pressProps } = useDeliberatePress(shown);
  return (
    <button disabled={isHeld} {...pressProps(onPress)}>
      Approve
    </button>
  );
}
function button() {
  return screen.getByRole<HTMLButtonElement>('button');
}
function pass(ms: number) {
  act(() => void vi.advanceTimersByTime(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
  onPress.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a button that approves what is on the screen', () => {
  it('is off for one second when the screen opens, and after every change', () => {
    const { rerender } = render(<Approve shown="one" />);
    for (const shown of ['one', 'two', 'one']) {
      rerender(<Approve shown={shown} />);
      expect(button().disabled).toBe(true);
      pass(999);
      expect(button().disabled).toBe(true);
      pass(1);
      expect(button().disabled).toBe(false);
    }
  });

  it('takes the first click of a series and none that follows', () => {
    render(<Approve shown="one" />);
    pass(1_000);
    fireEvent.click(button(), { detail: 2 });
    fireEvent.click(button(), { detail: 3 });
    expect(onPress).not.toHaveBeenCalled();
    fireEvent.click(button(), { detail: 1 });
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('takes a key pressed and not a key held', () => {
    render(<Approve shown="one" />);
    pass(1_000);
    // A browser clicks the button for a keydown whose default is not prevented.
    expect(fireEvent.keyDown(button(), { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(button(), { key: 'Enter' })).toBe(true);
  });

  it('is off for one second at every message that stays, and when it goes', () => {
    function Page() {
      const { keep, closeKept } = useToast();
      return (
        <>
          <Approve shown="one" />
          <i title="tell" onClick={() => keep({ message: 'Sent', txids: [], sentFrom: 'a' })} />
          <i title="close" onClick={closeKept} />
        </>
      );
    }
    render(<Page />, { wrapper: ToastsProvider });
    pass(1_000);
    fireEvent.click(button(), { detail: 1 });
    expect(onPress).toHaveBeenCalledTimes(1);
    for (const change of ['tell', 'tell', 'close']) {
      fireEvent.click(screen.getByTitle(change));
      expect(button().disabled).toBe(true);
      fireEvent.click(button(), { detail: 1 });
      pass(999);
      expect(button().disabled).toBe(true);
      pass(1);
      expect(button().disabled).toBe(false);
    }
    // The click before the message counted, none of those in the seconds after one.
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
