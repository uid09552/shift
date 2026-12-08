import { CalendarTableCellData, CalendarTableRow } from '../../../shared/components/ui/calendar-table/calendar-table.component';
import {
  DailyPlanEntry,
  DaySchedule,
  EmployeeDailyPlan,
  OptimizedShiftResultResponse,
  ShiftAssignment,
} from '../../../shared/services/planner.service';
import { Shift } from '../../../shared/services/shift.service';
import { Workstation } from '../../../shared/services/workstation.service';

export type CellMap = Map<string, Map<string, CalendarTableCellData>>;

export interface ProposalGrid {
  rows: CalendarTableRow[];
  cellMap: CellMap;
}

/** A proposal's grid, both ways round, and the colour each shift got. */
export interface ProposalGrids {
  workstation: ProposalGrid;
  employee: ProposalGrid;
  /** Shift id → palette index, in order of first appearance. */
  shiftColors: Map<string, number>;
}

export type AssignmentStatus = 'assigned' | 'free' | 'unassigned';

export interface AssignmentChange {
  status: AssignmentStatus;
  shiftId: string | null;
  workstationId: string | null;
}

const SHIFT_PALETTE = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#06B6D4', '#84CC16'];

export function shiftColor(index: number): string {
  return SHIFT_PALETTE[index % SHIFT_PALETTE.length];
}

export function employeePlans(result: OptimizedShiftResultResponse | null): EmployeeDailyPlan[] {
  return (result?.result.employee_plans as EmployeeDailyPlan[] | undefined) ?? [];
}

export function buildProposalGrids(result: OptimizedShiftResultResponse | null): ProposalGrids {
  const schedule: DaySchedule[] = result?.result.schedule ?? [];
  const shiftColors = new Map<string, number>();
  const workstationNames = new Map<string, string>();
  for (const day of schedule) {
    for (const shift of day.shifts) {
      if (!shiftColors.has(shift.shift_id)) shiftColors.set(shift.shift_id, shiftColors.size);
      for (const a of shift.assigned_dates) {
        if (!workstationNames.has(a.workstation_id)) workstationNames.set(a.workstation_id, a.workstation_name);
      }
    }
  }

  // Workstation rows: per day, the shifts worked there and who works them.
  const wsCells: CellMap = new Map();
  for (const [wsId] of workstationNames) {
    const dateMap = new Map<string, CalendarTableCellData>();
    for (const day of schedule) {
      const groups: CalendarTableCellData['groups'] = [];
      for (const shift of day.shifts) {
        const assignments = shift.assigned_dates.filter((a) => a.workstation_id === wsId);
        if (assignments.length > 0) {
          groups.push({
            shiftId: shift.shift_id,
            shiftName: shift.shift_name,
            shiftColor: shiftColor(shiftColors.get(shift.shift_id) ?? 0),
            employeeNames: assignments.map((a) => a.employee_name),
            assignments: assignments.map((a) => ({ employeeId: a.employee_id, employeeName: a.employee_name })),
          });
        }
      }
      if (groups.length > 0) dateMap.set(day.date, { groups });
    }
    wsCells.set(wsId, dateMap);
  }

  // Employee rows: per day, the shift and where — or a free day.
  const plans = result ? employeePlans(result) : [];
  const empCells: CellMap = new Map();
  for (const ep of plans) {
    const dateMap = new Map<string, CalendarTableCellData>();
    for (const entry of ep.daily_plan) {
      if (entry.status === 'assigned' && entry.shift_id) {
        dateMap.set(entry.date, {
          groups: [{
            shiftId: entry.shift_id,
            shiftName: entry.shift_name ?? '',
            shiftColor: shiftColor(shiftColors.get(entry.shift_id) ?? 0),
            employeeNames: entry.workstation_name ? [entry.workstation_name] : [],
            assignments: [{ employeeId: ep.employee_id, employeeName: ep.employee_name }],
          }],
        });
      } else if (entry.status === 'free') {
        dateMap.set(entry.date, {
          groups: [{
            shiftId: 'free',
            shiftName: 'Free',
            shiftColor: '#9CA3AF',
            employeeNames: [],
            assignments: [{ employeeId: ep.employee_id, employeeName: ep.employee_name }],
          }],
        });
      }
    }
    if (dateMap.size > 0) empCells.set(ep.employee_id, dateMap);
  }

  return {
    workstation: { rows: [...workstationNames].map(([id, name]) => ({ id, name })), cellMap: wsCells },
    employee: { rows: plans.map((ep) => ({ id: ep.employee_id, name: ep.employee_name })), cellMap: empCells },
    shiftColors,
  };
}

