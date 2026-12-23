/**
 * The roster overview's tree: workstation → shift → the people on it, across
 * the visible days, with the slots still open. Built from the confirmed roster
 * with the same staffing rule as `/open-shifts/gaps`: every shift an available
 * workstation runs that day needs its `min_employees`, unless it is closed.
 */
import { ConfirmedShiftPlan } from '../../../shared/services/confirmed-shift-plan.service';
import { Employee } from '../../../shared/services/employee.service';
import { Shift } from '../../../shared/services/shift.service';
import { Workstation } from '../../../shared/services/workstation.service';
import { DayInfo, weekdayTimeFor } from '../../planner/kalender/plan-groups';
import { formatDate, shiftMinutes } from '../../planner/kalender/roster-cell';

/** A capability as the lists return it: with its level, and until when it is valid. */
export interface Skill {
  id: string;
  name: string;
  level?: number;
  skill_group?: string | null;
  valid_until?: string | null;
}

/** The workstation list carries what a station requires; the shared type leaves it out. */
export type Station = Workstation & { required_capabilities?: Skill[] };

export type PlanMap = ReadonlyMap<string, ReadonlyMap<string, ConfirmedShiftPlan>>;

/** Staffing of one node on one day. */
export interface DayCount {
  date: string;
  staffed: number;
  required: number;
  short: number;
  closed: boolean;
}

export type PersonCell =
  /** On this shift at this workstation. */
  | { kind: 'here'; shift: Shift }
  /** Working that day, but on another shift or workstation. */
  | { kind: 'elsewhere'; shift: Shift | null; station: Station | null }
  | { kind: 'absent'; type: string }
  | { kind: 'off' };

export interface TreePerson {
  employee: Employee;
  skills: string;
  /** One per visible day. */
  cells: PersonCell[];
  /** Net hours of the whole period, wherever they work. */
  hours: number;
}

export interface TreeShift {
  key: string;
  shift: Shift;
  days: DayCount[];
  staffed: number;
  required: number;
  short: number;
  people: TreePerson[];
}

export interface TreeStation {
  key: string;
  /** Null collects shifts planned without a workstation. */
  station: Station | null;
  days: DayCount[];
  staffed: number;
  required: number;
  short: number;
  shifts: TreeShift[];
}

export interface TreeInput {
  days: readonly DayInfo[];
  employees: readonly Employee[];
  shifts: readonly Shift[];
  stations: readonly Station[];
  plans: PlanMap;
  isClosed: (stationId: string, date: string) => boolean;
  /** Viewers see published months only, so an empty slot says nothing: no minimums for them. */
  showStaffing: boolean;
}

/** Hours that count as work: net of the break; on call from home is rest time. */
export function workHours(shift: Shift | null, day: DayInfo): number {
  if (!shift || shift.duty_type === 'on_call') return 0;
  return Math.max(0, shiftMinutes(shift, day) - (shift.break_minutes ?? 0)) / 60;
}

/** Holding the capability, or a higher level of its skill group, on that day. */
export function covers(held: readonly Skill[], need: Skill, date: string): boolean {
  return held.some(
    (c) =>
      (!c.valid_until || date <= c.valid_until) &&
      (c.id === need.id || (!!need.skill_group && c.skill_group === need.skill_group && (c.level ?? 1) >= (need.level ?? 1))),
  );
}

function sum<T>(items: readonly T[], of: (item: T) => number): number {
  return items.reduce((total, item) => total + of(item), 0);
}

/** Seats of the minimum that are filled: a surplus on one day never hides a gap on another. */
function filledSeats(days: readonly DayCount[]): number {
  return sum(days, (d) => d.required - d.short);
}

