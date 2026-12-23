import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { RouterLink } from '@angular/router';

/**
 * Nothing here yet — and what to do about it: "No shifts defined yet →
 * Create shift". Shown where the list would be; never for a failed load
 * (that is `app-load-error`). The action is a link (`actionLink`) or a button
 * (`action` output); without a label there is none, e.g. for read-only users.
 */
@Component({
  selector: 'app-empty-state',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.Eager,
  host: { class: 'block' },
  template: `
    <div class="flex flex-col items-center gap-3 px-5 py-12 text-center" data-testid="empty-state">
      <svg class="size-10 text-gray-400 dark:text-gray-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        @switch (icon) {
          @case ('calendar') {
            <rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" />
          }
          @case ('people') {
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
          }
          @case ('chart') {
            <path d="M3 3v18h18" /><path d="M7 15l4-4 3 3 5-6" />
          }
          @case ('search') {
            <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
          }
          @default {
            <path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
          }
        }
      </svg>
      <p class="type-subhead text-base font-medium text-gray-900 dark:text-white/90" data-testid="empty-state-title">{{ title }}</p>
      @if (message) {
        <p class="max-w-md text-sm text-gray-600 dark:text-gray-400" data-testid="empty-state-message">{{ message }}</p>
      }
      @if (actionLabel) {
        @if (actionLink) {
          <a
            [routerLink]="actionLink"
            [queryParams]="actionQueryParams"
            class="mt-1 inline-flex min-h-11 items-center gap-2 rounded-[20px] bg-brand-500 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
            data-testid="empty-state-action"
          >{{ actionLabel }}</a>
        } @else {
          <button
            type="button"
            (click)="action.emit()"
            class="mt-1 inline-flex min-h-11 items-center gap-2 rounded-[20px] bg-brand-500 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
            data-testid="empty-state-action"
          >{{ actionLabel }}</button>
        }
      }
    </div>
  `,
})
export class EmptyStateComponent {
  @Input({ required: true }) title!: string;
  /** Why it is empty, or what the next step does. */
  @Input() message = '';
  @Input() icon: 'inbox' | 'calendar' | 'people' | 'chart' | 'search' = 'inbox';
  /** The next step: "Create shift". */
  @Input() actionLabel = '';
  /** Where the next step is; without it the button emits `action`. */
  @Input() actionLink: string | unknown[] | null = null;
  @Input() actionQueryParams: Record<string, string> | null = null;
  @Output() action = new EventEmitter<void>();
}
