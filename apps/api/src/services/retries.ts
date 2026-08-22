export type RetryStrategy = 'fixed' | 'linear' | 'exponential';

export function retryDelaySeconds(strategy: RetryStrategy, base: number, max: number, attempt: number) {
  if (!Number.isFinite(base) || !Number.isFinite(max) || base < 0 || max < base || attempt < 1) {
    throw new RangeError('invalid retry delay configuration');
  }
  const multiplier = strategy === 'fixed' ? 1 : strategy === 'linear' ? attempt : Math.min(2 ** (attempt - 1), Number.MAX_SAFE_INTEGER / base);
  return Math.min(Math.floor(base * multiplier), max);
}
