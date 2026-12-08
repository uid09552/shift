import { Injectable, inject } from '@angular/core';
import { map } from 'rxjs';
import { ConfirmedShiftPlanService } from '../../../shared/services/confirmed-shift-plan.service';
import { CallInService } from '../../../shared/services/call-in.service';
import { ContextMenuItem, ContextMenuService } from '../../../shared/components/ui/context-menu/context-menu.service';
import { apiErrorMessage } from '../../../shared/http/api-error';
import { DayInfo } from './plan-groups';
import { ReplacementDone } from './replacement-dialog.component';
import { formatDate, normalizeDate } from './roster-cell';
import { ScheduleStore } from './schedule.store';
import { ScheduleSwap } from './schedule-swap.service';
import { ScheduleWrites } from './schedule-writes.service';

/** The on-call day whose call-in is being recorded. */
export interface CallInDraft {
  employeeId: string;
  date: string;
  name: string;
  minutes: number;
  note: string;
}

/**
 * What a cell of the Schedule grid offers: its context menu and the edits
 * behind it — set a shift or a station, remove the entry (all undoable, no
 * confirmation), swap, find a replacement, record a call-in.
 */
@Injectable()
export class ScheduleEditor {
  private readonly store = inject(ScheduleStore);
  private readonly writes = inject(ScheduleWrites);
  private readonly swap = inject(ScheduleSwap);
  private readonly plans = inject(ConfirmedShiftPlanService);
  private readonly callIns = inject(CallInService);
  private readonly contextMenu = inject(ContextMenuService);

  callIn: CallInDraft | null = null;
  callInError: string | null = null;

  private get t() {
    return this.store.translations;
  }

  /** Right-click (or the + of an empty cell): everything that can be done to this cell. */
  openCellMenu(event: MouseEvent, employeeId: string, day: DayInfo): void {
    const dateStr = formatDate(day.date);
    const plan = this.store.plan(employeeId, dateStr);
    const t = (key: string) => this.t.t(key);
    const items: ContextMenuItem[] = [];

    const shiftItems = (heading: string): void => {
      items.push({ label: heading, heading: true });
      for (const shift of this.store.shifts) {
        items.push({
          label: `${shift.short_name} – ${shift.name}`,
          color: shift.color,
          active: plan?.shift_id === shift.id,
          action: () => this.setShift(employeeId, day, shift.id),
        });
      }
    };

    if (this.swap.canRequest(employeeId, plan)) {
      items.push(
        {
          label: t('swaps.request'),
          icon: 'swap',
          testId: 'cell-menu-request-swap',
          action: () => this.swap.start(employeeId, dateStr, true),
        },
        { label: '', separator: true },
      );
    }

    const onCall = this.store.shifts.find((s) => s.id === plan?.shift_id)?.duty_type === 'on_call';
    if (this.store.canPlan && plan?.is_present && onCall && dateStr <= formatDate(normalizeDate(new Date()))) {
      items.push(
        { label: t('schedule.recordCallIn'), icon: 'clock', testId: 'cell-menu-call-in', action: () => this.openCallIn(employeeId, dateStr) },
        { label: '', separator: true },
      );
    }

    if (!plan) {
      shiftItems(t('schedule.assignShift'));
    } else if (plan.is_present) {
      if (plan.shift_id) {
        items.push(
          { label: t('schedule.swapWith'), icon: 'swap', action: () => this.swap.start(employeeId, dateStr) },
          { label: t('schedule.findReplacement'), icon: 'replace', action: () => this.openReplacement(employeeId, day) },
          { label: '', separator: true },
        );
      }
      shiftItems(t('schedule.changeShift'));
      items.push({ label: '', separator: true }, { label: t('common.workstation'), heading: true });
      for (const ws of this.store.workstations) {
        // A closed station stays listed (it may be the current one) but cannot be picked.
        const current = plan.workstation_id === ws.id;
        const closed = this.store.isClosed(ws, day);
        items.push({
          label: ws.name,
          icon: 'workstation',
          active: current,
          disabled: closed && !current,
          hint: closed ? t('schedule.workstationClosed') : undefined,
          action: () => this.setWorkstation(employeeId, day, ws.id),
        });
      }
      items.push({
        label: t('common.none'),
        icon: 'ban',
        active: !plan.workstation_id,
        action: () => this.setWorkstation(employeeId, day, null),
      });
    }

    if (plan) {
      if (items.length) items.push({ label: '', separator: true });
      items.push({
        label: t(plan.is_present ? 'schedule.deleteAssignment' : 'schedule.deleteAbsence'),
        icon: 'trash',
        danger: true,
        testId: 'cell-menu-delete',
        action: () => this.remove(employeeId, dateStr),
      });
    }
    this.contextMenu.open(event, items);
  }