export function buildTree(input: TreeInput): TreeStation[] {
  const dates = input.days.map((d) => formatDate(d.date));
  const shiftById = new Map(input.shifts.map((s) => [s.id, s]));
  const stationById = new Map(input.stations.map((s) => [s.id, s]));

  // Who is on each slot at least once, and how many per day.
  const people = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  const hours = new Map<string, number>();
  const slotKey = (station: string | null, shift: string) => `${station ?? ''}|${shift}`;
  /** The row's station when it is still known. */
  const stationOf = (plan: ConfirmedShiftPlan) => (plan.workstation_id && stationById.has(plan.workstation_id) ? plan.workstation_id : null);

  for (const employee of input.employees) {
    dates.forEach((date, i) => {
      const plan = input.plans.get(employee.id)?.get(date);
      if (!plan?.is_present || !plan.shift_id || !shiftById.has(plan.shift_id)) return;
      const key = slotKey(stationOf(plan), plan.shift_id);
      if (!people.has(key)) people.set(key, new Set());
      people.get(key)!.add(employee.id);
      counts.set(`${key}|${date}`, (counts.get(`${key}|${date}`) ?? 0) + 1);
      hours.set(employee.id, (hours.get(employee.id) ?? 0) + workHours(shiftById.get(plan.shift_id)!, input.days[i]));
    });
  }

  const cellOf = (employee: Employee, date: string, station: string | null, shift: Shift): PersonCell => {
    const plan = input.plans.get(employee.id)?.get(date);
    if (!plan) return { kind: 'off' };
    if (plan.is_present && plan.shift_id) {
      if (plan.shift_id === shift.id && stationOf(plan) === station) return { kind: 'here', shift };
      return { kind: 'elsewhere', shift: shiftById.get(plan.shift_id) ?? null, station: stationById.get(plan.workstation_id ?? '') ?? null };
    }
    return !plan.is_present && plan.absence_type && plan.absence_type !== 'free' ? { kind: 'absent', type: plan.absence_type } : { kind: 'off' };
  };

  const buildShift = (station: Station | null, shift: Shift): TreeShift => {
    const key = slotKey(station?.id ?? null, shift.id);
    const on = people.get(key);
    const days = input.days.map((day, i): DayCount => {
      const date = dates[i];
      const closed = !!station && input.isClosed(station.id, date);
      const runs = !!station?.available && station.active_shift_ids.includes(shift.id) && !!weekdayTimeFor(shift, day.date);
      const staffed = counts.get(`${key}|${date}`) ?? 0;
      const required = input.showStaffing && runs && !closed ? station!.min_employees : 0;
      return { date, staffed, required, short: Math.max(0, required - staffed), closed };
    });
    return {
      key,
      shift,
      days,
      staffed: filledSeats(days),
      required: sum(days, (d) => d.required),
      short: sum(days, (d) => d.short),
      people: input.employees
        .filter((e) => on?.has(e.id))
        .map((employee) => ({
          employee,
          skills: employee.capabilities.map((c) => c.name).join(' · '),
          cells: dates.map((date) => cellOf(employee, date, station?.id ?? null, shift)),
          hours: hours.get(employee.id) ?? 0,
        })),
    };
  };

  const nodes: TreeStation[] = [];
  for (const station of [...input.stations, null]) {
    const shifts = input.shifts
      .filter((s) => (station?.available && station.active_shift_ids.includes(s.id)) || people.has(slotKey(station?.id ?? null, s.id)))
      .map((s) => buildShift(station, s));
    // A switched-off station (or "no workstation") only matters while someone is planned there.
    if (!shifts.length && !station?.available) continue;
    const days = dates.map((date, i): DayCount => ({
      date,
      staffed: sum(shifts, (s) => s.days[i].staffed),
      required: sum(shifts, (s) => s.days[i].required),
      short: sum(shifts, (s) => s.days[i].short),
      closed: !!station && input.isClosed(station.id, date),
    }));
    nodes.push({
      key: station?.id ?? 'none',
      station,
      days,
      staffed: filledSeats(days),
      required: sum(days, (d) => d.required),
      short: sum(days, (d) => d.short),
      shifts,
    });
  }
  return nodes;
}

export type ShowMode = 'all' | 'people' | 'gaps';

export interface TreeFilter {
  stationId: string;
  shiftId: string;
  capabilityId: string;
  show: ShowMode;
  search: string;
}

export const NO_FILTER: TreeFilter = { stationId: '', shiftId: '', capabilityId: '', show: 'all', search: '' };

