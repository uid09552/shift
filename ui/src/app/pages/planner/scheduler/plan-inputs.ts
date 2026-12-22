/** `YYYY-MM-DD` in local time. */
export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDays(d: Date, days: number): Date {
  const result = new Date(d);
  result.setDate(result.getDate() + days);
  return result;
}

/**
 * What the next calculation plans: the period, the people and the options.
 * Kept by the scheduler's store so it survives switching tabs; the Calculate
 * tab edits it, the coverage forecast and the run read it.
 */
export class PlanInputs {
  /** The longest range that can be picked: a quarter. Weeks mode stops at 12. */
  static readonly MAX_PLAN_DAYS = 92;
  static readonly WEEK_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

  mode: 'weeks' | 'range' = 'weeks';
  weeks = 4;
  // Alternative to picking a week count: an explicit start/end date range,
  // picked on a calendar. Typed dates were a trap: every keystroke of a year
  // is a valid date (0002, 0020, 0202…), and each one asked for a forecast of
  // a period thousands of years long.
  customStartDate: string = isoDate(new Date());
  customEndDate: string = isoDate(addDays(new Date(), 27));

  enableMonthlyHoursTarget = false;
  monthlyHoursTargetWeight = 1000;

  /** How many proposals the run returns, each with other priorities (1–3). */
  proposals = 1;

  /** Empty = everyone. */
  employeeIds: string[] = [];

  /** Days in the custom range, both ends included; 0 when it is not a usable range. */
  get customRangeDays(): number {
    const start = new Date(`${this.customStartDate}T00:00:00`);
    const end = new Date(`${this.customEndDate}T00:00:00`);
    if (isNaN(start.getTime()) || isNaN(end.getTime()) || end < start) return 0;
    return Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  }

  /** Why the custom range cannot be planned, as a translation key; null when it can. */
  problem(): string | null {
    if (this.mode !== 'range') return null;
    if (!this.customStartDate || !this.customEndDate) return 'scheduler.error.pickDates';
    if (this.customEndDate < this.customStartDate) return 'scheduler.error.endBeforeStart';
    if (this.customRangeDays > PlanInputs.MAX_PLAN_DAYS) return 'scheduler.error.rangeTooLong';
    return null;
  }

  dates(today = new Date()): { startDate: string; endDate: string } {
    if (this.mode === 'range') {
      return { startDate: this.customStartDate, endDate: this.customEndDate };
    }
    const start = new Date(today);
    start.setHours(0, 0, 0, 0);
    return { startDate: isoDate(start), endDate: isoDate(addDays(start, this.weeks * 7 - 1)) };
  }

  /** The selection, as the API wants it: undefined for everyone. */
  get selectedEmployeeIds(): string[] | undefined {
    return this.employeeIds.length ? this.employeeIds : undefined;
  }
}

/** Column heading of a day grid: weekday initial and day of month; the month name on the 1st and in the first column. */
export function dayColumnLabel(date: string, first: boolean, locale: string): { weekday: string; day: string; month: string | null } {
  const d = new Date(date + 'T00:00:00');
  return {
    weekday: d.toLocaleDateString(locale, { weekday: 'narrow' }),
    day: String(d.getDate()),
    month: first || d.getDate() === 1 ? d.toLocaleDateString(locale, { month: 'short' }) : null,
  };
}
