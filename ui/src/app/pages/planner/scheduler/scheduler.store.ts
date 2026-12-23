import { Injectable, OnDestroy, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Subject, Subscription, forkJoin, interval, of } from 'rxjs';
import { catchError, startWith, switchMap, takeWhile } from 'rxjs/operators';
import {
  OptimizedShiftResultResponse,
  PlannerService,
  PlanProgress,
  PlanningTaskItem,
} from '../../../shared/services/planner.service';
import { ALL_EMPLOYEES, Employee, EmployeeService } from '../../../shared/services/employee.service';
import { Shift, ShiftService } from '../../../shared/services/shift.service';
import { Workstation, WorkstationService } from '../../../shared/services/workstation.service';
import {
  WorkstationUnavailability,
  WorkstationUnavailabilityService,
  isClosedOn,
} from '../../../shared/services/workstation-unavailability.service';
import { PlannerSettingsService } from '../../../shared/services/planner-settings.service';
import { UndoService } from '../../../shared/services/undo.service';
import { ConfirmDialogService } from '../../../shared/components/ui/confirm-dialog/confirm-dialog.service';
import { TranslationService } from '../../../shared/i18n/translation.service';
import { PlanCheckState } from './plan-check.state';
import { ProposalChangesState } from './proposal-changes.state';
import { PlanInputs } from './plan-inputs';

/** The optimizer's sections, in the order a planner works through them. */
export const OPTIMIZER_TABS = ['calculate', 'proposal', 'check', 'compare', 'runs'] as const;
export type OptimizerTab = (typeof OPTIMIZER_TABS)[number];

export function isOptimizerTab(value: string | null): value is OptimizerTab {
  return !!value && (OPTIMIZER_TABS as readonly string[]).includes(value);
}

/** Proposal edits made on this page; forgotten when it closes. */
export const SCHEDULER_UNDO_SCOPE = 'scheduler';

/**
 * State of the optimizer page that more than one tab reads: the stored runs,
 * the proposal on screen, the staff/shift/workstation lists, the running
 * calculation and Take as Plan. Provided by `SchedulerComponent`, so each visit
 * to the page starts afresh, and the tabs — which are created and destroyed as
 * they are opened — keep what the planner set up between them.
 */
