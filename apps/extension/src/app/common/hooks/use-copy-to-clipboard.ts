import { useEffect, useRef, useState } from 'react';

interface UiClipboard {
  value: string;
  /** HACK -- Cat21: says whether the browser copied. */
  onCopy(): boolean;
  hasCopied: boolean;
}

function copyToClipboard(value: string) {
  const el = document.createElement('textarea');
  el.value = value;
  el.setAttribute('readonly', '');
  el.style.position = 'absolute';
  el.style.left = '-9999px';
  document.body.appendChild(el);

  const curSelection = document.getSelection();
  const selected = curSelection && curSelection.rangeCount > 0 ? curSelection.getRangeAt(0) : false;
  el.select();

  // HACK -- Cat21: see `onCopy`. Upstream: document.execCommand('copy');
  const isCopied = document.execCommand('copy');
  document.body.removeChild(el);
  if (selected) {
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(selected);
  }
  return isCopied;
}

export function useClipboard(value: string): UiClipboard {
  const [hasCopied, setHasCopied] = useState(false);
  const timers = useRef<number[]>([]);

  function onCopy() {
    // HACK -- Cat21: see `onCopy`. Upstream: copyToClipboard(value);
    if (!copyToClipboard(value)) return false;
    setHasCopied(true);
    timers.current.push(window.setTimeout(() => setHasCopied(false), 1250));
    return true;
  }

  useEffect(() => () => timers.current.forEach(timer => clearTimeout(timer)), []);

  return { value, onCopy, hasCopied };
}