  onCellContextMenu(event: MouseEvent, employeeId: string, day: DayInfo): void {
    if (this.store.wishesOnly) return;
    if (this.swap.source) {
      event.preventDefault();
      return;
    }
    this.openCellMenu(event, employeeId, day);
  }

  private label(key: string, employeeId: string): string {
    return this.t.t(key, { employee: this.store.employeeName(employeeId) });
  }

  /** Assigns a shift to an empty day, or changes the day's shift. */
  setShift(employeeId: string, day: DayInfo, shiftId: string): Promise<boolean> {
    const dateStr = formatDate(day.date);
    const plan = this.store.plan(employeeId, dateStr);
    if (plan?.shift_id === shiftId) return Promise.resolve(false);
    return this.writes.apply(this.label('undo.schedule.shiftSet', employeeId), [{ employeeId, dateStr }], () =>
      (plan
        ? this.plans.updateConfirmedShiftPlan(plan.id, { shift_id: shiftId })
        : this.plans.createConfirmedShiftPlan(employeeId, {
            shift_id: shiftId,
            workstation_id: null,
            date: dateStr,
            is_present: true,
            creation_type: 'manual',
          })
      ).pipe(map((p) => [p])),
    );
  }

  setWorkstation(employeeId: string, day: DayInfo, workstationId: string | null): Promise<boolean> {
    const dateStr = formatDate(day.date);
    const plan = this.store.plan(employeeId, dateStr);
    if (!plan || plan.workstation_id === workstationId) return Promise.resolve(false);
    return this.writes.apply(this.label('undo.schedule.workstationSet', employeeId), [{ employeeId, dateStr }], () =>
      this.plans.updateConfirmedShiftPlan(plan.id, { workstation_id: workstationId }).pipe(map((p) => [p])),
    );
  }

  /** Removes the day's entry — a shift or an absence — at once; the toast offers it back. */
  remove(employeeId: string, dateStr: string): Promise<boolean> {
    const plan = this.store.plan(employeeId, dateStr);
    if (!plan) return Promise.resolve(false);
    return this.writes.apply(this.label('undo.schedule.removed', employeeId), [{ employeeId, dateStr }], () =>
      this.plans.deleteConfirmedShiftPlan(plan.id).pipe(map(() => [])),
    );
  }

  // ── Short-notice replacement ─────────────────────────────────────

  openReplacement(employeeId: string, day: DayInfo): void {
    this.store.replacementRequest = { employeeId, date: formatDate(day.date) };
  }

  /** Both cells changed on the server: the absence, and the colleague's new shift. */
  onReplaced(done: ReplacementDone): void {
    this.store.putPlans([done.absent, done.replacement]);
    this.store.replacementRequest = null;
  }

  // ── Call-ins on on-call duties ───────────────────────────────────

  openCallIn(employeeId: string, date: string): void {
    this.callInError = null;
    this.callIn = { employeeId, date, name: this.store.employeeName(employeeId), minutes: 0, note: '' };
    this.callIns.list(date, date).subscribe({
      next: (rows) => {
        const row = rows.find((r) => r.employee_id === employeeId);
        if (row && this.callIn?.employeeId === employeeId) {
          this.callIn = { ...this.callIn, minutes: row.minutes, note: row.note ?? '' };
        }
      },
      error: () => {},
    });
  }

  saveCallIn(): void {
    const c = this.callIn;
    if (!c) return;
    this.callIns.record(c.employeeId, c.date, Math.max(0, Math.round(c.minutes || 0)), c.note).subscribe({
      next: () => {
        this.store.notice = this.t.t('schedule.callInSaved', { name: c.name, date: c.date, minutes: c.minutes });
        this.callIn = null;
      },
      error: (err) => (this.callInError = apiErrorMessage(err, 'schedule.callInFailed', this.t)),
    });
  }
}
