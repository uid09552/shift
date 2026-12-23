/**
 * The shapes behind the schedule grid's two grouped lenses.
 *
 * The default grid answers "what is this employee doing this week". The
 * workstation and shift lenses answer the planner's other two questions —
 * "is this station covered" and "who is on this shift, where" — from the same
 * confirmed plans, read-only. Building them once per load keeps the templates
 * free of per-cell searching.
 */
import { ConfirmedShiftPlan } from '../../../shared/services/confirmed-shift-plan.service';
import { Shift, WeekdayTime } from '../../../shared/services/shift.service';
import { Workstation } from '../../../shared/services/workstation.service';
import { inPicks } from './schedule-view-state';

export interface DayInfo {
  date: Date;
  label: string;
  dayNum: number;
  isToday: boolean;
}

/** How the grid's rows are grouped. `employee` is the editable default. */
export type GroupMode = 'employee' | 'workstation' | 'shift';

/** One person assigned to one shift on one day. */
export interface AssignedPerson {
  employeeId: string;
  employeeName: string;
  plan: ConfirmedShiftPlan;
  /** The other axis of the current lens: the station in the shift view, the shift in the workstation view. */
  shift: Shift | null;
  workstation: Workstation | null;
}

/** The people on one shift inside one cell, measured against its minimum. */
export interface ShiftBucket {
  shift: Shift | null;
  people: AssignedPerson[];
  /** Minimum this bucket is read against; 0 when none is configured. */
  required: number;
}

export interface GroupedCell {
  dateStr: string;
  day: DayInfo;
  buckets: ShiftBucket[];
  total: number;
  /** True when any bucket has fewer people than its minimum. */
  understaffed: boolean;
  /** The row's workstation is deactivated or inside a closure period that day. */
  closed: boolean;
}

/** A row of the workstation lens: one station across the visible period. */
export interface WorkstationRow {
  key: string;
  workstation: Workstation | null;
  cells: GroupedCell[];
  total: number;
}

/** A block of the shift lens: the shift, then the stations it is staffed at. */
export interface ShiftRow {
  key: string;
  shift: Shift | null;
  cells: GroupedCell[];
  total: number;
  stations: {
    key: string;
    workstation: Workstation | null;
    cells: GroupedCell[];
    total: number;
  }[];
}

/** What a click on a grouped cell hands back to the details panel. */
export interface CellDetail {
  day: DayInfo;
  /** Row heading the cell came from — a station name or a shift name. */
  title: string;
  color: string | null;
  buckets: ShiftBucket[];
  total: number;
}

/** Stored weekdays run 0 = Monday … 6 = Sunday; JavaScript's run 0 = Sunday. */
export function weekdayIndex(date: Date): number {
  return (date.getDay() + 6) % 7;
}

export function weekdayTimeFor(shift: Shift | null, date: Date): WeekdayTime | null {
  return shift?.weekday_times?.find((t) => t.weekday === weekdayIndex(date)) ?? null;
}

/** "08:00:00" → "08:00". */
export function trimSeconds(time: string): string {
  return time.substring(0, 5);
}

/**
 * A shift whose end_time is at or before its start_time runs past midnight, so
 * the range is marked as ending on the next day rather than reading backwards.
 */
export function formatTimeRange(wt: WeekdayTime | null): string {
  if (!wt) return '';
  const start = trimSeconds(wt.start_time);
  const end = trimSeconds(wt.end_time);
  return end <= start ? `${start} – ${end} +1` : `${start} – ${end}`;
}

// ── Building the lenses ─────────────────────────────────────────────

/** What the lenses are built from: the visible people's plans over the visible days. */
export interface GroupInput {
  days: DayInfo[];
  employees: readonly { id: string; name: string }[];
  plans: ReadonlyMap<string, ReadonlyMap<string, ConfirmedShiftPlan>>;
  shifts: readonly Shift[];
  workstations: readonly Workstation[];
  /** The workstation and shift filters: only these get rows and people (empty = all). */
  picks: { workstations: string[]; shifts: string[] };
  /** Some people are filtered out, so a count against a minimum would say nothing. */
  partial?: boolean;
  /** Deactivated, or inside a closure period, on that day. */
  isClosed: (workstation: Workstation | null, day: DayInfo) => boolean;
  /** `YYYY-MM-DD` of a day. */
  dateKey: (date: Date) => string;
}

/**
 * The workstation and shift rows, derived from the confirmed plans. Cheap
 * enough to run on every change (visible employees × days), and done once per
 * change rather than in a template getter.
 */
export function buildGroupRows(input: GroupInput): { workstationRows: WorkstationRow[]; shiftRows: ShiftRow[] } {
  const byDate = collectAssignments(input);
  return { workstationRows: buildWorkstationRows(input, byDate), shiftRows: buildShiftRows(input, byDate) };
}

