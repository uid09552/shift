import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';

import { TranslatePipe } from '../../../i18n/translate.pipe';

@Component({
  selector: 'app-calendar-nav',
  standalone: true,
  imports: [CommonModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="flex items-center gap-2">
      <button
        (click)="today.emit()"
        data-testid="calendar-nav-today"
        class="px-3 py-1.5 text-xs font-medium rounded-[20px] border-2 border-brand-500 text-brand-500 hover:border-brand-700 hover:bg-brand-50 hover:text-brand-700 dark:border-brand-400 dark:text-brand-400 dark:hover:border-brand-300 dark:hover:bg-gray-800 dark:hover:text-brand-300"
      >{{ 'common.today' | t }}</button>
      <button
        (click)="prev.emit()"
        data-testid="calendar-nav-prev"
        class="flex h-8 w-8 items-center justify-center rounded-lg border border-gray-200 text-gray-500 transition hover:bg-gray-50 dark:border-gray-700 dark:text-gray-400 dark:hover:bg-white/[0.05]"
        [attr.aria-label]="previousLabelKey | t"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M15 19L8 12L15 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
      <span class="min-w-[180px] text-center text-sm font-semibold text-gray-700 dark:text-gray-300">
        {{ label }}
      </span>
      <button
        (click)="next.emit()"
        data-testid="calendar-nav-next"
        class="flex h-8 w-8 items-center justify-center rounded-lg border border-gray-200 text-gray-500 transition hover:bg-gray-50 dark:border-gray-700 dark:text-gray-400 dark:hover:bg-white/[0.05]"
        [attr.aria-label]="nextLabelKey | t"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M9 5L16 12L9 19" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
    </div>
  `,
})
export class CalendarNavComponent {
  @Input() label = '';
  /** `day`, `week` or `month` — names the period the arrows step through. */
  @Input() periodType: 'day' | 'week' | 'month' = 'week';
  @Output() prev = new EventEmitter<void>();
  @Output() next = new EventEmitter<void>();
  @Output() today = new EventEmitter<void>();

  // Separate keys per period rather than one parameterized phrase: German
  // adjective endings depend on the noun's gender.
  get previousLabelKey(): string {
    if (this.periodType === 'month') return 'common.previousMonth';
    if (this.periodType === 'day') return 'common.previousDay';
    return 'common.previousWeek';
  }

  get nextLabelKey(): string {
    if (this.periodType === 'month') return 'common.nextMonth';
    if (this.periodType === 'day') return 'common.nextDay';
    return 'common.nextWeek';
  }
}
