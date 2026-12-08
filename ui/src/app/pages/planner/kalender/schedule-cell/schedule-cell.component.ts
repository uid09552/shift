import { ChangeDetectionStrategy, Component, ViewEncapsulation, inject, input } from '@angular/core';
import { NgClass } from '@angular/common';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { Shift } from '../../../../shared/services/shift.service';
import { Workstation } from '../../../../shared/services/workstation.service';
import { DayInfo } from '../plan-groups';
import {
  CellData,
  absenceCategory,
  absenceLabelKey,
  dutyKey,
  shiftBg,
  shiftColor,
  shiftKind,
  shiftShortName,
  shiftTime,
  shiftTint,
} from '../roster-cell';
import { ScheduleEditor } from '../schedule-editor.service';
import { ScheduleSwap } from '../schedule-swap.service';
import { ScheduleStore } from '../schedule.store';

/**
 * What one employee-day of the Schedule grid shows: the shift card (week) or
 * chip (month), an absence, a wish, or the empty "+". The `<td>` around it is
 * the grid's; the styles are the grid's too (`.kalender-table …`), so this
 * component adds no encapsulation of its own.
 */
@Component({
  selector: 'app-schedule-cell',
  imports: [NgClass, TranslatePipe],
  templateUrl: './schedule-cell.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  encapsulation: ViewEncapsulation.None,
  host: { class: 'contents' },
})
export class ScheduleCellComponent {
  readonly store = inject(ScheduleStore);
  readonly editor = inject(ScheduleEditor);
  readonly swap = inject(ScheduleSwap);

  readonly employeeId = input.required<string>();
  readonly day = input.required<DayInfo>();
  readonly dateStr = input.required<string>();
  readonly cell = input.required<CellData>();

  getShiftColor(shift: Shift | null): string {
    return shiftColor(shift);
  }

  getShiftBg(shift: Shift | null): string {
    return shiftBg(shift);
  }

  getShiftTint(shift: Shift | null): string {
    return shiftTint(shift);
  }

  getShiftShortName(shift: Shift | null): string {
    return shiftShortName(shift);
  }

  getWorkstationName(ws: Workstation | null): string {
    return ws?.name ?? '';
  }

  shiftTime(shift: Shift | null, day: DayInfo): string {
    return shiftTime(shift, day);
  }

  shiftKind(shift: Shift | null, day: DayInfo): 'day' | 'evening' | 'night' {
    return shiftKind(shift, day);
  }

  dutyKey(shift: Shift | null): 'on_call' | 'standby' | null {
    return dutyKey(shift);
  }

  absenceLabelKey(type: string | null): string {
    return absenceLabelKey(type);
  }

  absenceCategory(type: string | null): 'sick' | 'planned' | 'free' {
    return absenceCategory(type);
  }
}