/** Rows whose name contains the search term, and their cells. */
export function filterGrid(grid: ProposalGrid, term: string): ProposalGrid {
  const q = term.trim().toLowerCase();
  if (!q) return grid;
  const rows = grid.rows.filter((row) => row.name.toLowerCase().includes(q));
  const ids = new Set(rows.map((r) => r.id));
  return { rows, cellMap: new Map([...grid.cellMap].filter(([id]) => ids.has(id))) };
}

export function findDailyPlanEntry(
  result: OptimizedShiftResultResponse | null,
  employeeId: string,
  date: string,
): DailyPlanEntry | undefined {
  return employeePlans(result).find((ep) => ep.employee_id === employeeId)?.daily_plan.find((d) => d.date === date);
}

/** Sets one employee-day of the proposal in place. Rebuild the schedule afterwards. */
export function applyAssignment(
  result: OptimizedShiftResultResponse,
  employee: { id: string; name: string },
  date: string,
  change: AssignmentChange,
  lookup: { shifts: Shift[]; workstations: Workstation[] },
): void {
  const plans = result.result.employee_plans as EmployeeDailyPlan[];
  let ep = plans.find((p) => p.employee_id === employee.id);
  if (!ep) {
    ep = { employee_id: employee.id, employee_name: employee.name, daily_plan: [] };
    plans.push(ep);
  }
  const assigned = change.status === 'assigned';
  const shift = assigned && change.shiftId ? lookup.shifts.find((s) => s.id === change.shiftId) : undefined;
  const workstation = assigned && change.workstationId ? lookup.workstations.find((w) => w.id === change.workstationId) : undefined;
  const next: DailyPlanEntry = {
    date,
    status: change.status,
    shift_id: assigned ? change.shiftId : null,
    shift_name: assigned ? (shift?.name ?? null) : null,
    workstation_id: assigned ? change.workstationId : null,
    workstation_name: assigned ? (workstation?.name ?? null) : null,
  };
  const entry = ep.daily_plan.find((d) => d.date === date);
  if (entry) Object.assign(entry, next);
  else ep.daily_plan.push(next);
}

/** The day-by-shift schedule, rebuilt from the per-employee plans after an edit. */
export function rebuildSchedule(
  result: OptimizedShiftResultResponse,
  lookup: { shifts: Shift[]; workstations: Workstation[]; locale: string },
): void {
  interface Bucket { shiftName: string; assignments: ShiftAssignment[] }
  const dayMap = new Map<string, Map<string, Bucket>>();
  for (const ep of employeePlans(result)) {
    for (const entry of ep.daily_plan) {
      if (entry.status !== 'assigned' || !entry.shift_id || !entry.workstation_id) continue;
      let shiftMap = dayMap.get(entry.date);
      if (!shiftMap) {
        shiftMap = new Map();
        dayMap.set(entry.date, shiftMap);
      }
      let bucket = shiftMap.get(entry.shift_id);
      if (!bucket) {
        bucket = {
          shiftName: entry.shift_name || lookup.shifts.find((s) => s.id === entry.shift_id)?.name || entry.shift_id,
          assignments: [],
        };
        shiftMap.set(entry.shift_id, bucket);
      }
      bucket.assignments.push({
        date: entry.date,
        employee_id: ep.employee_id,
        employee_name: ep.employee_name,
        workstation_id: entry.workstation_id,
        workstation_name: entry.workstation_name || lookup.workstations.find((w) => w.id === entry.workstation_id)?.name || '',
      });
    }
  }
  result.result.schedule = [...dayMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, shiftMap]) => ({
      date,
      weekday: new Date(date + 'T00:00:00').toLocaleDateString(lookup.locale, { weekday: 'long' }),
      shifts: [...shiftMap.entries()].map(([shiftId, bucket]) => ({
        shift_id: shiftId,
        shift_name: bucket.shiftName,
        assigned_dates: bucket.assignments,
      })),
    }));
}
