import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { NgClass } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, Subscription } from 'rxjs';
import { debounceTime } from 'rxjs/operators';
import { DateRange, DateRangePickerComponent } from '../../../../shared/components/ui/date-range-picker/date-range-picker.component';
import { PlannerService } from '../../../../shared/services/planner.service';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { TranslationService } from '../../../../shared/i18n/translation.service';
import { CoverageCell, CoverageForecast, forecastCoverage } from '../coverage-forecast';
import { PlanInputs, dayColumnLabel } from '../plan-inputs';
import { SchedulerStore } from '../scheduler.store';
import { FitViewportDirective } from '../../../../shared/directives/fit-viewport.directive';

/**
 * Calculate tab: the period, options and staff of the next calculation, and a
 * coverage forecast of that period — required against who could work, per day
 * and shift — that follows those inputs while the tab is open.
 */
@Component({
  selector: 'app-scheduler-calculate-tab',
  standalone: true,
  imports: [FitViewportDirective, NgClass, FormsModule, DateRangePickerComponent, TranslatePipe],
  templateUrl: './calculate-tab.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class CalculateTabComponent implements OnInit, OnDestroy {
  readonly store = inject(SchedulerStore);
  private readonly planner = inject(PlannerService);
  private readonly translations = inject(TranslationService);

  readonly WEEK_OPTIONS = PlanInputs.WEEK_OPTIONS;
  readonly MAX_PLAN_DAYS = PlanInputs.MAX_PLAN_DAYS;
  // Grid geometry: the label column is fixed, the days share the rest. Below
  // the minimum a period scrolls sideways rather than squeezing cells
  // unreadable — four weeks fit from roughly 900px up.
  readonly COVERAGE_LABEL_WIDTH = 112;
  readonly COVERAGE_MIN_DAY_WIDTH = 28;

  showEmployeeDropdown = false;
  showRangePicker = false;
  /** What the calendar opens with — set when it opens, so a click in progress is never overwritten. */
  rangePickerValue: DateRange | null = null;

  coverageLoading = false;
  coverageError: string | null = null;
  coverage: CoverageForecast | null = null;
  selectedCoverage: { cell: CoverageCell; shiftName: string } | null = null;

  /** Period or staff selection changed; reloads the forecast once the changes settle. */
  private readonly inputsChanged$ = new Subject<void>();
  private inputsSub: Subscription | null = null;
  private loadSub: Subscription | null = null;

  get inputs(): PlanInputs {
    return this.store.inputs;
  }

  ngOnInit(): void {
    this.inputsSub = this.inputsChanged$.pipe(debounceTime(300)).subscribe(() => this.loadCoverage());
    this.loadCoverage();
  }

  ngOnDestroy(): void {
    this.inputsSub?.unsubscribe();
    this.loadSub?.unsubscribe();
  }

  /** Period, mode or staff selection changed. */
  planInputsChanged(): void {
    this.inputsChanged$.next();
  }

  triggerPlan(): void {
    this.showEmployeeDropdown = false;
    this.store.triggerPlan();
  }

  // ── Period ────────────────────────────────────────────────────────

  openRangePicker(): void {
    this.rangePickerValue = { start: this.inputs.customStartDate, end: this.inputs.customEndDate };
    this.showRangePicker = true;
  }

  /** The calendar reports null on the first click (start chosen) and the range on the second. */
  onRangePicked(range: DateRange | null): void {
    if (!range) return;
    this.inputs.customStartDate = range.start;
    this.inputs.customEndDate = range.end;
    this.showRangePicker = false;
    this.planInputsChanged();
  }

  get customRangeLabel(): string {
    const locale = this.translations.locale;
    const start = new Date(`${this.inputs.customStartDate}T00:00:00`);
    const end = new Date(`${this.inputs.customEndDate}T00:00:00`);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return this.translations.t('scheduler.pickRange');
    const sameYear = start.getFullYear() === end.getFullYear();
    const from = start.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' });
    const to = end.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
    return `${from} – ${to}`;
  }

  // ── Staff ─────────────────────────────────────────────────────────

  toggleEmployeeSelection(id: string): void {
    const ids = this.inputs.employeeIds;
    const i = ids.indexOf(id);
    if (i > -1) ids.splice(i, 1);
    else ids.push(id);
    this.planInputsChanged();
  }

  selectAllEmployees(): void {
    this.inputs.employeeIds = this.store.employees.map((e) => e.id);
    this.planInputsChanged();
  }

  clearEmployeeSelection(): void {
    this.inputs.employeeIds = [];
    this.planInputsChanged();
  }

  get selectedEmployeesLabel(): string {
    const ids = this.inputs.employeeIds;
    if (!ids.length) return this.translations.t('scheduler.allEmployees');
    if (ids.length === 1) {
      return this.store.employees.find((e) => e.id === ids[0])?.name ?? this.translations.t('scheduler.oneEmployee');
    }
    return this.translations.t('scheduler.nEmployees', { count: ids.length });
  }

  // ── Coverage forecast ─────────────────────────────────────────────

  /** Builds the forecast from the same input a calculation would use now. */
  loadCoverage(): void {
    this.loadSub?.unsubscribe();
    const problem = this.inputs.problem();
    if (problem) {
      this.coverageLoading = false;
      this.coverage = null;
      this.coverageError = problem;
      return;
    }
    const { startDate, endDate } = this.inputs.dates();
    this.coverageLoading = true;
    this.coverageError = null;
    this.loadSub = this.planner.preparePlan(this.inputs.selectedEmployeeIds, startDate, endDate).subscribe({
      next: (plan) => {
        this.coverage = forecastCoverage(plan);
        this.selectedCoverage = null;
        this.coverageLoading = false;
      },
      error: () => {
        this.coverage = null;
        this.coverageError = 'scheduler.coverage.loadFailed';
        this.coverageLoading = false;
      },
    });
  }

  selectCoverageCell(cell: CoverageCell, shiftName: string): void {
    const same = this.selectedCoverage?.cell === cell;
    this.selectedCoverage = same || cell.level === 'none' ? null : { cell, shiftName };
  }

  /** Column heading: weekday initial and day of month; the month name on the 1st and in the first column. */
  coverageDayLabel(date: string, first: boolean): { weekday: string; day: string; month: string | null } {
    return dayColumnLabel(date, first, this.translations.locale);
  }

}