/** The stations and shifts picked: what the figures above the tree are counted over. */
export function scopeTree(tree: readonly TreeStation[], filter: TreeFilter): TreeStation[] {
  return tree
    .filter((n) => !filter.stationId || n.key === filter.stationId)
    .map((n) => {
      if (!filter.shiftId) return n;
      const shifts = n.shifts.filter((s) => s.shift.id === filter.shiftId);
      const days = n.days.map((d, i) => ({
        ...d,
        staffed: sum(shifts, (s) => s.days[i].staffed),
        required: sum(shifts, (s) => s.days[i].required),
        short: sum(shifts, (s) => s.days[i].short),
      }));
      return { ...n, shifts, days, staffed: filledSeats(days), required: sum(days, (d) => d.required), short: sum(days, (d) => d.short) };
    })
    .filter((n) => n.shifts.length || !filter.shiftId);
}

/**
 * Which rows are shown. Counts stay those of the whole slot: a filter hides
 * people, it never makes a shift look short. A search hit on a station or a
 * shift keeps everything beneath it.
 */
export function filterTree(tree: readonly TreeStation[], filter: TreeFilter): TreeStation[] {
  const term = filter.search.trim().toLowerCase();
  const hit = (...texts: (string | undefined)[]) => texts.some((t) => t?.toLowerCase().includes(term));
  const narrowed = !!term || !!filter.capabilityId || filter.show === 'gaps';

  const nodes: TreeStation[] = [];
  for (const node of tree) {
    const required = node.station?.required_capabilities ?? [];
    const stationHit = !term || hit(node.station?.name);
    const shifts: TreeShift[] = [];
    for (const s of node.shifts) {
      const shiftHit = stationHit || hit(s.shift.name, s.shift.short_name);
      const people =
        filter.show === 'gaps'
          ? []
          : s.people.filter(
              (p) =>
                (!filter.capabilityId || p.employee.capabilities.some((c) => c.id === filter.capabilityId)) &&
                (shiftHit || hit(p.employee.name, p.skills)),
            );
      const openHit =
        s.short > 0 &&
        filter.show !== 'people' &&
        (!filter.capabilityId || required.some((c) => c.id === filter.capabilityId)) &&
        (shiftHit || required.some((c) => hit(c.name)));
      const plain = filter.show !== 'gaps' && !filter.capabilityId && shiftHit;
      if (people.length || openHit || plain) shifts.push({ ...s, people });
    }
    if (shifts.length || !narrowed) nodes.push({ ...node, shifts });
  }
  return nodes;
}

export interface TreeFigures {
  stations: number;
  staffed: number;
  required: number;
  short: number;
  hours: number;
  /** Share of assignments whose person covers what the station requires; null when nothing is required anywhere. */
  matchPercent: number | null;
  activeStaff: number;
}

export function treeFigures(tree: readonly TreeStation[], days: readonly DayInfo[]): TreeFigures {
  const active = new Set<string>();
  let hours = 0;
  let checked = 0;
  let matched = 0;
  for (const node of tree) {
    const required = node.station?.required_capabilities ?? [];
    for (const s of node.shifts) {
      for (const p of s.people) {
        active.add(p.employee.id);
        p.cells.forEach((cell, i) => {
          if (cell.kind !== 'here') return;
          hours += workHours(s.shift, days[i]);
          if (!required.length) return;
          checked++;
          if (required.every((need) => covers(p.employee.capabilities as Skill[], need, s.days[i].date))) matched++;
        });
      }
    }
  }
  return {
    stations: tree.filter((n) => n.station).length,
    staffed: sum(tree, (n) => n.staffed),
    required: sum(tree, (n) => n.required),
    short: sum(tree, (n) => n.short),
    hours,
    matchPercent: checked ? Math.floor((1000 * matched) / checked) / 10 : null,
    activeStaff: active.size,
  };
}

// ── Periods ─────────────────────────────────────────────────────────

export type TreeView = 'day' | 'week' | 'two-weeks' | 'month';

/** ISO 8601 week number: the week that holds the year's first Thursday is week 1. */
export function isoWeek(date: Date): number {
  const thursday = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  return Math.ceil(((thursday.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

/** "06:00:00" – "14:30:00" → "06–14:30". */
export function compactTime(shift: Shift, day: DayInfo): string {
  const wt = weekdayTimeFor(shift, day.date);
  if (!wt) return '';
  const short = (t: string) => (t.substring(3, 5) === '00' ? t.substring(0, 2) : t.substring(0, 5));
  return `${short(wt.start_time)}–${short(wt.end_time)}`;
}
