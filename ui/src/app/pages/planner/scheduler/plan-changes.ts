import { ConfirmedShiftPlan } from '../../../shared/services/confirmed-shift-plan.service';
import { MonthStatus } from '../../../shared/services/roster.service';
import { EmployeeDailyPlan, OptimizedShiftResultResponse } from '../../../shared/services/planner.service';

/** What a roster day holds, as far as a change is concerned. */
export interface RosterCell {
  shiftId: string | null;
  workstationId: string | null;
  absence: string | null;
}

/** One employee-day a proposal would change in a published or locked month. */
export interface PlanChange {
  employeeId: string;
  employeeName: string;
  date: string;
  before: RosterCell | null;
  after: RosterCell | null;
  /** Inside the freeze window: changing it needs a reason. */
  frozen: boolean;
}

export interface PlanChangeSummary {
  /** People with at least one changed day. */
  people: number;
  /** Changed employee-days — what `changes` of the take-as-plan preview counts. */
  days: number;
  /** Of those, days inside the freeze window. */
  frozen: number;
}

/** `YYYY-MM-DD` → its month `YYYY-MM`. */
const monthOf = (date: string): string => date.slice(0, 7);

/**
 * A published shift without a workstation that keeps its shift and gets one is
 * no change — the solver and the backend's dry run count the same way.
 */
const sameCell = (a: RosterCell | null, b: RosterCell | null): boolean =>
  (!!a?.shiftId && !a.workstationId && a.shiftId === b?.shiftId) ||
  ((a?.shiftId ?? null) === (b?.shiftId ?? null) &&
    (a?.workstationId ?? null) === (b?.workstationId ?? null) &&
    (a?.absence ?? null) === (b?.absence ?? null));

function cellOfPlan(plan: ConfirmedShiftPlan): RosterCell {
  return {
    shiftId: plan.shift_id,
    workstationId: plan.workstation_id,
    absence: plan.is_present ? null : (plan.absence_type ?? 'free'),
  };
}

/** The proposal's entry for one day, as Take as Plan would write it. */
function cellOfProposal(entry: EmployeeDailyPlan['daily_plan'][number]): RosterCell | null {
  if (entry.status === 'assigned' && entry.shift_id) {
    return { shiftId: entry.shift_id, workstationId: entry.workstation_id ?? null, absence: null };
  }
  if (entry.status === 'free') return { shiftId: null, workstationId: null, absence: 'free' };
  return null;
}

function* daysBetween(from: string, to: string): Generator<string> {
  const end = new Date(to + 'T00:00:00Z');
  for (let d = new Date(from + 'T00:00:00Z'); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    yield d.toISOString().slice(0, 10);
  }
}

/**
 * The employee-days Take as Plan would change in published or locked months —
 * the same rule the backend counts for its dry run (`count_period_changes`):
 * for every planned employee, every day of the period in such a month, the
 * roster entry as it is against the proposal's entry (none where the proposal
 * has none, which removes the roster's).
 *
 * `today` and `freezeDays` give the freeze window: today … today + freezeDays − 1.
 */
export function changesVsPublished(
  result: OptimizedShiftResultResponse,
  roster: ConfirmedShiftPlan[],
  months: ReadonlyMap<string, MonthStatus>,
  today: string,
  freezeDays: number,
  onlyEmployees?: ReadonlySet<string>,
): PlanChange[] {
  const { start_date, end_date } = result.result.planning_period;
  const plans = (result.result.employee_plans as EmployeeDailyPlan[] | undefined) ?? [];
  const freezeEnd = new Date(today + 'T00:00:00Z');
  freezeEnd.setUTCDate(freezeEnd.getUTCDate() + freezeDays);
  const freezeEndIso = freezeEnd.toISOString().slice(0, 10);

  const rosterBy = new Map<string, RosterCell>();
  for (const plan of roster) rosterBy.set(`${plan.employee_id}|${plan.date}`, cellOfPlan(plan));

  const changes: PlanChange[] = [];
  for (const ep of plans) {
    if (onlyEmployees && !onlyEmployees.has(ep.employee_id)) continue;
    const proposed = new Map(ep.daily_plan.map((e) => [e.date, cellOfProposal(e)] as const));
    for (const date of daysBetween(start_date, end_date)) {
      const status = months.get(monthOf(date));
      if (!status || status === 'draft') continue;
      const before = rosterBy.get(`${ep.employee_id}|${date}`) ?? null;
      const after = proposed.get(date) ?? null;
      if (sameCell(before, after)) continue;
      changes.push({
        employeeId: ep.employee_id,
        employeeName: ep.employee_name,
        date,
        before,
        after,
        frozen: date >= today && date < freezeEndIso,
      });
    }
  }
  return changes;
}

export function summarize(changes: readonly PlanChange[]): PlanChangeSummary {
  return {
    people: new Set(changes.map((c) => c.employeeId)).size,
    days: changes.length,
    frozen: changes.filter((c) => c.frozen).length,
  };
}
