import { NoAnswerError } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { endingInTime } from './scan-time-limit';

describe('endingInTime', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('ends a look-up without an answer after 60 s, with the SDK’s own error', async () => {
    const ended = vi.fn();
    const lookUp = endingInTime(new Promise(() => undefined));
    lookUp.catch(ended);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(lookUp).rejects.toBeInstanceOf(NoAnswerError);
  });

  it('gives an answer and a failure back as they are', async () => {
    const failure = new Error('ord answered HTTP 503');
    await expect(endingInTime(Promise.resolve('content'))).resolves.toBe('content');
    await expect(endingInTime(Promise.reject(failure))).rejects.toBe(failure);
  });
});