@Injectable()
export class SchedulerStore implements OnDestroy {
  private readonly planner = inject(PlannerService);
  private readonly employeeService = inject(EmployeeService);
  private readonly shiftService = inject(ShiftService);
  private readonly workstationService = inject(WorkstationService);
  private readonly closureService = inject(WorkstationUnavailabilityService);
  private readonly plannerSettings = inject(PlannerSettingsService);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly translations = inject(TranslationService);
  private readonly undo = inject(UndoService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly check = inject(PlanCheckState);
  readonly proposalChanges = inject(ProposalChangesState);

  // ── Data ──────────────────────────────────────────────────────────
  latestResult: OptimizedShiftResultResponse | null = null;
  selectedResult: OptimizedShiftResultResponse | null = null;
  allResults: OptimizedShiftResultResponse[] = [];
  /** What-if scenarios: offered on the Compare tab only, never as the proposal. */
  scenarioResults: OptimizedShiftResultResponse[] = [];
  planningTasks: PlanningTaskItem[] = [];
  employees: Employee[] = [];
  shifts: Shift[] = [];
  workstations: Workstation[] = [];
  /** Every workstation closure, so the editor can grey out a station closed on the edited day. */
  closures: WorkstationUnavailability[] = [];
  /** A labor-law profile is selected in the planner settings. */
  laborLawActive = false;

  /** Bumped whenever the proposal on screen, or its content, changes — views rebuild from it. */
  resultVersion = 0;
  /** The lists of runs and scenarios arrived or changed. */
  readonly listsChanged = new Subject<void>();

  // ── UI state ──────────────────────────────────────────────────────
  loading = false;
  error: string | null = null;
  /** Runs, staff, shifts/workstations or the job list failed to load: never shown as "none yet". */
  dataLoadError = false;
  deletingResultId: string | null = null;
  savingSchedule = false;

  activeTab: OptimizerTab = 'proposal';
  /** Set once the URL names a tab, so the no-result default does not override it. */
  private tabFromUrl = false;

  // ── The next calculation ─────────────────────────────────────────
  readonly inputs = new PlanInputs();
  isPlanning = false;
  planningTaskId: string | null = null;
  /** What the planner last reported about the run; null while it waits in the queue. */
  progress: PlanProgress | null = null;
  /** A stop or cancel is on its way. */
  steering = false;

  // ── Compare: which two plans, kept between visits to the tab ─────
  compareAId: string | null = null;
  compareBId: string | null = null;
  /** Hide employees whose days are the same in both plans. */
  compareOnlyChanged = true;

  // ── Take as plan ──────────────────────────────────────────────────
  takingAsPlan = false;
  takePlanSuccess = false;
  takePlanError: string | null = null;

  private pollSub: Subscription | null = null;
  private taskListSub: Subscription | null = null;

  /** Everything the page loads on open. */
  init(): void {
    const tab = this.route.snapshot.queryParamMap.get('tab');
    if (isOptimizerTab(tab)) {
      this.tabFromUrl = true;
      this.setTab(tab, false);
    }
    // Whether Take as Plan has to check the law first; on failure it does not.
    this.plannerSettings.getPlannerSettings().subscribe({
      next: (s) => (this.laborLawActive = s.labor_law_profile !== 'none'),
      error: () => {},
    });
    this.loadAll();
  }

  ngOnDestroy(): void {
    this.pollSub?.unsubscribe();
    this.taskListSub?.unsubscribe();
    this.listsChanged.complete();
    this.undo.clear(SCHEDULER_UNDO_SCOPE);
  }

  /** Retry for `dataLoadError`. */
  reloadData(): void {
    this.dataLoadError = false;
    this.loadAll();
  }

  private loadAll(): void {
    this.loadLatestResult();
    this.loadEmployees();
    this.loadShiftsAndWorkstations();
    this.startTaskListPolling();
  }

  // ── Tabs ──────────────────────────────────────────────────────────

  setTab(tab: string, updateUrl = true): void {
    if (!isOptimizerTab(tab)) return;
    this.activeTab = tab;
    if (updateUrl) {
      this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { tab: tab === 'proposal' ? null : tab },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    }
  }

  /** A query parameter of the page's URL (e.g. Compare's `b`). */
  queryParam(name: string): string | null {
    return this.route.snapshot.queryParamMap.get(name);
  }

  // ── Loading ───────────────────────────────────────────────────────

  loadLatestResult(): void {
    this.loading = true;
    this.error = null;
    this.planner.getOptimizedShifts(10, 0, true).subscribe({
      next: (response) => {
        this.loading = false;
        if (response.data?.length) {
          this.latestResult = response.data[0];
          this.setResult(this.latestResult);
        } else if (!this.tabFromUrl) {
          this.setTab('calculate', false); // nothing to look at yet
        }
        this.loadAllResults();
      },
      error: () => {
        this.loading = false;
        this.error = 'scheduler.error.loadResults';
      },
    });
  }

  loadAllResults(): void {
    this.planner.getOptimizedShifts(20, 0, false).subscribe({
      next: (r) => {
        this.allResults = r.data || [];
        this.listsChanged.next();
      },
      error: (e) => {
        console.error('Error loading all results:', e);
        this.dataLoadError = true;
      },
    });
    this.planner.getOptimizedShifts(20, 0, false, true).subscribe({
      next: (r) => {
        this.scenarioResults = r.data || [];
        this.listsChanged.next();
      },
      error: () => {},
    });
  }

  /** Plans the Compare tab can pick: the proposals, then the scenarios. */
  get compareCandidates(): OptimizedShiftResultResponse[] {
    return [...this.allResults, ...this.scenarioResults];
  }

  private loadEmployees(): void {
    this.employeeService.getEmployeeProfiles(ALL_EMPLOYEES, 0).subscribe({
      next: (r) => { this.employees = r.data || []; },
      error: (e) => {
        console.error('Error loading employees:', e);
        this.dataLoadError = true;
      },
    });
  }

  private loadShiftsAndWorkstations(): void {
    forkJoin({
      shifts: this.shiftService.getShifts(),
      workstations: this.workstationService.getWorkstations(),
      closures: this.closureService.getAllUnavailabilities().pipe(catchError(() => of([] as WorkstationUnavailability[]))),
    }).subscribe({
      next: ({ shifts, workstations, closures }) => {
        this.shifts = shifts;
        this.workstations = workstations;
        this.closures = closures;
      },
      error: (e) => {
        console.error('Error loading shifts/workstations:', e);
        this.dataLoadError = true;
      },
    });
  }

  /** Deactivated, or inside a closure period, on `date` (YYYY-MM-DD). */
  isWorkstationClosed(workstation: Workstation, date: string): boolean {
    if (!workstation.available) return true;
    return isClosedOn(this.closures.filter((c) => c.workstation_id === workstation.id), date);
  }

  private startTaskListPolling(): void {
    this.taskListSub?.unsubscribe();
    this.taskListSub = interval(30000)
      .pipe(startWith(0), switchMap(() => this.planner.getPlanningTasks()))
      .subscribe({
        next: (r) => { this.planningTasks = r.tasks; },
        error: (e) => {
          console.error('Failed to load task list:', e);
          this.dataLoadError = true;
        },
      });
  }

  // ── The proposal on screen ───────────────────────────────────────

  setResult(result: OptimizedShiftResultResponse): void {
    this.check.resultChanged(result.id);
    this.selectedResult = result;
    this.resultVersion++;
  }

  loadResultById(resultId: string): void {
    this.planner.getOptimizedShift(resultId).subscribe({
      next: (result) => {
        this.latestResult = result;
        this.setResult(result);
        this.loadAllResults();
      },
      error: () => { this.error = 'scheduler.error.loadResult'; },
    });
  }

  /** Drops a deleted result from the lists, and from the screen if it was on it. */
  forgetResult(resultId: string): void {
    if (this.selectedResult?.id === resultId) {
      this.selectedResult = null;
      this.latestResult = null;
      this.resultVersion++;
    }
    this.allResults = this.allResults.filter((r) => r.id !== resultId);
    this.listsChanged.next();
  }

  /**
   * Persists an edit made to the proposal on screen (it is already changed in
   * memory). Resolves once stored; rejects — and says so on the page — if not.
   */
  saveSelectedResult(): Promise<void> {
    const result = this.selectedResult;
    if (!result) return Promise.reject(new Error('no proposal on screen'));
    this.resultVersion++;
    this.savingSchedule = true;
    return new Promise((resolve, reject) => {
      this.planner.updateOptimizedShift(result.id, result.result).subscribe({
        next: (updated) => {
          this.savingSchedule = false;
          const idx = this.allResults.findIndex((r) => r.id === updated.id);
          if (idx > -1) this.allResults[idx] = updated;
          if (this.latestResult?.id === updated.id) this.latestResult = updated;
          resolve();
        },
        error: (err) => {
          this.savingSchedule = false;
          this.error = 'scheduler.error.saveEdit';
          reject(err);
        },
      });
    });
  }

  // ── Calculation ───────────────────────────────────────────────────

  triggerPlan(): void {
    const problem = this.inputs.problem();
    if (problem) {
      this.error = problem;
      return;
    }
    this.isPlanning = true;
    this.planningTaskId = null;
    this.progress = null;
    this.steering = false;
    this.error = null;
    this.pollSub?.unsubscribe();

    const { startDate, endDate } = this.inputs.dates();
    const monthlyWeight = this.inputs.enableMonthlyHoursTarget ? this.inputs.monthlyHoursTargetWeight : undefined;
    this.planner.triggerPlan(this.inputs.selectedEmployeeIds, startDate, endDate, monthlyWeight, Number(this.inputs.proposals)).subscribe({
      next: (response) => {
        this.planningTaskId = response.task_id;
        this.pollTask(response.task_id);
      },
      error: () => {
        this.isPlanning = false;
        this.error = 'scheduler.error.startFailed';
      },
    });
  }

  private pollTask(taskId: string): void {
    this.pollSub = interval(2000)
      .pipe(
        switchMap(() => this.planner.getPlanStatus(taskId)),
        takeWhile((s) => s.status === 'running', true),
      )
      .subscribe({
        next: (status) => {
          if (status.status === 'running') {
            this.progress = status.progress ?? null;
            return;
          }
          this.endPlanning();
          if (status.status === 'completed' && status.result_id) {
            this.planner.getOptimizedShift(status.result_id).subscribe({
              next: (result) => this.showNewResult(result),
              error: () => { this.error = 'scheduler.error.loadResult'; },
            });
          } else if (status.status === 'failed') {
            // The planner's own words when it gave some; `t` leaves them as they are.
            this.error = status.error_message || 'scheduler.error.optimizationFailed';
          }
        },
        error: () => {
          this.endPlanning();
          this.error = 'scheduler.error.checkStatus';
        },
      });
  }

  private endPlanning(): void {
    this.isPlanning = false;
    this.planningTaskId = null;
    this.progress = null;
    this.steering = false;
  }

  /** A finished run: on the Compare tab when it returned several proposals, else on the Proposal tab. */
  private showNewResult(result: OptimizedShiftResultResponse): void {
    this.latestResult = result;
    this.setResult(result);
    this.loadAllResults();
    if (result.result.proposal_group) {
      this.compareAId = result.id;
      this.compareBId = null; // the Compare tab picks another proposal of the run
      this.setTab('compare');
    } else {
      this.setTab('proposal'); // the new plan is what everyone wants to see next
    }
  }

  /** Ends the search; the best plan so far then arrives like any finished run. */
  useCurrentPlan(): void {
    const taskId = this.planningTaskId;
    if (!taskId || this.steering) return;
    this.steering = true;
    this.planner.stopPlan(taskId).subscribe({
      error: () => {
        this.steering = false;
        this.error = 'scheduler.error.stopFailed';
      },
    });
  }

  /** Discards a run: the one this page started, or any still open on the Runs tab. */
  cancelRun(taskId = this.planningTaskId): void {
    if (!taskId || this.steering) return;
    this.steering = true;
    this.planner.cancelPlan(taskId).subscribe({
      next: () => {
        if (taskId === this.planningTaskId) {
          this.pollSub?.unsubscribe();
          this.endPlanning();
        }
        this.steering = false;
        this.startTaskListPolling();
      },
      error: () => {
        this.steering = false;
        this.error = 'scheduler.error.cancelFailed';
        this.startTaskListPolling(); // it may have finished meanwhile
      },
    });
  }

  /** The proposals of the same run as `result`, the balanced one first; itself alone without a group. */
  proposalsOf(result: OptimizedShiftResultResponse | undefined): OptimizedShiftResultResponse[] {
    const group = result?.result.proposal_group;
    if (!group) return result ? [result] : [];
    const order = ['balanced', 'wishes', 'fairest'];
    return this.allResults
      .filter((r) => r.result.proposal_group === group)
      .sort((a, b) => order.indexOf(a.result.proposal ?? '') - order.indexOf(b.result.proposal ?? ''));
  }

  // ── Take as plan ─────────────────────────────────────────────────

  /**
   * Takes the (optionally edited) result as the confirmed plan. Pass employeeIds to scope
   * to a single user or a mass selection. The actual reassignment (deleting existing plans
   * for the period and creating the new ones) happens server-side in one call/transaction.
   *
   * Under a labor-law profile a plan that breaks the law is taken only after
   * the planner has seen what it breaks. A published month is what employees
   * have already been told: a dry run first counts the days this would change
   * there, and the planner confirms before anyone gets a change notice.
   */
  takeAsPlan(filterEmployeeIds?: string[]): void {
    if (!this.selectedResult) return;
    const resultId = this.selectedResult.id;
    this.takingAsPlan = true;
    this.takePlanError = null;
    this.takePlanSuccess = false;

    const legal$ = this.laborLawActive ? this.check.ensureReport(resultId) : of(null);
    legal$.subscribe(async (report) => {
      const breaches = report?.legal?.error_count ?? 0;
      if (breaches > 0) {
        const ok = await this.confirmDialog.confirm({
          title: this.translations.t('scheduler.legal.takeTitle'),
          message: this.translations.t('scheduler.legal.takeMessage', { count: breaches }),
          confirmLabel: this.translations.t('scheduler.legal.takeConfirm'),
          danger: true,
        });
        if (!ok) {
          this.takingAsPlan = false;
          this.setTab('check');
          return;
        }
      }
      this.previewTakeAsPlan(resultId, filterEmployeeIds);
    });
  }

  private previewTakeAsPlan(resultId: string, filterEmployeeIds?: string[]): void {
    this.planner.takeAsPlan(resultId, filterEmployeeIds, true).subscribe({
      next: async (preview) => {
        if (preview.changes > 0) {
          const ok = await this.confirmDialog.confirm({
            title: this.translations.t('scheduler.takeIntoPublished.title'),
            message: this.takeIntoPublishedMessage(preview.changes),
            confirmLabel: this.translations.t('scheduler.takeIntoPublished.confirm'),
          });
          if (!ok) {
            this.takingAsPlan = false;
            return;
          }
        }
        this.commitTakeAsPlan(resultId, filterEmployeeIds);
      },
      error: (err) => this.takeAsPlanFailed(err),
    });
  }

  /** The count the server gave, with who is disturbed and how much is frozen when the overlay knows. */
  private takeIntoPublishedMessage(count: number): string {
    const message = this.translations.t('scheduler.takeIntoPublished.message', { count });
    const { people, days, frozen } = this.proposalChanges.summary;
    if (days !== count || days === 0) return message;
    const detail = this.translations.t('scheduler.changes.summary', { people, days, frozen });
    const reason = frozen > 0 ? ' ' + this.translations.t('scheduler.takeIntoPublished.reason') : '';
    return `${message} ${detail}${reason}`;
  }

  private commitTakeAsPlan(resultId: string, filterEmployeeIds?: string[]): void {
    this.planner.takeAsPlan(resultId, filterEmployeeIds).subscribe({
      next: () => {
        this.takingAsPlan = false;
        this.takePlanSuccess = true;
        setTimeout(() => { this.takePlanSuccess = false; }, 3000);
      },
      error: (err) => this.takeAsPlanFailed(err),
    });
  }

  private takeAsPlanFailed(err: { status?: number; error?: { error?: string } }): void {
    this.takingAsPlan = false;
    // A reason prompt the planner cancelled comes back as the 428 itself.
    if (err?.status === 428) return;
    this.takePlanError = err?.error?.error ?? 'Failed to take this result as the confirmed plan.';
  }

  // ── Labels ────────────────────────────────────────────────────────

  /** "15 Sep, 06:40 · Aug 31 – Sep 27": when it was calculated, and for which period. */
  resultLabel(result: OptimizedShiftResultResponse): string {
    const created = new Date(result.creation_date).toLocaleString(this.translations.locale, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
    const { start_date, end_date } = result.result.planning_period;
    const label = `${created} · ${this.formatDateLabel(start_date)} – ${this.formatDateLabel(end_date)}`;
    const scenario = result.result.source === 'scenario' ? result.result.scenario?.name : null;
    const proposal = result.result.proposal;
    if (proposal) return `${this.translations.t(`scheduler.proposal.${proposal}`)} · ${label}`;
    return scenario ? `${this.translations.t('scheduler.compare.scenario', { name: scenario })} · ${label}` : label;
  }

  /** A `YYYY-MM-DD` date as a medium-length label in the active language. */
  formatDateLabel(date: string): string {
    return new Date(date + 'T00:00:00').toLocaleDateString(this.translations.locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  }
}
