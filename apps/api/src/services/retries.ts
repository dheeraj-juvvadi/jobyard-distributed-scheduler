export type RetryStrategy = 'fixed' | 'linear' | 'exponential';

export function retryDelaySeconds(strategy: RetryStrategy, base: number, max: number, attempt: number) {
  const multiplier = strategy === 'fixed' ? 1 : strategy === 'linear' ? attempt : 2 ** (attempt - 1);
  return Math.min(base * multiplier, max);
}
