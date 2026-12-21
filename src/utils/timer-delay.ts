/** The largest delay setTimeout accepts. */
export const MAX_TIMEOUT_MS = 2_147_483_647;

export function isTimerDelay(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= MAX_TIMEOUT_MS;
}
