import { ChangeDetectionStrategy, Component, HostListener, OnInit, inject } from '@angular/core';
import { PageBreadcrumbComponent } from '../../../shared/components/common/page-breadcrumb/page-breadcrumb.component';
import { ErrorNoticeComponent } from '../../../shared/components/ui/error-notice/error-notice.component';
import { TranslatePipe } from '../../../shared/i18n/translate.pipe';
import { DayViewComponent } from '../day-view/day-view.component';
import { ScheduleDialogsComponent } from './schedule-dialogs/schedule-dialogs.component';
import { ScheduleEditor } from './schedule-editor.service';
import { ScheduleGridComponent } from './schedule-grid/schedule-grid.component';
import { ScheduleKeyboard } from './schedule-keyboard.service';
import { ScheduleSwap } from './schedule-swap.service';
import { ScheduleToolbarComponent } from './schedule-toolbar/schedule-toolbar.component';
import { ScheduleWrites } from './schedule-writes.service';
import { ScheduleStore } from './schedule.store';

/** Day: one day hour by hour. Week: the default, editable grid. Month: the overview. */
export type { ScheduleView } from './schedule-view-state';

/**
 * The Schedule page: the frame around the toolbar, the notices, the grid (or
 * the Day view) and the legend. State lives in `ScheduleStore`; edits go
 * through `ScheduleEditor` / `ScheduleSwap` and `ScheduleWrites`, which makes
 * each of them undoable instead of asking first.
 */
@Component({
  selector: 'app-kalender',
  imports: [
    PageBreadcrumbComponent,
    ErrorNoticeComponent,
    DayViewComponent,
    ScheduleToolbarComponent,
    ScheduleGridComponent,
    ScheduleDialogsComponent,
    TranslatePipe,
  ],
  providers: [ScheduleStore, ScheduleWrites, ScheduleSwap, ScheduleEditor, ScheduleKeyboard],
  templateUrl: './kalender.component.html',
  styleUrl: './kalender.component.css',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class KalenderComponent implements OnInit {
  readonly store = inject(ScheduleStore);
  readonly editor = inject(ScheduleEditor);
  readonly swap = inject(ScheduleSwap);

  ngOnInit(): void {
    this.store.init();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.swap.cancel();
  }
}
