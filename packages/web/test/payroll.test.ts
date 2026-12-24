import type { PayrollResult } from '@albapay/shared';
import { describe, expect, it } from 'vitest';
import { splitNet } from '../src/lib/payroll';

function result(gross: number, net: number, confirmedPay: number): PayrollResult {
  return { gross, net, base: { confirmedPay }, weeklyHoliday: [] } as unknown as PayrollResult;
}

describe('splitNet', () => {
  it('splits net pay by the confirmed share of gross', () => {
    expect(splitNet(result(100_000, 90_000, 25_000))).toEqual({ confirmed: 22_500, expected: 67_500 });
  });

  it('always adds up to net pay', () => {
    const split = splitNet(result(100_001, 95_001, 33_333));
    expect(split.confirmed + split.expected).toBe(95_001);
  });

  it('handles a period without shifts', () => {
    expect(splitNet(result(0, 0, 0))).toEqual({ confirmed: 0, expected: 0 });
  });
});
