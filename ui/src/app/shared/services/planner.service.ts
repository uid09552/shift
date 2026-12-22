import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';

import type { PlanKpis } from './analysis.service';

// ── DTOs matching backend TaskResultDto ───────────────────────────────────────

export interface PlanningPeriodResult {
  start_date: string;
  end_date: string;
}

export interface ShiftAssignment {
  date: string;
  employee_id: string;
  employee_name: string;
  workstation_id: string;
  workstation_name: string;
}

export interface ShiftSchedule {
  shift_id: string;
  shift_name: string;
  assigned_dates: ShiftAssignment[];
}

export interface DaySchedule {
  date: string;
  weekday: string;
  shifts: ShiftSchedule[];
}

export interface DailyPlanEntry {
  date: string;
  /** 'unassigned' is a client-side edit state (no shift, not marked free) — the backend stores it as an opaque string. */
  status: 'assigned' | 'free' | 'unassigned';
  shift_id?: string | null;
  shift_name?: string | null;
  workstation_id?: string | null;
  workstation_name?: string | null;
}

export interface EmployeeDailyPlan {
  employee_id: string;
  employee_name: string;
  daily_plan: DailyPlanEntry[];
}

export interface TaskResultDto {
  status: string;
  objective_value: number;
  planning_period: PlanningPeriodResult;
  schedule: DaySchedule[];
  employee_plans: EmployeeDailyPlan[];
  message?: string;
  /** Plan-quality figures; absent on results stored before they existed. */
  kpis?: PlanKpis;
  /** How the run was started; absent on results stored before automatic planning. */
  source?: 'manual' | 'auto' | 'scenario';
  /** A what-if scenario's name and overrides: never taken as the roster. */
  scenario?: { name: string; overrides?: ScenarioOverrides } | null;
  /** Why there is no plan: what cannot all hold at once. */
  conflicts?: PlanConflict[];
  /** The priorities this proposal follows, when its run returned several. */
  proposal?: ProposalKind;
  /** The run whose proposals belong together. */
  proposal_group?: string;
}

export type ProposalKind = 'balanced' | 'wishes' | 'fairest';

/** One rule or decision that cannot hold together with the others. */
export interface PlanConflict {
  rule: 'locked_assignment' | 'min_staffing' | 'demand' | 'skill_mix' | 'pairing' | string;
  text: string;
  date?: string | null;
  shift_id?: string | null;
  workstation_id?: string | null;
  employee_id?: string | null;
}

/** How far a running calculation is, as the planner last reported. */
export interface PlanProgress {
  /** Filling the slots, or improving a plan that fills them. */
  phase: 'coverage' | 'objective' | string;
  /** Stopping now would return a plan. */
  has_plan: boolean;
  seats_short: number | null;
  elapsed_seconds: number;
  seconds_since_improvement: number | null;
}

/** What a what-if scenario changes about the real planning input. */
export interface ScenarioOverrides {
  absences: { employee_id: string; from_date: string; to_date: string }[];
  closed_workstations: { workstation_id: string; from_date: string; to_date: string }[];
  extra_employees: { name: string; capability_ids: string[]; shift_ids: string[]; weekly_working_hours: number | null; count: number }[];
  min_staffing: { workstation_id: string; min_employees: number }[];
}

export interface ScenarioRequest {
  name: string;
  start_date: string;
  end_date: string;
  overrides: ScenarioOverrides;
}

// ── API Response types ───────────────────────────────────────────────────────

export interface OptimizedShiftResultResponse {
  id: string;
  result: TaskResultDto;
  creation_date: string;
}

export interface PaginatedOptimizedShiftResultsResponse {
  data: OptimizedShiftResultResponse[];
  total: number;
  limit: number;
  offset: number;
}

export interface PlanTaskResponse {
  task_id: string;
}

export interface PlanTaskStatusResponse {
  task_id: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  result_id?: string;
  error_message?: string;
  /** Absent while the run waits in the queue. */
  progress?: PlanProgress;
}

