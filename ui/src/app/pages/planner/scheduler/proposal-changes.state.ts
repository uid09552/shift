import { Injectable, inject } from '@angular/core';
import { forkJoin, of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { ConfirmedShiftPlan, ConfirmedShiftPlanService } from '../../../shared/services/confirmed-shift-plan.service';
import { OptimizedShiftResultResponse } from '../../../shared/services/planner.service';
import { PlannerSettingsService } from '../../../shared/services/planner-settings.service';
import { MonthStatus, RosterService } from '../../../shared/services/roster.service';
import { PlanChange, PlanChangeSummary, changesVsPublished, summarize } from './plan-changes';

const todayIso = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * What the proposal on screen would change in published or locked months — who
 * is disturbed — kept for the Proposal tab's overlay and for Take as Plan,
 * which repeats the summary. The roster is read once per result; edits to the
 * proposal only recompute the difference. Provided by the scheduler page.
 */
@Injectable()
export class ProposalChangesState {
  private readonly plans = inject(ConfirmedShiftPlanService);
  private readonly rosterMonths = inject(RosterService);
  private readonly settings = inject(PlannerSettingsService);

  changes: PlanChange[] = [];
  summary: PlanChangeSummary = { people: 0, days: 0, frozen: 0 };
  /** The period touches a published or locked month at all. */
  affectsPublished = false;
  loading = false;
  failed = false;
  /** The overlay is on: changed cells are marked, the old shift ghosted. */
  show = true;
  /** Only the people with a changed day. */
  onlyAffected = false;
  /** Bumped when the difference changes: views rebuild from it. */
  version = 0;

  private resultId: string | null = null;
  private roster: ConfirmedShiftPlan[] = [];
  private months = new Map<string, MonthStatus>();
  private freezeDays = 7;

  private cells = new Map<string, PlanChange>();

  /** The change at one employee-day, if the proposal alters it. */
  changeAt(employeeId: string, date: string): PlanChange | undefined {
    return this.cells.get(`${employeeId}|${date}`);
  }

  isAffected(employeeId: string): boolean {
    return this.changes.some((c) => c.employeeId === employeeId);
  }

  /** The proposal on screen is another one, or was edited. */
  update(result: OptimizedShiftResultResponse | null): void {
    if (!result) {
      this.reset();
      return;
    }
    if (result.id === this.resultId) {
      this.recompute(result);
      return;
    }
    this.resultId = result.id;
    this.loading = true;
    this.failed = false;
    const { start_date, end_date } = result.result.planning_period;
    const limit = Math.max(500, (result.result.employee_plans?.length ?? 0) * 62);
    forkJoin({
      months: this.rosterMonths.listMonths(start_date.slice(0, 7), end_date.slice(0, 7)),
      roster: this.plans.getConfirmedShiftPlans(start_date, end_date, limit, 0),
      settings: this.settings.getPlannerSettings().pipe(catchError(() => of(null))),
    }).subscribe({
      next: ({ months, roster, settings }) => {
        if (this.resultId !== result.id) return;
        this.months = new Map(months.map((m) => [m.month, m.status]));
        this.roster = roster.data;
        this.freezeDays = settings?.freeze_days ?? 7;
        this.loading = false;
        this.recompute(result);
      },
      error: () => {
        if (this.resultId !== result.id) return;
        this.loading = false;
        this.failed = true;
        this.reset(true);
      },
    });
  }

  private recompute(result: OptimizedShiftResultResponse): void {
    this.affectsPublished = [...this.months.values()].some((s) => s !== 'draft');
    this.changes = this.affectsPublished
      ? changesVsPublished(result, this.roster, this.months, todayIso(), this.freezeDays)
      : [];
    this.cells = new Map(this.changes.map((c) => [`${c.employeeId}|${c.date}`, c]));
    this.summary = summarize(this.changes);
    this.version++;
  }

  private reset(keepId = false): void {
    if (!keepId) this.resultId = null;
    this.changes = [];
    this.cells = new Map();
    this.summary = { people: 0, days: 0, frozen: 0 };
    this.affectsPublished = false;
    this.version++;
  }
}
