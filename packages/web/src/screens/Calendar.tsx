import { dayOfWeek, toClockTime, todayInSeoul, type LocalDate, type WageEntry } from '@albapay/shared';
import { monthOf, useConfig, usePayroll, useShifts } from '../api/hooks';
import { ApiRequestError } from '../api/client';
import { CALENDAR_DAYS, chipFor, chipName, dayPay, monthCells, weekendClass, type CalendarCell } from '../lib/calendar';
import { formatMonthDay, formatNumber, shiftMonth, weekdayName } from '../lib/format';
import { useIsDesktop } from '../lib/media';
import { useMonthSwipe } from '../lib/monthSwipe';
import { navigate, useLocation, withQuery } from '../lib/router';
import { ErrorAlert } from '../ui/controls';
import { ChevronLeft, ChevronRight, PlusIcon } from '../ui/icons';
import { DayPanel } from './DayPanel';
import { PayrollCard } from './PayrollCard';

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_CHIPS = 2;

function Cell({
  cell,
  today,
  wages,
  selected,
  loading,
  onOpen,
}: {
  cell: CalendarCell;
  today: LocalDate;
  wages: readonly WageEntry[];
  selected: boolean;
  loading: boolean;
  onOpen: () => void;
}) {
  const chips = cell.shifts.flatMap((shift) => {
    const chip = chipFor(shift, today);
    return chip ? [{ shift, chip }] : [];
  });
  const pay = chips.length ? dayPay(chips.map(({ shift }) => shift), wages) : null;
  const label = `${formatMonthDay(cell.date)}${chips.map(({ shift }) => `, ${chipName(shift, today)}`).join('')}${pay ? `, ${formatNumber(pay)}원` : ''}`;

  return (
    <button
      type="button"
      className={`cell ${weekendClass(dayOfWeek(cell.date))}${cell.inMonth ? '' : ' cell--muted'}${selected ? ' cell--selected' : ''}`}
      aria-label={label}
      aria-current={cell.today ? 'date' : undefined}
      onClick={onOpen}
    >
      {/* 버튼은 넘치는 내용을 세로 가운데로 맞춰서, 안쪽 상자로 위에서부터 쌓는다. */}
      <span className="cell-inner">
        <span className={`cell-day${cell.today ? ' cell-day--today' : ''}`}>{cell.day}</span>
        {loading && cell.inMonth && <span className="chip skeleton" />}
        {chips.slice(0, MAX_CHIPS).map(({ shift, chip }) => (
          <span key={shift.id} className={`chip chip--${chip.kind}`}>
            <span className="chip-short">{chip.label}</span>
            <span className="chip-long">
              {chip.kind === 'absent'
                ? '결근'
                : `${toClockTime(shift.actualStart ?? shift.plannedStart)}–${toClockTime(shift.actualEnd ?? shift.plannedEnd)}`}
            </span>
          </span>
        ))}
        {chips.length > MAX_CHIPS && <span className="chip-more">+{chips.length - MAX_CHIPS}</span>}
        {pay !== null && pay > 0 && <span className="cell-pay">{formatNumber(pay)}</span>}
      </span>
    </button>
  );
}

/** 한 달치 칸. 양옆 달은 끌 때만 보이고 누르거나 읽을 수 없다. */
function MonthGrid({
  month,
  offset,
  today,
  wages,
  selectedDate,
  onOpen,
}: {
  month: string;
  offset: -1 | 0 | 1;
  today: LocalDate;
  wages: readonly WageEntry[];
  selectedDate: string | null;
  onOpen: (date: LocalDate) => void;
}) {
  const shifts = useShifts(month);
  const cells = monthCells(month, shifts.data ?? [], today);
  return (
    <div className={`calendar-grid${offset === 0 ? '' : offset < 0 ? ' calendar-grid--prev' : ' calendar-grid--next'}`} inert={offset !== 0} aria-busy={shifts.isPending}>
      {cells.map((cell) => (
        <Cell
          key={cell.date}
          cell={cell}
          today={today}
          wages={wages}
          selected={cell.date === selectedDate}
          loading={shifts.isPending}
          onOpen={() => onOpen(cell.date)}
        />
      ))}
    </div>
  );
}

