import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnChanges, OnDestroy, Output, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import { ButtonComponent } from '../../../../shared/components/ui/button/button.component';
import { LoadErrorComponent } from '../../../../shared/components/ui/load-error/load-error.component';
import { ModalComponent } from '../../../../shared/components/ui/modal/modal.component';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { TranslationService } from '../../../../shared/i18n/translation.service';
import { DayExplanation, ExplanationReason, PlanValidationService } from '../../../../shared/services/plan-validation.service';
import { isoDate } from '../plan-inputs';

export interface ExplainTarget {
  employeeId: string;
  employeeName: string;
  date: string;
}

/**
 * "Why does this person work here, and why was the wish not fulfilled?" for one
 * day of a proposal. The agent derives the answer from the rules; this only
 * words it.
 */
@Component({
  selector: 'app-explain-dialog',
  standalone: true,
  imports: [ModalComponent, ButtonComponent, LoadErrorComponent, TranslatePipe],
  templateUrl: './explain-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class ExplainDialogComponent implements OnChanges, OnDestroy {
  @Input() resultId: string | null = null;
  @Input() target: ExplainTarget | null = null;
  @Input() periodStart = '';
  @Input() periodEnd = '';
  @Output() closed = new EventEmitter<void>();

  private readonly validation = inject(PlanValidationService);
  private readonly translations = inject(TranslationService);
  private request: Subscription | null = null;

  date = '';
  explanation: DayExplanation | null = null;
  failed = false;

  ngOnChanges(): void {
    if (this.target) {
      this.date = this.target.date;
      this.load();
    } else {
      this.request?.unsubscribe();
    }
  }

  ngOnDestroy(): void {
    this.request?.unsubscribe();
  }

  load(): void {
    // A late answer must never show under another day.
    this.request?.unsubscribe();
    this.explanation = null;
    this.failed = false;
    if (!this.resultId || !this.target) return;
    this.request = this.validation.explainDay(this.resultId, this.target.employeeId, this.date).subscribe({
      next: (explanation) => (this.explanation = explanation),
      error: () => (this.failed = true),
    });
  }

  step(days: number): void {
    const next = new Date(`${this.date}T12:00:00`);
    next.setDate(next.getDate() + days);
    this.date = isoDate(next);
    this.load();
  }

  get dateLabel(): string {
    return this.formatDate(this.date);
  }

  get notMet(): boolean {
    return !!this.explanation?.wishes.some((w) => w.outcome !== 'fulfilled');
  }

  text(reason: ExplanationReason): string {
    const params: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(reason.params)) {
      if (value === null) continue;
      if (key === 'date') params[key] = this.formatDate(String(value));
      else if (key === 'hours') params[key] = Number(value).toLocaleString(this.translations.locale, { maximumFractionDigits: 1 });
      else params[key] = value;
    }
    const code = reason.code === 'fixed_kept' && reason.params['shift'] === null ? 'fixed_kept_free' : reason.code;
    let key = `scheduler.explain.reason.${code}`;
    let sentence = this.translations.t(key, params);
    if (sentence === key) {
      key = 'scheduler.explain.reason.other';
      sentence = this.translations.t(key);
    }
    return reason.workstation
      ? this.translations.t('scheduler.explain.atWorkstation', { station: reason.workstation, reason: sentence })
      : sentence;
  }

  private formatDate(iso: string): string {
    return new Date(`${iso}T12:00:00`).toLocaleDateString(this.translations.locale, {
      weekday: 'long', day: 'numeric', month: 'long',
    });
  }
}
