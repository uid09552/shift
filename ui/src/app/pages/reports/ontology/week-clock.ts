/**
 * The week clock: one turn is a week, one ring per workstation, and each
 * stretch says whether enough people are planned. The rule is the one of
 * `/open-shifts/gaps` and the weekly roster — every shift an open workstation
 * runs needs its `min_employees` — except on a weekday with a demand curve,
 * where the curve replaces it. On call from home is not presence and counts
 * for neither side.
 */
import { ConfirmedShiftPlan } from '../../../shared/services/confirmed-shift-plan.service';
import { WorkstationDemand } from '../../../shared/services/demand.service';
import { Employee } from '../../../shared/services/employee.service';
import { Shift } from '../../../shared/services/shift.service';
import { covers, Skill, Station } from '../../dashboard/roster-overview/roster-tree';
import { weekdayTimeFor } from '../../planner/kalender/plan-groups';
import { formatDate } from '../../planner/kalender/roster-cell';

const DAY = 1440;
export const WEEK = 7 * DAY;
/** Hours of a full week when nobody qualified has a contract to go by. */
const FULL_TIME = 40;

export type ClockState = 'none' | 'short' | 'met' | 'over';

/** One stretch of a ring, in minutes from Monday 00:00. */
export interface ClockSegment {
  start: number;
  end: number;
  need: number;
  have: number;
  short: number;
  state: ClockState;
  /** The shifts it lies in. */
  shifts: string[];
  /** The day its shift starts on: where the Schedule shows it. */
  date: string;
}

export interface ClockRing {
  station: Station;
  segments: ClockSegment[];
  neededMinutes: number;
  staffedMinutes: number;
  /** Missing person-hours, over the whole week. */
  shortHours: number;
  /** Person-hours the workstation needs in this week, net of breaks. */
  needHours: number;
}

/** The same stretch of the day on the same workstation, short on one or more days. */
export interface ClockGap {
  key: string;
  station: Station;
  start: number;
  end: number;
  shifts: string[];
  hours: number;
  segments: ClockSegment[];
}

export interface ClockInput {
  monday: Date;
  shifts: readonly Shift[];
  stations: readonly Station[];
  /** Confirmed entries from the Sunday before to the Sunday of the week. */
  plans: readonly ConfirmedShiftPlan[];
  demand: readonly WorkstationDemand[];
  isClosed: (stationId: string, date: string) => boolean;
}

interface Duty {
  start: number;
  end: number;
  shift: Shift;
  date: string;
  min: number;
  count: number;
}

function minutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function buildClock(input: ClockInput): ClockRing[] {
  const present = input.shifts.filter((s) => s.duty_type !== 'on_call');
  const counts = new Map<string, number>();
  for (const p of input.plans) {
    if (!p.is_present || !p.shift_id || !p.workstation_id) continue;
    const key = `${p.workstation_id}|${p.shift_id}|${p.date}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return input.stations.filter((s) => s.available).map((s) => ring(s, present, counts, input));
}

function ring(station: Station, shifts: readonly Shift[], counts: ReadonlyMap<string, number>, input: ClockInput): ClockRing {
  const curves = new Map(input.demand.find((d) => d.workstation_id === station.id)?.weekdays.map((w) => [w.weekday, w.hours]));
  const duties: Duty[] = [];
  let needHours = 0;
  // From the Sunday before: its night shift runs into Monday.
  for (let i = -1; i < 7; i++) {
    const day = addDays(input.monday, i);
    const date = formatDate(day);
    const closed = input.isClosed(station.id, date);
    if (closed) curves.delete(i);
    for (const shift of shifts) {
      const time = weekdayTimeFor(shift, day);
      if (!time) continue;
      const from = minutes(time.start_time);
      const to = minutes(time.end_time);
      const length = to <= from ? to + DAY - from : to - from;
      const count = counts.get(`${station.id}|${shift.id}|${date}`) ?? 0;
      const runs = !closed && station.active_shift_ids.includes(shift.id) && !curves.has((i + 7) % 7);
      const min = runs ? station.min_employees : 0;
      if (i >= 0) needHours += (min * Math.max(0, length - (shift.break_minutes ?? 0))) / 60;
      if (min || count) duties.push({ start: i * DAY + from, end: i * DAY + from + length, shift, date, min, count });
    }
  }
  for (const hours of curves.values()) needHours += hours.reduce((a, b) => a + b, 0);

  const cuts = new Set([0, WEEK]);
  for (const d of duties) for (const t of [d.start, d.end]) if (t > 0 && t < WEEK) cuts.add(t);
  for (const weekday of curves.keys()) for (let h = 0; h <= 24; h++) cuts.add(weekday * DAY + h * 60);
  const times = [...cuts].sort((a, b) => a - b);

  const segments: ClockSegment[] = [];
  let lastKey = '';
  for (let k = 0; k + 1 < times.length; k++) {
    const [start, end] = [times[k], times[k + 1]];
    const on = duties.filter((d) => d.start <= start && end <= d.end);
    const curve = curves.get(Math.floor(start / DAY));
    const have = on.reduce((n, d) => n + d.count, 0);
    const need = curve ? curve[Math.floor((start % DAY) / 60)] : on.reduce((n, d) => n + d.min, 0);
    // Per shift, as the weekly roster counts: a surplus on one never hides a gap on another.
    const short = curve ? Math.max(0, need - have) : on.reduce((n, d) => n + Math.max(0, d.min - d.count), 0);
    const state: ClockState = short ? 'short' : have > need ? 'over' : need ? 'met' : 'none';
    const key = [need, have, short, !!curve, ...on.map((d) => d.shift.id + d.date)].join('|');
    if (key === lastKey) {
      segments[segments.length - 1].end = end;
      continue;
    }
    lastKey = key;
    const latest = on.reduce<Duty | null>((a, d) => (!a || d.start > a.start ? d : a), null);
    segments.push({
      start, end, need, have, short, state,
      shifts: [...new Set(on.map((d) => d.shift.name))],
      date: latest && !curve ? latest.date : formatDate(addDays(input.monday, Math.floor(start / DAY))),
    });
  }
  const total = (of: (s: ClockSegment) => number) => segments.reduce((n, s) => n + of(s), 0);
  return {
    station,
    segments,
    neededMinutes: total((s) => (s.need ? s.end - s.start : 0)),
    staffedMinutes: total((s) => (s.need && !s.short ? s.end - s.start : 0)),
    shortHours: total((s) => (s.short * (s.end - s.start)) / 60),
    needHours,
  };
}

/** Share of the required time with everyone it needs; null when nothing is required. Never rounds a gap up to 100. */
export function staffedPercent(rings: readonly ClockRing[]): number | null {
  const needed = rings.reduce((n, r) => n + r.neededMinutes, 0);
  if (!needed) return null;
  const share = (100 * rings.reduce((n, r) => n + r.staffedMinutes, 0)) / needed;
  return share < 100 ? Math.min(99, Math.round(share)) : 100;
}

/** Where the week is thinnest: gaps at the same time of day together, most missing hours first. */
export function thinnest(rings: readonly ClockRing[]): ClockGap[] {
  const gaps = new Map<string, ClockGap>();
  for (const { station, segments } of rings) {
    for (const s of segments) {
      if (!s.short) continue;
      // The part of Sunday's night before Monday 00:00 belongs to last week; name it by its real end.
      const start = s.start % DAY;
      const end = s.end % DAY;
      const key = `${station.id}|${start}|${end}|${s.shifts.join()}`;
      const gap = gaps.get(key) ?? { key, station, start, end, shifts: s.shifts, hours: 0, segments: [] };
      gap.hours += (s.short * (s.end - s.start)) / 60;
      gap.segments.push(s);
      gaps.set(key, gap);
    }
  }
  return [...gaps.values()].sort((a, b) => b.hours - a.hours || a.station.name.localeCompare(b.station.name) || a.start - b.start);
}

/** "06:00" of minutes into a day; the end of a day reads 24:00 only when asked for. */
export function clockTime(minute: number, asEnd = false): string {
  const m = minute % DAY;
  if (asEnd && m === 0) return '24:00';
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Missing person-hours that fall on each day of the week. */
export function shortByDay(ring: ClockRing): number[] {
  return Array.from({ length: 7 }, (_, d) =>
    ring.segments.reduce(
      (n, s) => n + (s.short * Math.max(0, Math.min(s.end, (d + 1) * DAY) - Math.max(s.start, d * DAY))) / 60,
      0,
    ),
  );
}

// ── Geometry ────────────────────────────────────────────────────────

/** The turn leaves a gap before twelve o'clock, where the rings carry their names. */
const OPEN = (62 * Math.PI) / 180;

export function angleAt(minute: number): number {
  return -Math.PI / 2 + (minute / WEEK) * (2 * Math.PI - OPEN);
}

export function pointAt(radius: number, minute: number): { x: number; y: number } {
  const a = angleAt(minute);
  return { x: +(radius * Math.cos(a)).toFixed(2), y: +(radius * Math.sin(a)).toFixed(2) };
}

export function arcPath(inner: number, outer: number, start: number, end: number): string {
  const large = angleAt(end) - angleAt(start) > Math.PI ? 1 : 0;
  const [a, b, c, d] = [pointAt(outer, start), pointAt(outer, end), pointAt(inner, end), pointAt(inner, start)];
  return `M${a.x} ${a.y}A${outer} ${outer} 0 ${large} 1 ${b.x} ${b.y}L${c.x} ${c.y}A${inner} ${inner} 0 ${large} 0 ${d.x} ${d.y}Z`;
}

// ── Backup depth ────────────────────────────────────────────────────

export interface Backup {
  employee: Employee;
  /** Other open workstations they are qualified for. */
  elsewhere: Station[];
}

export interface BackupRow {
  station: Station;
  people: Backup[];
  /** People at the usual hours of whoever is qualified that this week's need comes to; one decimal. */
  needed: number;
  /** Whole people missing even if everyone qualified worked only here. */
  missing: number;
}

/** Who holds every capability a workstation requires on `date`, against how many people its week takes. */
export function backupDepth(rings: readonly ClockRing[], employees: readonly Employee[], date: string): BackupRow[] {
  const can = (e: Employee, s: Station) => (s.required_capabilities ?? []).every((c) => covers(e.capabilities as Skill[], c, date));
  return rings.map(({ station, needHours }) => {
    const people = employees
      .filter((e) => can(e, station))
      .map((employee) => ({ employee, elsewhere: rings.map((r) => r.station).filter((s) => s.id !== station.id && can(employee, s)) }))
      .sort((a, b) => a.elsewhere.length - b.elsewhere.length || a.employee.name.localeCompare(b.employee.name));
    const hours = people.map((p) => p.employee.effective_weekly_working_hours).filter((h) => h > 0);
    const usual = hours.length ? hours.reduce((a, b) => a + b, 0) / hours.length : FULL_TIME;
    const needed = Math.round((needHours / usual) * 10) / 10;
    return { station, people, needed, missing: Math.max(0, Math.ceil(needed) - people.length) };
  });
}
