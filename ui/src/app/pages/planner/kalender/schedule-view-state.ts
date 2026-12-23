/**
 * What a saved view of the Schedule page holds: the view and lens, and which
 * workstations, shifts, capabilities and people the grid shows. Empty lists mean "all".
 */
import type { GroupMode } from './plan-groups';

export type ScheduleView = 'day' | 'week' | 'month';

export interface ScheduleViewState {
  view: ScheduleView;
  group: GroupMode;
  wishesOnly: boolean;
  /** People planned at one of these in the visible period; the workstation lens shows only these rows. */
  workstations: string[];
  /** People planned on one of these in the visible period; both lenses show only these shifts. */
  shifts: string[];
  /** People holding at least one of these. */
  capabilities: string[];
  /** Exactly these people. */
  employees: string[];
}

export type ScheduleFilters = Pick<ScheduleViewState, 'workstations' | 'shifts' | 'capabilities' | 'employees'>;

export const EMPTY_FILTERS: ScheduleFilters = {
  workstations: [],
  shifts: [],
  capabilities: [],
  employees: [],
};

const VIEWS: ScheduleView[] = ['day', 'week', 'month'];
const GROUPS: GroupMode[] = ['employee', 'workstation', 'shift'];

function ids(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string'))] : [];
}

/**
 * A stored view's filters, made safe to apply: unknown fields dropped, wrong
 * types replaced by the defaults, and the lens and wishes only where the view
 * offers them — as the page itself would.
 */
export function normalizeViewState(raw: unknown): ScheduleViewState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const view = VIEWS.includes(r['view'] as ScheduleView) ? (r['view'] as ScheduleView) : 'week';
  const group = view === 'week' && GROUPS.includes(r['group'] as GroupMode) ? (r['group'] as GroupMode) : 'employee';
  return {
    view,
    group,
    wishesOnly: view === 'month' && r['wishesOnly'] === true,
    workstations: ids(r['workstations']),
    shifts: ids(r['shifts']),
    capabilities: ids(r['capabilities']),
    employees: ids(r['employees']),
  };
}

/** How many filters narrow the grid (each list counts once). */
export function activeFilterCount(state: ScheduleFilters): number {
  return [state.workstations, state.shifts, state.capabilities, state.employees].filter((list) => list.length > 0).length;
}

/** Whether two states show the same thing; list order does not matter. */
export function sameViewState(a: ScheduleViewState, b: ScheduleViewState): boolean {
  const same = (x: string[], y: string[]) => x.length === y.length && [...x].sort().join() === [...y].sort().join();
  return (
    a.view === b.view &&
    a.group === b.group &&
    a.wishesOnly === b.wishesOnly &&
    same(a.workstations, b.workstations) &&
    same(a.shifts, b.shifts) &&
    same(a.capabilities, b.capabilities) &&
    same(a.employees, b.employees)
  );
}

/** Where and on what someone is planned on one day. */
export interface PlannedAt {
  workstation_id: string | null;
  shift_id: string | null;
}

/** Whether an entry is at a picked workstation and on a picked shift (nothing picked = any). */
export function inPicks(at: PlannedAt, picks: Pick<ScheduleFilters, 'workstations' | 'shifts'>): boolean {
  return (
    (!picks.workstations.length || (!!at.workstation_id && picks.workstations.includes(at.workstation_id))) &&
    (!picks.shifts.length || (!!at.shift_id && picks.shifts.includes(at.shift_id)))
  );
}

interface Filterable {
  id: string;
  capabilities?: { id: string }[];
}

/**
 * The people the grid shows: the free-text search, then each filter in turn.
 * `plannedOf(id)` is where and on what that person is planned in the visible
 * period; with workstations and shifts picked, one entry has to fit both.
 */
export function filterPeople<E extends Filterable & { name: string }>(
  people: E[],
  state: ScheduleFilters,
  term: string,
  plannedOf: (employeeId: string) => PlannedAt[],
): E[] {
  const q = term.trim().toLowerCase();
  return people.filter((p) => {
    if (q && !p.name.toLowerCase().includes(q)) return false;
    if (state.employees.length && !state.employees.includes(p.id)) return false;
    if (state.capabilities.length && !(p.capabilities ?? []).some((c) => state.capabilities.includes(c.id))) return false;
    if ((state.workstations.length || state.shifts.length) && !plannedOf(p.id).some((at) => inPicks(at, state))) return false;
    return true;
  });
}