export function Calendar() {
  const { query } = useLocation();
  const isDesktop = useIsDesktop();
  const today = todayInSeoul();
  const requested = query.get('month');
  const selectedDate = query.get('date');
  const month = requested && MONTH_PATTERN.test(requested) ? requested : (selectedDate?.slice(0, 7) ?? monthOf(today));
  const shifts = useShifts(month);
  const config = useConfig();
  // 달을 넘겼을 때 급여가 '—'로 깜빡이지 않게 양옆 달의 정산을 미리 읽어 둔다. 근무는 옆 달 칸이 읽는다.
  const payroll = usePayroll(month);
  usePayroll(shiftMonth(month, -1));
  usePayroll(shiftMonth(month, 1));
  const wages = config.data?.wages ?? [];

  // 시급을 아직 넣지 않은 것은 오류가 아니다. 급여 카드가 설정으로 안내한다.
  const payrollError = payroll.error instanceof ApiRequestError && payroll.error.code === 'NOT_CONFIGURED' ? null : payroll.error;

  function retry() {
    if (shifts.error) void shifts.refetch();
    if (payrollError) void payroll.refetch();
    if (config.error) void config.refetch();
  }

  function open(date: LocalDate, shift?: string) {
    if (isDesktop) navigate(withQuery('/', { month, date, shift }), { replace: true });
    else navigate(withQuery(`/day/${date}`, { shift }));
  }

  const swipe = useMonthSwipe(month, (delta) => navigate(withQuery('/', { month: shiftMonth(month, delta) }), { transition: 'none' }));

  return (
    <div className="page page--wide page--calendar">
      <div className="page-header">
        <h1 className="page-title">
          {Number(month.slice(5, 7))}월<small>{month.slice(0, 4)}</small>
        </h1>
        <div className="calendar-actions">
          {/* 이번 달이 아닐 때만 나온다. 맨 앞에 둬서 나타나도 화살표가 움직이지 않는다. */}
          {month !== monthOf(today) && (
            <button
              type="button"
              className="button button--secondary button--small"
              onClick={() => navigate(withQuery('/', { month: monthOf(today) }), { transition: 'fade' })}
            >
              오늘
            </button>
          )}
          <button type="button" className="icon-button" aria-label="이전 달" onClick={() => swipe.go(-1)}>
            <ChevronLeft />
          </button>
          <button type="button" className="icon-button" aria-label="다음 달" onClick={() => swipe.go(1)}>
            <ChevronRight />
          </button>
          <button type="button" className="icon-button icon-button--solid" aria-label="근무 추가" onClick={() => open(selectedDate ?? today, 'new')}>
            <PlusIcon />
          </button>
        </div>
      </div>

      <div className="calendar-layout">
        <div className="calendar-main" {...swipe.handlers}>
          <div className="calendar-pay-mobile">
            <PayrollCard month={month} />
          </div>
          <section className="card calendar" aria-label={`${Number(month.slice(5, 7))}월 근무 달력`}>
            <div className="calendar-weekdays" aria-hidden="true">
              {CALENDAR_DAYS.map((day) => (
                <span key={day} className={weekendClass(day)}>
                  {weekdayName(day)}
                </span>
              ))}
            </div>
            <div className="calendar-viewport">
              <div className="calendar-track" ref={swipe.trackRef}>
                {([-1, 0, 1] as const).map((offset) => {
                  const shown = shiftMonth(month, offset);
                  return (
                    <MonthGrid
                      key={shown}
                      month={shown}
                      offset={offset}
                      today={today}
                      wages={wages}
                      selectedDate={isDesktop && offset === 0 ? selectedDate : null}
                      onOpen={open}
                    />
                  );
                })}
              </div>
            </div>
          </section>
          <ErrorAlert error={shifts.error ?? payrollError} onRetry={retry} />
          <div className="legend">
            <span>
              <i className="legend-swatch legend-swatch--worked" />
              근무함
            </span>
            <span>
              <i className="legend-swatch legend-swatch--planned" />
              예정
            </span>
            <span>
              <i className="legend-swatch legend-swatch--extra" />
              대타·추가 예정
            </span>
          </div>
        </div>

        {isDesktop && (
          <aside className="calendar-side">
            <PayrollCard month={month} showLink />
            {selectedDate ? (
              <section className="card">
                <DayPanel
                  date={selectedDate}
                  selected={query.get('shift')}
                  onSelect={(shift) => open(selectedDate, shift)}
                  onDone={() => navigate(withQuery('/', { month, date: selectedDate }), { replace: true })}
                  onClose={() => navigate(withQuery('/', { month }), { replace: true })}
                />
              </section>
            ) : (
              <p className="note">날짜를 누르면 그날 근무를 보고 고칠 수 있어요.</p>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

/** 휴대폰에서 하루의 근무를 여는 화면 */
export function DayScreen({ date }: { date: LocalDate }) {
  const { query } = useLocation();
  const back = withQuery('/', { month: date.slice(0, 7) });
  return (
    <div className="page page--bare">
      <button type="button" className="back-link link-button" onClick={() => navigate(back)}>
        <ChevronLeft size={22} />
        {Number(date.slice(5, 7))}월
      </button>
      <DayPanel
        date={date}
        selected={query.get('shift')}
        onSelect={(shift) => navigate(withQuery(`/day/${date}`, { shift }), { replace: true })}
        onDone={() => navigate(back)}
      />
    </div>
  );
}
