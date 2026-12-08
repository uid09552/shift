/**
 * Pure helpers for one cell of the Schedule grid: dates, colours, labels.
 * No state and no services, so the toolbar, the grid, the cell and the
 * exports read a cell the same way.
 */
import { ConfirmedShiftPlan } from '../../../shared/services/confirmed-shift-plan.service';
import { Employee } from '../../../shared/services/employee.service';
import { Shift } from '../../../shared/services/shift.service';
import { ShiftWish } from '../../../shared/services/shift-wish.service';
import { Workstation } from '../../../shared/services/workstation.service';
import { DayInfo, formatTimeRange, weekdayTimeFor } from './plan-groups';
import { ScheduleView } from './schedule-view-state';

export interface CellData {
  plan: ConfirmedShiftPlan | null;
  shift: Shift | null;
  workstation: Workstation | null;
  isPresent: boolean;
  absenceType: string | null;
}

export interface WishCellData {
  wish: ShiftWish | null;
  shift: Shift | null;
}

export const EMPTY_CELL: CellData = { plan: null, shift: null, workstation: null, isPresent: false, absenceType: null };

/** `YYYY-MM-DD` of a local date. */
export function formatDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Midnight of that day. */
export function normalizeDate(d: Date): Date {
  const date = new Date(d);
  date.setHours(0, 0, 0, 0);
  return date;
}

export function getMonday(d: Date): Date {
  const date = normalizeDate(d);
  const day = date.getDay(); // 0 = Sunday
  date.setDate(date.getDate() + (day === 0 ? -6 : 1 - day));
  return date;
}

/** The days a view shows around `anchor`: that day, its Monday-to-Sunday week, or its month. */
export function periodDays(view: ScheduleView, anchor: Date, locale: string): DayInfo[] {
  const today = normalizeDate(new Date()).getTime();
  const info = (d: Date): DayInfo => ({
    date: d,
    label: d.toLocaleDateString(locale, { weekday: 'short' }),
    dayNum: d.getDate(),
    isToday: d.getTime() === today,
  });
  if (view === 'day') return [info(normalizeDate(anchor))];
  if (view === 'week') {
    const monday = getMonday(anchor);
    return Array.from({ length: 7 }, (_, i) => info(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i)));
  }
  const year = anchor.getFullYear();
  const month = anchor.getMonth();
  return Array.from({ length: new Date(year, month + 1, 0).getDate() }, (_, i) => info(new Date(year, month, i + 1)));
}

/** "Mon, 5 Nov 2026", "Nov 2026" or "Nov 2 – 8, 2026", in the UI language. */
export function periodLabel(view: ScheduleView, s: Date, e: Date, locale: string): string {
  const month = (d: Date) => d.toLocaleDateString(locale, { month: 'short' });
  if (view === 'day') return s.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
  if (view === 'month') return `${month(s)} ${s.getFullYear()}`;
  if (s.getMonth() === e.getMonth()) return `${month(s)} ${s.getDate()} – ${e.getDate()}, ${s.getFullYear()}`;
  return `${month(s)} ${s.getDate()} – ${month(e)} ${e.getDate()}, ${s.getFullYear()}`;
}

/** `YYYY-MM-DD` as a local date, if it is a real day. */
export function parseIsoDay(value: string | null): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!m) return null;
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getMonth() === Number(m[2]) - 1 && day.getDate() === Number(m[3]) ? day : null;
}

/** A plan read against the configured shifts and stations. */
export function cellOf(
  plan: ConfirmedShiftPlan | undefined,
  shifts: readonly Shift[],
  workstations: readonly Workstation[],
): CellData {
  if (!plan) return EMPTY_CELL;
  return {
    plan,
    shift: shifts.find((s) => s.id === plan.shift_id) ?? null,
    workstation: plan.workstation_id ? workstations.find((w) => w.id === plan.workstation_id) ?? null : null,
    isPresent: plan.is_present,
    absenceType: plan.absence_type,
  };
}

export function shiftColor(shift: Shift | null): string {
  return shift?.color ?? '#6B7280';
}

/** The month chip's background: the shift colour at ~10%. */
export function shiftBg(shift: Shift | null): string {
  return shiftColor(shift) + '18';
}

/** The week card's tint: the shift colour at ~15%, readable on the dark surface. */
export function shiftTint(shift: Shift | null): string {
  return shiftColor(shift) + '26';
}

export function shiftShortName(shift: Shift | null): string {
  return shift?.short_name ?? '–';
}

/** "07:00 – 15:00" for the shift on that day; empty when it does not run then. */
export function shiftTime(shift: Shift | null, day: DayInfo): string {
  return formatTimeRange(weekdayTimeFor(shift, day.date));
}

/** Which icon the card carries: from the start time, overnight counts as night. */
export function shiftKind(shift: Shift | null, day: DayInfo): 'day' | 'evening' | 'night' {
  const wt = weekdayTimeFor(shift, day.date);
  if (!wt) return 'day';
  const start = wt.start_time.substring(0, 5);
  const end = wt.end_time.substring(0, 5);
  if (end <= start || start >= '20:00' || start < '05:00') return 'night';
  return start >= '12:00' ? 'evening' : 'day';
}

/** Minutes the shift runs on that day, overnight included. */
export function shiftMinutes(shift: Shift | null, day: DayInfo): number {
  const wt = weekdayTimeFor(shift, day.date);
  if (!wt) return 0;
  const [sh, sm] = wt.start_time.split(':').map(Number);
  const [eh, em] = wt.end_time.split(':').map(Number);
  const span = eh * 60 + em - (sh * 60 + sm);
  return span <= 0 ? span + 24 * 60 : span;
}

/** On call or on-site standby: a duty, not regular work — marked in the cell. */
export function dutyKey(shift: Shift | null): 'on_call' | 'standby' | null {
  const duty = shift?.duty_type;
  return duty === 'on_call' || duty === 'standby' ? duty : null;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** The line under the name: what they are qualified for. */
export function employeeRole(employee: Employee): string {
  return employee.capabilities.slice(0, 2).map((c) => c.name).join(' · ');
}

export function isWeekend(day: DayInfo): boolean {
  const d = day.date.getDay();
  return d === 0 || d === 6;
}

/** Translation key for an absence_type; a generic "Absent" for values without a label. */
export function absenceLabelKey(type: string | null): string {
  switch (type) {
    case 'sick':
      return 'schedule.absence.sick';
    case 'day_off':
      return 'schedule.absence.vacation';
    case 'holiday':
      return 'schedule.absence.holiday';
    case 'free':
    case null:
      return 'schedule.absence.free';
    default:
      return 'schedule.absence.absent';
  }
}

/**
 * The three colour treatments of the grid and the export: sick leave stands out
 * (staffing, compliance), planned absences (vacation, holiday) are amber, an
 * unscheduled free day stays neutral.
 */
export function absenceCategory(type: string | null): 'sick' | 'planned' | 'free' {
  if (type === 'sick') return 'sick';
  if (type === 'free' || type === null) return 'free';
  return 'planned';
}

/** A day without a shift that a shift may move onto: no sick leave, vacation or the like. */
export function isFreeDay(plan: ConfirmedShiftPlan | null | undefined): boolean {
  return !plan || (!plan.shift_id && (plan.is_present || !plan.absence_type || plan.absence_type === 'free'));
}