export interface PlanRequest {
  start_date?: string;
  end_date?: string;
  employee_ids?: string[];
  monthly_hours_target_weight?: number;
  /** How many proposals to return, 1–3. */
  proposals?: number;
}

// ── The solver's input, as POST /planner/prepare builds it ────────────────────
// Weekdays are strings "0" (Monday) … "6"; skills and required_skills are
// capability names, and so is a capability's `id` here.

export interface PreparedWeekdayTime {
  weekday: string;
  start_time: string;
  end_time: string;
  min_employees: number;
  max_employees?: number | null;
}

export interface PreparedShift {
  id: string;
  name: string;
  is_night_shift: boolean;
  weekday_times: PreparedWeekdayTime[];
}

export interface PreparedWorkstation {
  id: string;
  name: string;
  required_skills: string[];
  priority: string;
  operating_shifts: string[];
  min_employees: number;
  max_employees?: number | null;
  unavailability: { from_date: string; to_date: string }[];
}

export interface PreparedEmployee {
  id: string;
  name: string;
  skills: string[];
  available_shifts: string[];
  /** Hard absences, YYYY-MM-DD. */
  unavailability: string[];
}

export interface PreparedPlan {
  planning_period: PlanningPeriodResult;
  shifts: PreparedShift[];
  workstations: PreparedWorkstation[];
  employees: PreparedEmployee[];
  capabilities?: { id: string; level?: number; skill_group?: string | null }[];
  constraints?: { max_working_days_per_week?: number | null } | null;
}

export interface PlanningTaskItem {
  id: string;
  status: 'scheduled' | 'done' | 'error' | 'cancelled';
  result_id?: string;
  error_message?: string;
  /** How the run was started: a planner (`manual`) or the schedule (`auto`). */
  source?: 'manual' | 'auto';
  created_at: string;
  updated_at: string;
}

export interface PlanningTasksResponse {
  tasks: PlanningTaskItem[];
  count: number;
}

export interface TakeAsPlanResponse {
  employee_count: number;
  created: number;
  /** Employee-days of published or locked months that differ from the roster — the notices written. */
  changes: number;
  dry_run: boolean;
}

@Injectable({
  providedIn: 'root',
})
export class PlannerService {
  private readonly apiUrl = '/api/v1/planner';

  constructor(private http: HttpClient) {}

  /**
   * POST /planner/plan
   * Triggers the scheduling optimizer asynchronously. Returns a task ID immediately.
   */
  triggerPlan(employeeIds?: string[], startDate?: string, endDate?: string, monthlyHoursWeight?: number, proposals = 1): Observable<PlanTaskResponse> {
    const body: PlanRequest = {};
    if (employeeIds && employeeIds.length > 0) body.employee_ids = employeeIds;
    if (startDate) body.start_date = startDate;
    if (endDate) body.end_date = endDate;
    if (monthlyHoursWeight && monthlyHoursWeight > 0) body.monthly_hours_target_weight = monthlyHoursWeight;
    if (proposals > 1) body.proposals = proposals;
    return this.http.post<PlanTaskResponse>(`${this.apiUrl}/plan`, body);
  }

  /**
   * POST /planner/prepare
   * The exact input a plan would be calculated from, without calculating it.
   */
  preparePlan(employeeIds?: string[], startDate?: string, endDate?: string): Observable<PreparedPlan> {
    const body: PlanRequest = {};
    if (employeeIds && employeeIds.length > 0) body.employee_ids = employeeIds;
    if (startDate) body.start_date = startDate;
    if (endDate) body.end_date = endDate;
    return this.http.post<PreparedPlan>(`${this.apiUrl}/prepare`, body);
  }

  /**
   * GET /planner/plan/:taskId/status
   * Polls the status of an async optimization task.
   */
  getPlanStatus(taskId: string): Observable<PlanTaskStatusResponse> {
    return this.http.get<PlanTaskStatusResponse>(`${this.apiUrl}/plan/${taskId}/status`);
  }

