import { describe, expect, it } from 'vitest';
import { retryDelaySeconds } from '../src/services/retries.js';

describe('retryDelaySeconds', () => {
  it('caps exponential delays', () => expect(retryDelaySeconds('exponential', 5, 30, 5)).toBe(30));
  it('uses the attempt number for linear delays', () => expect(retryDelaySeconds('linear', 4, 100, 3)).toBe(12));
});
