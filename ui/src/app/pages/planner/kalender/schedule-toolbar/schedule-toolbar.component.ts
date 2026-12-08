import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { NgClass } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { catchError, of } from 'rxjs';
import { CalendarNavComponent } from '../../../../shared/components/ui/calendar-nav/calendar-nav.component';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { RosterMonth, RosterService } from '../../../../shared/services/roster.service';
import { GroupMode } from '../plan-groups';
import { downloadExcel, excelHtml, printHtml, printRosterHtml } from '../roster-export';
import { formatDate } from '../roster-cell';
import { RosterMonthStatusComponent } from '../roster-month-status.component';
import { ScheduleView } from '../schedule-view-state';
import { ScheduleViewsComponent } from '../schedule-views.component';
import { ScheduleStore } from '../schedule.store';

/** The Schedule page's toolbar: period, saved views, month status, view and lens, swaps, print and export. */
@Component({
  selector: 'app-schedule-toolbar',
  imports: [NgClass, FormsModule, CalendarNavComponent, ScheduleViewsComponent, RosterMonthStatusComponent, TranslatePipe],
  templateUrl: './schedule-toolbar.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class ScheduleToolbarComponent {
  readonly store = inject(ScheduleStore);
  private readonly roster = inject(RosterService);

  readonly viewOptions: { mode: ScheduleView; labelKey: string }[] = [
    { mode: 'day', labelKey: 'common.daily' },
    { mode: 'week', labelKey: 'common.weekly' },
    { mode: 'month', labelKey: 'common.monthly' },
  ];
  readonly groupOptions: { mode: GroupMode; labelKey: string }[] = [
    { mode: 'employee', labelKey: 'schedule.byEmployee' },
    { mode: 'workstation', labelKey: 'schedule.byWorkstation' },
    { mode: 'shift', labelKey: 'schedule.byShift' },
  ];

  /** Paper for the printed roster; the browser's print dialog also saves a PDF. */
  printPaper: 'A4' | 'A3' = 'A4';

  iso(date: Date): string {
    return formatDate(date);
  }

  /** The shown month or week as the ward roster, with the months' status in its footer. */
  printRoster(): void {
    const s = this.store;
    this.roster
      .listMonths(formatDate(s.periodStart), formatDate(s.periodEnd))
      .pipe(catchError(() => of([] as RosterMonth[])))
      .subscribe((months) => printHtml(printRosterHtml(s, this.printPaper, months)));
  }

  exportToExcel(): void {
    const { html, kind } = excelHtml(this.store);
    downloadExcel(html, `${kind}-${this.store.viewMode}-${formatDate(this.store.periodStart)}.xls`);
  }
}
