import { isTimerDelay, MAX_TIMEOUT_MS } from '../utils/timer-delay';
import type { Fail } from '../utils/field-checks';

export function validateWait(value: unknown, fail: Fail): void {
  if (!isTimerDelay(value)) {
    fail(
      `"wait" must be a number of milliseconds between 0 and ${MAX_TIMEOUT_MS}`,
    );
  }
}
