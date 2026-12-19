import { describe, it } from 'vitest';

describe('createSlidingWindowLimiter', () => {
  it.todo('never starts more than maxPerWindow tasks in any window of windowMs');
  it.todo('runs at most `concurrency` tasks at once');
  it.todo('rejects a waiting task with an AbortError when its signal aborts, and frees no slot');
});