  /** POST /planner/plan/:taskId/stop — ends the search and keeps the best plan so far. */
  stopPlan(taskId: string): Observable<void> {
    return this.http.post<void>(`${this.apiUrl}/plan/${taskId}/stop`, null);
  }

  /** POST /planner/plan/:taskId/cancel — discards the run, waiting or running. */
  cancelPlan(taskId: string): Observable<void> {
    return this.http.post<void>(`${this.apiUrl}/plan/${taskId}/cancel`, null);
  }

  /**
   * GET /planner/optimized-shifts
   * Lists all stored optimized shift results.
   * Use latest=true to get only the most recent result.
   */
  getOptimizedShifts(
    limit?: number,
    offset?: number,
    latest?: boolean,
    scenarios?: boolean,
  ): Observable<PaginatedOptimizedShiftResultsResponse> {
    let params = new HttpParams();
    if (scenarios) {
      params = params.set('scenarios', 'true');
    }
    if (limit !== undefined) {
      params = params.set('limit', limit.toString());
    }
    if (offset !== undefined) {
      params = params.set('offset', offset.toString());
    }
    if (latest !== undefined) {
      params = params.set('latest', latest.toString());
    }
    return this.http.get<PaginatedOptimizedShiftResultsResponse>(
      `${this.apiUrl}/optimized-shifts`,
      { params }
    );
  }

  /** POST /planner/scenarios — solve a what-if scenario; poll its task like any run. */
  createScenario(request: ScenarioRequest): Observable<PlanTaskResponse> {
    return this.http.post<PlanTaskResponse>(`${this.apiUrl}/scenarios`, request);
  }

  /**
   * GET /planner/optimized-shifts/:result_id
   * Gets a specific optimized shift result by ID.
   */
  getOptimizedShift(resultId: string): Observable<OptimizedShiftResultResponse> {
    return this.http.get<OptimizedShiftResultResponse>(
      `${this.apiUrl}/optimized-shifts/${resultId}`
    );
  }

  /**
   * PUT /planner/optimized-shifts/:result_id
   * Overwrites the stored proposed schedule (used to persist manual edits made in the scheduler UI).
   */
  updateOptimizedShift(resultId: string, result: TaskResultDto): Observable<OptimizedShiftResultResponse> {
    return this.http.put<OptimizedShiftResultResponse>(`${this.apiUrl}/optimized-shifts/${resultId}`, result);
  }

  /**
   * DELETE /planner/optimized-shifts/:result_id
   * Deletes a specific optimized shift result.
   */
  deleteOptimizedShift(resultId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/optimized-shifts/${resultId}`);
  }

  /**
   * POST /planner/optimized-shifts/:result_id/take-as-plan
   * Overwrites the confirmed shift plans for the result's planning period (optionally scoped
   * to a subset of employees) with this result's assignments/free days. Runs entirely
   * server-side in one transaction — no per-employee/per-entry API calls needed from the UI.
   * With `dryRun` nothing is written; `changes` says how many published days it would change.
   */
  takeAsPlan(resultId: string, employeeIds?: string[], dryRun = false): Observable<TakeAsPlanResponse> {
    const body: { employee_ids?: string[]; dry_run?: boolean } = {};
    if (employeeIds && employeeIds.length) body.employee_ids = employeeIds;
    if (dryRun) body.dry_run = true;
    return this.http.post<TakeAsPlanResponse>(`${this.apiUrl}/optimized-shifts/${resultId}/take-as-plan`, body);
  }

  /**
   * GET /planner/tasks
   * Lists all planning tasks from the database.
   */
  getPlanningTasks(): Observable<PlanningTasksResponse> {
    return this.http.get<PlanningTasksResponse>(`${this.apiUrl}/tasks`);
  }

  /**
   * DELETE /planner/tasks/:task_id
   * Deletes a planning task (e.g. failed jobs).
   */
  deletePlanningTask(taskId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/tasks/${taskId}`);
  }
}
