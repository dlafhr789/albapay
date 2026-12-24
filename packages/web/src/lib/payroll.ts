import type { PayrollResult } from '@albapay/shared';

/**
 * 세전 금액을 확정분과 예상분으로 나눈다.
 * 확정분은 오늘 이전 근무의 기본급과 이미 끝난 주의 주휴수당이다. 나머지는 예정대로 일한다고 가정한 예상분이다.
 */
export function splitGross(result: PayrollResult): { gross: number; confirmed: number; expected: number } {
  const confirmedHoliday = result.weeklyHoliday.filter((week) => week.final).reduce((sum, week) => sum + week.amount, 0);
  const confirmed = result.base.confirmedPay + confirmedHoliday;
  return { gross: result.gross, confirmed, expected: result.gross - confirmed };
}

/**
 * 실수령을 확정분과 예상분으로 나눈다.
 * 공제는 기간 전체 세전에 매겨서 근무별 실수령이 따로 없다. 그래서 세전의 확정 비율대로 나누고, 나머지를 예상분에 둬서 합이 실수령과 같게 한다.
 */
export function splitNet(result: PayrollResult): { confirmed: number; expected: number } {
  const { gross, confirmed } = splitGross(result);
  const confirmedNet = gross > 0 ? Math.floor((result.net * confirmed) / gross) : 0;
  return { confirmed: confirmedNet, expected: result.net - confirmedNet };
}
