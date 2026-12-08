import { ChangeDetectionStrategy, Component, Input } from '@angular/core';

import { TranslatePipe } from '../../../i18n/translate.pipe';

/**
 * A placeholder in the shape of what is loading — rows of a list or table,
 * a calendar grid, cards or a chart — so the page does not jump when the data
 * arrives. Flat bands of `gray-100`, no shadow; the pulse stops for users who
 * ask for reduced motion. Announced once as "Loading…" (the bars are hidden
 * from assistive technology).
 */
@Component({
  selector: 'app-skeleton',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.Eager,
  host: { class: 'block' },
  template: `
    <div
      role="status"
      aria-live="polite"
      [attr.aria-label]="label || ('common.loading' | t)"
      [attr.data-variant]="variant"
      data-testid="skeleton"
      class="motion-safe:animate-pulse"
    >
      <span class="sr-only">{{ label || ('common.loading' | t) }}</span>
      @switch (variant) {
        @case ('table') {
          <div aria-hidden="true">
            <div class="flex gap-4 border-b border-gray-200 px-4 py-3 dark:border-gray-800">
              @for (c of columns; track $index) {
                <div class="h-3 flex-1 rounded-sm bg-gray-200 dark:bg-white/[0.08]"></div>
              }
            </div>
            @for (r of lines; track $index) {
              <div class="flex gap-4 border-b border-gray-100 px-4 py-3 dark:border-white/[0.05]" data-testid="skeleton-row">
                @for (c of columns; track $index; let first = $first) {
                  <div class="h-3 flex-1 rounded-sm bg-gray-100 dark:bg-white/[0.06]" [class.max-w-48]="!first"></div>
                }
              </div>
            }
          </div>
        }
        @case ('grid') {
          <!-- A roster: a label column, then one column per day -->
          <div aria-hidden="true" class="space-y-1.5 p-4">
            @for (r of lines; track $index) {
              <div class="flex gap-1.5" data-testid="skeleton-row">
                <div class="h-8 w-36 shrink-0 rounded-sm bg-gray-100 dark:bg-white/[0.06]"></div>
                @for (c of columns; track $index) {
                  <div class="h-8 flex-1 rounded-sm bg-gray-100 dark:bg-white/[0.06]"></div>
                }
              </div>
            }
          </div>
        }
        @case ('cards') {
          <div aria-hidden="true" class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            @for (r of lines; track $index) {
              <div class="h-28 rounded-xl bg-gray-100 dark:bg-white/[0.06]" data-testid="skeleton-row"></div>
            }
          </div>
        }
        @case ('chart') {
          <div aria-hidden="true" class="flex h-64 items-end gap-2 p-4">
            @for (h of chartBars; track $index) {
              <div class="flex-1 rounded-sm bg-gray-100 dark:bg-white/[0.06]" [style.height.%]="h"></div>
            }
          </div>
        }
        @default {
          <div aria-hidden="true" class="space-y-3 p-4">
            @for (r of lines; track $index; let i = $index) {
              <div class="h-3 rounded-sm bg-gray-100 dark:bg-white/[0.06]" [style.width.%]="i % 3 === 2 ? 60 : 100" data-testid="skeleton-row"></div>
            }
          </div>
        }
      }
    </div>
  `,
})
export class SkeletonComponent {
  /** The shape of what is loading. */
  @Input() variant: 'lines' | 'table' | 'grid' | 'cards' | 'chart' = 'lines';
  /** Rows (lines, table rows, grid rows, cards). */
  @Input() rows = 5;
  /** Columns of a table, or days of a grid. */
  @Input() cols = 4;
  /** What is loading, for screen readers; "Loading…" when empty. */
  @Input() label = '';

  readonly chartBars = [45, 70, 55, 85, 60, 75, 40, 65, 80, 50, 70, 60];

  get lines(): number[] {
    return Array.from({ length: Math.max(1, this.rows) }, (_, i) => i);
  }

  get columns(): number[] {
    return Array.from({ length: Math.max(1, this.cols) }, (_, i) => i);
  }
}