/** Every present, shift-bearing plan of the visible employees, by date. */
function collectAssignments(input: GroupInput): Map<string, AssignedPerson[]> {
  const byDate = new Map<string, AssignedPerson[]>();
  for (const day of input.days) byDate.set(input.dateKey(day.date), []);
  for (const employee of input.employees) {
    const plans = input.plans.get(employee.id);
    if (!plans) continue;
    for (const day of input.days) {
      const dateStr = input.dateKey(day.date);
      const plan = plans.get(dateStr);
      if (!plan || !plan.is_present || !plan.shift_id || !inPicks(plan, input.picks)) continue;
      byDate.get(dateStr)!.push({
        employeeId: employee.id,
        employeeName: employee.name,
        plan,
        shift: input.shifts.find((s) => s.id === plan.shift_id) ?? null,
        workstation: plan.workstation_id ? input.workstations.find((w) => w.id === plan.workstation_id) ?? null : null,
      });
    }
  }
  return byDate;
}

/** Buckets the people of one cell by shift, in the shifts' configured order. */
function bucketByShift(input: GroupInput, people: AssignedPerson[], required: number): ShiftBucket[] {
  const order = (shift: Shift | null): number => {
    const index = shift ? input.shifts.findIndex((s) => s.id === shift.id) : -1;
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  const buckets = new Map<string, ShiftBucket>();
  for (const person of people) {
    const key = person.shift?.id ?? 'none';
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { shift: person.shift, people: [], required };
      buckets.set(key, bucket);
    }
    bucket.people.push(person);
  }
  return [...buckets.values()].sort((a, b) => order(a.shift) - order(b.shift));
}

function groupedCell(input: GroupInput, day: DayInfo, buckets: ShiftBucket[], closed = false): GroupedCell {
  return {
    dateStr: input.dateKey(day.date),
    day,
    buckets,
    total: buckets.reduce((sum, b) => sum + b.people.length, 0),
    understaffed: buckets.some((b) => b.required > 0 && b.people.length < b.required),
    closed,
  };
}

/** A station's minimum on one day: none while it is closed. */
function stationMinimum(input: GroupInput, workstation: Workstation | null, day: DayInfo): number {
  return input.partial || input.isClosed(workstation, day) ? 0 : (workstation?.min_employees ?? 0);
}

/**
 * One row per workstation — including stations nobody is assigned to, since an
 * empty row is exactly what a planner is looking for. Plans without a
 * workstation collect in a trailing row, and only when there are any.
 */
function buildWorkstationRows(input: GroupInput, byDate: Map<string, AssignedPerson[]>): WorkstationRow[] {
  const picked = input.picks.workstations;
  const stations: (Workstation | null)[] = input.workstations.filter((w) => !picked.length || picked.includes(w.id));
  if ([...byDate.values()].some((people) => people.some((p) => !p.workstation))) stations.push(null);

  return stations.map((workstation) => {
    const cells = input.days.map((day) => {
      const people = (byDate.get(input.dateKey(day.date)) ?? []).filter(
        (p) => (p.workstation?.id ?? null) === (workstation?.id ?? null),
      );
      return groupedCell(
        input,
        day,
        bucketByShift(input, people, stationMinimum(input, workstation, day)),
        input.isClosed(workstation, day),
      );
    });
    return { key: workstation?.id ?? 'none', workstation, cells, total: cells.reduce((sum, c) => sum + c.total, 0) };
  });
}

/**
 * Shifts as the primary object, each with the workstations it is staffed at and
 * the people on them. A station appears under a shift when it is configured to
 * run that shift or when somebody is actually assigned there, so a station that
 * should be covered but is not still shows up.
 */
function buildShiftRows(input: GroupInput, byDate: Map<string, AssignedPerson[]>): ShiftRow[] {
  const picked = input.picks;
  const wholeShift = !input.partial && !picked.workstations.length;
  return input.shifts.filter((s) => !picked.shifts.length || picked.shifts.includes(s.id)).map((shift) => {
    const peopleOn = (day: DayInfo): AssignedPerson[] =>
      (byDate.get(input.dateKey(day.date)) ?? []).filter((p) => p.shift?.id === shift.id);

    const cells = input.days.map((day) =>
      groupedCell(input, day, [
        { shift, people: peopleOn(day), required: wholeShift ? (weekdayTimeFor(shift, day.date)?.min_employees ?? 0) : 0 },
      ]),
    );

    const stations: (Workstation | null)[] = input.workstations.filter(
      (w) =>
        (!picked.workstations.length || picked.workstations.includes(w.id)) &&
        ((w.available && w.active_shift_ids?.includes(shift.id)) ||
          input.days.some((day) => peopleOn(day).some((p) => p.workstation?.id === w.id))),
    );
    if (input.days.some((day) => peopleOn(day).some((p) => !p.workstation))) stations.push(null);

    return {
      key: shift.id,
      shift,
      cells,
      total: cells.reduce((sum, c) => sum + c.total, 0),
      stations: stations.map((workstation) => {
        const stationCells = input.days.map((day) => {
          const people = peopleOn(day).filter((p) => (p.workstation?.id ?? null) === (workstation?.id ?? null));
          return groupedCell(
            input,
            day,
            [{ shift, people, required: stationMinimum(input, workstation, day) }],
            input.isClosed(workstation, day),
          );
        });
        return {
          key: workstation?.id ?? 'none',
          workstation,
          cells: stationCells,
          total: stationCells.reduce((sum, c) => sum + c.total, 0),
        };
      }),
    };
  });
}
