import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnInit, Output } from '@angular/core';

import { ButtonComponent } from '../../../shared/components/ui/button/button.component';
import { ErrorNoticeComponent } from '../../../shared/components/ui/error-notice/error-notice.component';
import { LoadErrorComponent } from '../../../shared/components/ui/load-error/load-error.component';
import { ModalComponent } from '../../../shared/components/ui/modal/modal.component';
import { SkeletonComponent } from '../../../shared/components/ui/skeleton/skeleton.component';
import { TranslatePipe } from '../../../shared/i18n/translate.pipe';
import { ServerTextPipe } from '../../../shared/i18n/server-text.pipe';
import { TranslationService } from '../../../shared/i18n/translation.service';
import { Employee } from '../../../shared/services/employee.service';
import { OpenShiftService } from '../../../shared/services/open-shift.service';
import { Shift } from '../../../shared/services/shift.service';
import { Station } from './roster-tree';

/** An empty seat: this shift at this workstation on this day. */
export interface OpenSlot {
  station: Station;
  shift: Shift;
  date: string;
}

interface Candidate {
  employee: Employee;
  hours: number;
  reasons: string[];
}

/**
 * Who takes an open slot. The server says who may (the same check as for an
 * offered open shift); those come first, the least planned on top, and the
 * others are listed with why not. The page does the writing.
 */
@Component({
  selector: 'app-assign-slot-dialog',
  imports: [ButtonComponent, ErrorNoticeComponent, LoadErrorComponent, ModalComponent, SkeletonComponent, TranslatePipe, ServerTextPipe],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <app-modal [isOpen]="true" ariaLabelledby="assign-slot-title" className="m-4 max-w-[560px] p-5 sm:p-6" (close)="closed.emit()">
      <div data-testid="assign-slot-dialog">
        <h2 id="assign-slot-title" class="type-container-title pr-12 text-gray-900 dark:text-white/90">{{ 'rosterTree.assign.title' | t }}</h2>
        <p class="mt-1 pr-12 text-sm text-gray-700 dark:text-gray-300">{{ slot.station.name }} · {{ slot.shift.name }} · {{ dateLabel }}</p>
        @if (requires) {
          <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">{{ 'rosterTree.requires' | t: { skills: requires } }}</p>
        }
        <app-error-notice class="mt-3" [message]="error" (dismiss)="errorDismissed.emit()" />

        @if (loading) {
          <app-skeleton variant="lines" [rows]="5" class="mt-3" />
        } @else if (failed) {
          <app-load-error [message]="'rosterTree.assign.loadFailed' | t" (retry)="load()" />
        } @else {
          <div class="mt-4 max-h-[55vh] overflow-y-auto" tabindex="0" role="region" [attr.aria-label]="'rosterTree.assign.title' | t">
            @if (!eligible.length) {
              <p class="text-sm text-gray-700 dark:text-gray-300" data-testid="assign-slot-nobody">{{ 'rosterTree.assign.nobody' | t }}</p>
            }
            <ul class="divide-y divide-gray-200 dark:divide-gray-800">
              @for (c of eligible; track c.employee.id) {
                <li class="flex items-center gap-3 py-2.5">
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-bold text-gray-900 dark:text-white/90">{{ c.employee.name }}</p>
                    <p class="text-xs text-gray-500 dark:text-gray-400">
                      {{ 'rosterTree.assign.hours' | t: { planned: number(c.hours), contract: number(c.employee.effective_weekly_working_hours) } }}
                    </p>
                  </div>
                  <app-button size="sm" variant="outline" [disabled]="saving" (btnClick)="assign.emit(c.employee)" [attr.data-testid]="'assign-slot-' + c.employee.id">
                    {{ 'openShifts.assign' | t }}<span class="sr-only">&nbsp;{{ c.employee.name }}</span>
                  </app-button>
                </li>
              }
            </ul>
            @if (others.length) {
              <details class="mt-4">
                <summary class="cursor-pointer text-sm font-bold text-gray-900 dark:text-white/90">
                  {{ 'rosterTree.assign.others' | t: { count: others.length } }}
                </summary>
                <ul class="mt-2 space-y-2">
                  @for (c of others; track c.employee.id) {
                    <li class="text-sm text-gray-700 dark:text-gray-300">
                      {{ c.employee.name }}
                      <span class="block text-xs text-gray-500 dark:text-gray-400">{{ c.reasons.join('; ') | serverText }}</span>
                    </li>
                  }
                </ul>
              </details>
            }
          </div>
        }
      </div>
    </app-modal>
  `,
})
export class AssignSlotDialogComponent implements OnInit {
  @Input({ required: true }) slot!: OpenSlot;
  @Input({ required: true }) employees: readonly Employee[] = [];
  /** Hours planned in the visible period, per employee. */
  @Input({ required: true }) hours!: (employeeId: string) => number;
  @Input() saving = false;
  @Input() error: string | null = null;
  @Output() assign = new EventEmitter<Employee>();
  @Output() errorDismissed = new EventEmitter<void>();
  @Output() closed = new EventEmitter<void>();

  loading = true;
  failed = false;
  eligible: Candidate[] = [];
  others: Candidate[] = [];

  constructor(
    private readonly openShifts: OpenShiftService,
    private readonly i18n: TranslationService,
  ) {}

  ngOnInit(): void {
    this.load();
  }

  get requires(): string {
    return (this.slot.station.required_capabilities ?? []).map((c) => c.name).join(', ');
  }

  get dateLabel(): string {
    const [y, m, d] = this.slot.date.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(this.i18n.locale, { weekday: 'long', day: 'numeric', month: 'long' });
  }

  number(value: number): string {
    return value.toLocaleString(this.i18n.locale, { maximumFractionDigits: 1 });
  }

  load(): void {
    this.loading = true;
    this.failed = false;
    this.openShifts.candidates(this.slot.date, this.slot.shift.id, this.slot.station.id).subscribe({
      next: (answer) => {
        const byId = new Map(this.employees.map((e) => [e.id, e]));
        const all = answer.flatMap((c): Candidate[] => {
          const employee = byId.get(c.employee_id);
          return employee ? [{ employee, hours: this.hours(employee.id), reasons: c.reasons }] : [];
        });
        const load = (c: Candidate) => c.hours / (c.employee.effective_weekly_working_hours || 1);
        this.eligible = all
          .filter((c) => !c.reasons.length)
          .sort((a, b) => load(a) - load(b) || a.employee.name.localeCompare(b.employee.name));
        this.others = all.filter((c) => c.reasons.length).sort((a, b) => a.employee.name.localeCompare(b.employee.name));
        this.loading = false;
      },
      error: () => {
        this.failed = true;
        this.loading = false;
      },
    });
  }
}
