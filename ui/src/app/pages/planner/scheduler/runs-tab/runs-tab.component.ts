import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { of } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { ConfirmDialogService } from '../../../../shared/components/ui/confirm-dialog/confirm-dialog.service';
import { EmptyStateComponent } from '../../../../shared/components/ui/empty-state/empty-state.component';
import {
  OptimizedShiftResultResponse,
  PlannerService,
  PlanningTaskItem,
} from '../../../../shared/services/planner.service';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { TranslationService } from '../../../../shared/i18n/translation.service';
import { SchedulerStore } from '../scheduler.store';

/** Runs tab: every stored proposal and the calculation queue behind them — open or delete one. */
@Component({
  selector: 'app-scheduler-runs-tab',
  standalone: true,
  imports: [DatePipe, DecimalPipe, EmptyStateComponent, TranslatePipe],
  templateUrl: './runs-tab.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class RunsTabComponent {
  readonly store = inject(SchedulerStore);
  private readonly planner = inject(PlannerService);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly translations = inject(TranslationService);

  /** Open a run's result in the Proposal tab. */
  viewRun(resultId: string): void {
    this.store.loadResultById(resultId);
    this.store.setTab('proposal');
  }

  /** Translation key of a planning task's status; unknown statuses show as-is. */
  taskStatusKey(status: string): string {
    return `scheduler.taskStatus.${status}`;
  }

  /** The plan-quality line under a proposal; empty for results stored before KPIs. */
  kpiLine(result: OptimizedShiftResultResponse): string {
    const k = result.result.kpis;
    if (!k) return '';
    return this.translations.t('scheduler.runs.kpis', {
      coverage: k.coverage_pct,
      wishes: k.wishes_met_pct === null ? this.translations.t('scheduler.runs.kpisNoWishes') : `${k.wishes_met_pct} %`,
      breaks: k.soft_rule_breaks,
      spread: k.fairness_spread.nights,
      seconds: k.solver_seconds ?? '–',
    });
  }

  /** A job and the proposal it made. */
  deleteEntry(task: PlanningTaskItem): void {
    this.store.deletingResultId = task.id;
    const deleteResult$ = task.result_id ? this.planner.deleteOptimizedShift(task.result_id) : of(undefined as void);
    deleteResult$.pipe(switchMap(() => this.planner.deletePlanningTask(task.id))).subscribe({
      next: () => {
        this.store.deletingResultId = null;
        if (task.result_id) this.store.forgetResult(task.result_id);
        this.store.planningTasks = this.store.planningTasks.filter((t) => t.id !== task.id);
      },
      error: () => { this.store.deletingResultId = null; },
    });
  }

  /**
   * One stored proposal — whoever made it (a calculation here, the assistant,
   * a fix). Irreversible, so it asks first.
   */
  async deleteProposal(result: OptimizedShiftResultResponse): Promise<void> {
    const ok = await this.confirmDialog.confirm({
      title: this.translations.t('scheduler.runs.deleteTitle'),
      message: this.translations.t('scheduler.runs.deleteMessage', { label: this.store.resultLabel(result) }),
      confirmLabel: this.translations.t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    this.store.deletingResultId = result.id;
    this.planner.deleteOptimizedShift(result.id).subscribe({
      next: () => {
        this.store.deletingResultId = null;
        this.store.forgetResult(result.id);
      },
      error: () => { this.store.deletingResultId = null; },
    });
  }
}
