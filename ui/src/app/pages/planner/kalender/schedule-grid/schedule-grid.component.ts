import { ChangeDetectionStrategy, Component, HostListener, ViewEncapsulation, inject } from '@angular/core';
import { NgClass } from '@angular/common';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { Employee } from '../../../../shared/services/employee.service';
import { EmptyStateComponent } from '../../../../shared/components/ui/empty-state/empty-state.component';
import { LoadErrorComponent } from '../../../../shared/components/ui/load-error/load-error.component';
import { SkeletonComponent } from '../../../../shared/components/ui/skeleton/skeleton.component';
import { GroupedPlanViewComponent } from '../grouped-plan-view.component';
import { DayInfo } from '../plan-groups';
import { employeeRole, formatDate, initials, isWeekend } from '../roster-cell';
import { ScheduleCellComponent } from '../schedule-cell/schedule-cell.component';
import { ScheduleEditor } from '../schedule-editor.service';
import { ScheduleKeyboard } from '../schedule-keyboard.service';
import { ScheduleSwap } from '../schedule-swap.service';
import { ScheduleStore } from '../schedule.store';
import { NoResultsComponent } from '../../../../shared/components/ui/no-results/no-results.component';
import { EMPTY_FILTERS } from '../schedule-view-state';

/**
 * The Schedule grid inside the page's scroll area: one row per employee and a
 * column per day (or a grouped lens), with a resizable name column. Its styles
 * are global under `.kalender-table` so the cell component shares them.
 */
@Component({
  selector: 'app-schedule-grid',
  imports: [NoResultsComponent, 
    NgClass,
    TranslatePipe,
    EmptyStateComponent,
    LoadErrorComponent,
    SkeletonComponent,
    GroupedPlanViewComponent,
    ScheduleCellComponent,
  ],
  templateUrl: './schedule-grid.component.html',
  styleUrl: './schedule-grid.component.css',
  changeDetection: ChangeDetectionStrategy.Eager,
  encapsulation: ViewEncapsulation.None,
})
export class ScheduleGridComponent {
  readonly store = inject(ScheduleStore);

  /** Every filter off, the rest of the view as it is. */
  clearFilters(): void {
    this.store.applyViewState({ ...this.store.viewState, ...EMPTY_FILTERS });
  }
  readonly editor = inject(ScheduleEditor);
  readonly swap = inject(ScheduleSwap);
  readonly kb = inject(ScheduleKeyboard);

  /** The name column's width, dragged with its handle. */
  employeeColWidth = 200;
  private resizing = false;
  private resizeStartX = 0;
  private resizeStartWidth = 0;

  iso(date: Date): string {
    return formatDate(date);
  }

  initials(name: string): string {
    return initials(name);
  }

  employeeRole(employee: Employee): string {
    return employeeRole(employee);
  }

  isWeekend(day: DayInfo): boolean {
    return isWeekend(day);
  }

  onResizeStart(event: MouseEvent): void {
    event.preventDefault();
    this.resizing = true;
    this.resizeStartX = event.clientX;
    this.resizeStartWidth = this.employeeColWidth;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  @HostListener('document:mousemove', ['$event'])
  onMouseMove(event: MouseEvent): void {
    if (!this.resizing) return;
    this.employeeColWidth = Math.max(120, Math.min(400, this.resizeStartWidth + event.clientX - this.resizeStartX));
  }

  @HostListener('document:mouseup')
  onMouseUp(): void {
    if (!this.resizing) return;
    this.resizing = false;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }
}
