import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ButtonComponent } from '../../../../shared/components/ui/button/button.component';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { TranslationService } from '../../../../shared/i18n/translation.service';
import { SchedulerStore } from '../scheduler.store';

/**
 * The calculation this page started, while it runs: what the planner is doing,
 * how good its best plan is, and the two ways to end it early.
 */
@Component({
  selector: 'app-scheduler-run-progress',
  standalone: true,
  imports: [ButtonComponent, TranslatePipe],
  template: `
    <section
      class="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 bg-brand-50 px-5 py-3 dark:border-gray-800 dark:bg-brand-500/10 sm:px-6"
      [attr.aria-label]="'scheduler.progress.label' | t"
      data-testid="run-progress"
    >
      <div class="min-w-0">
        <p class="type-label text-gray-900 dark:text-white/90" role="status">{{ phase }}</p>
        <p class="type-caption tabular-nums text-gray-700 dark:text-gray-400" data-testid="run-progress-detail">{{ detail }}</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <app-button
          size="sm" variant="outline" data-testid="run-use-current"
          [disabled]="!store.progress?.has_plan || store.steering"
          (btnClick)="store.useCurrentPlan()"
        >{{ 'scheduler.progress.useCurrent' | t }}</app-button>
        <app-button
          size="sm" variant="outline" data-testid="run-cancel"
          [disabled]="!store.planningTaskId || store.steering"
          (btnClick)="store.cancelRun()"
        >{{ 'scheduler.progress.cancel' | t }}</app-button>
      </div>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class RunProgressComponent {
  readonly store = inject(SchedulerStore);
  private readonly translations = inject(TranslationService);

  /** Announced to screen readers, so only what changes rarely. */
  get phase(): string {
    const p = this.store.progress;
    if (this.store.steering) return this.translations.t('scheduler.progress.stopping');
    if (!p) return this.translations.t('scheduler.progress.queued');
    return this.translations.t(p.phase === 'objective' ? 'scheduler.progress.objective' : 'scheduler.progress.coverage');
  }

  get detail(): string {
    const p = this.store.progress;
    if (!p) return this.translations.t('scheduler.progress.queuedHint');
    const t = (key: string, params?: Record<string, string | number>) => this.translations.t(key, params);
    const parts = [t('scheduler.progress.elapsed', { seconds: Math.round(p.elapsed_seconds) })];
    if (!p.has_plan) {
      parts.push(t('scheduler.progress.noPlan'));
    } else {
      if (p.seats_short !== null) {
        parts.push(p.seats_short === 0 ? t('scheduler.progress.allFilled') : t('scheduler.progress.short', { count: p.seats_short }));
      }
      if (p.seconds_since_improvement !== null) {
        parts.push(t('scheduler.progress.improved', { seconds: Math.round(p.seconds_since_improvement) }));
      }
    }
    return parts.join(' · ');
  }
}
