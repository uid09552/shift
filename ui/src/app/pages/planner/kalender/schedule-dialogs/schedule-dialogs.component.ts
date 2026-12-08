import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ModalComponent } from '../../../../shared/components/ui/modal/modal.component';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { Shift } from '../../../../shared/services/shift.service';
import { SwapNotificationService } from '../../../../shared/services/swap-notification.service';
import { DayInfo, ShiftBucket, formatTimeRange, weekdayTimeFor } from '../plan-groups';
import { ReplacementDialogComponent } from '../replacement-dialog.component';
import { shiftBg, shiftColor } from '../roster-cell';
import { ScheduleEditor } from '../schedule-editor.service';
import { ScheduleSwap } from '../schedule-swap.service';
import { ScheduleStore } from '../schedule.store';
import { SwapRequestsDialogComponent } from '../swap-requests-dialog.component';

/** The Schedule page's dialogs: a grouped cell's people, a swap request, a call-in, a replacement, the swap requests. */
@Component({
  selector: 'app-schedule-dialogs',
  imports: [FormsModule, ModalComponent, ReplacementDialogComponent, SwapRequestsDialogComponent, TranslatePipe],
  templateUrl: './schedule-dialogs.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class ScheduleDialogsComponent {
  readonly store = inject(ScheduleStore);
  readonly editor = inject(ScheduleEditor);
  readonly swap = inject(ScheduleSwap);
  readonly swapNotifications = inject(SwapNotificationService);

  getShiftColor(shift: Shift | null): string {
    return shiftColor(shift);
  }

  getShiftBg(shift: Shift | null): string {
    return shiftBg(shift);
  }

  /** The bucket's hours on that day, "+1" when the shift ends the next day. */
  bucketTimeLabel(bucket: ShiftBucket, date: Date): string {
    return formatTimeRange(weekdayTimeFor(bucket.shift, date));
  }

  bucketShort(bucket: ShiftBucket): boolean {
    return bucket.required > 0 && bucket.people.length < bucket.required;
  }

  detailDateLabel(day: DayInfo): string {
    return day.date.toLocaleDateString(this.store.translations.locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  }
}
