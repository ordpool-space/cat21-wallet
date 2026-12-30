import { useEffect, useRef } from 'react';

/** Calls `onChange` when the dialog starts to refuse its request and when it stops. */
export function useTellRefusal(
  isRefused: boolean,
  onChange: ((isRefused: boolean) => void) | undefined
) {
  const told = useRef(false);
  useEffect(() => {
    if (told.current === isRefused) return;
    told.current = isRefused;
    onChange?.(isRefused);
  });
}
