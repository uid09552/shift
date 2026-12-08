import { Injectable, inject } from '@angular/core';
import { forkJoin, map, switchMap } from 'rxjs';
import { ConfirmedShiftPlan, ConfirmedShiftPlanService } from '../../../shared/services/confirmed-shift-plan.service';
import { ShiftSwapService } from '../../../shared/services/shift-swap.service';
import { Shift } from '../../../shared/services/shift.service';
import { Workstation } from '../../../shared/services/workstation.service';
import { DayInfo } from './plan-groups';
import { formatDate, isFreeDay, normalizeDate } from './roster-cell';
import { ScheduleStore } from './schedule.store';
import { CellRef, ScheduleWrites } from './schedule-writes.service';

export interface SwapSide {
  date: string;
  shift: Shift | null;
  workstation: Workstation | null;
  free: boolean;
}

export interface SwapRow {
  name: string;
  from: SwapSide;
  to: SwapSide;
}

/** An employee's request to a colleague, shown before it is sent: nothing changes until approved. */
export interface SwapRequestPreview {
  a: ConfirmedShiftPlan;
  b: ConfirmedShiftPlan;
  targetEmployeeId: string;
  rows: SwapRow[];
}

/** The shift picked with "swap with…" (or "request swap"), waiting for a target cell. */
export interface SwapSource {
  employeeId: string;
  dateStr: string;
  name: string;
  request?: boolean;
}

/**
 * Swapping shifts in the grid. A planner's swap is an edit: applied at once and
 * undoable. An employee's swap request is a proposal to a colleague: it is
 * shown for confirmation, then sent.
 */
@Injectable()
export class ScheduleSwap {
  private readonly store = inject(ScheduleStore);
  private readonly writes = inject(ScheduleWrites);
  private readonly plans = inject(ConfirmedShiftPlanService);
  private readonly swaps = inject(ShiftSwapService);

  source: SwapSource | null = null;
  /** The request about to be sent, shown for confirmation. */
  pending: SwapRequestPreview | null = null;

  private get t() {
    return this.store.translations;
  }

  start(employeeId: string, dateStr: string, request = false): void {
    this.store.saveError = null;
    if (request) this.store.notice = null;
    this.source = { employeeId, dateStr, name: this.store.employeeName(employeeId), request };
  }

  cancel(): void {
    this.source = null;
  }

  isSource(employeeId: string, dateStr: string): boolean {
    return this.source?.employeeId === employeeId && this.source.dateStr === dateStr;
  }

  /** An employee's own shift, today or later: one they may offer for a colleague's. */
  canRequest(employeeId: string, plan: ConfirmedShiftPlan | undefined): boolean {
    return (
      !this.store.canPlan &&
      this.store.meId === employeeId &&
      !!plan?.is_present &&
      !!plan.shift_id &&
      plan.date >= formatDate(normalizeDate(new Date()))
    );
  }

  /**
   * Onto a shift, same day: the two people trade shifts. Different days: each
   * takes the other's shift on its day. Onto a free day: the shift moves to
   * that person on the chosen day.
   */
  onTarget(employeeId: string, day: DayInfo): void {
    const src = this.source;
    if (!src) return;
    const dateStr = formatDate(day.date);
    if (this.isSource(employeeId, dateStr)) return;
    if (src.employeeId === employeeId) {
      this.store.saveError = this.t.t('schedule.swapSamePerson');
      return;
    }
    const a = this.store.plan(src.employeeId, src.dateStr);
    const b = this.store.plan(employeeId, dateStr) ?? null;
    if (!a) return;
    if (src.request) {
      this.requestTarget(a, employeeId, dateStr, b);
      return;
    }

    const targetIsFree = isFreeDay(b);
    if (!targetIsFree && !b?.is_present) {
      this.store.saveError = this.t.t('schedule.swapAbsent');
      return;
    }
    const crossDay = src.dateStr !== dateStr;
    if (!targetIsFree && crossDay && (this.store.plan(src.employeeId, dateStr) || this.store.plan(employeeId, src.dateStr))) {
      this.store.saveError = this.t.t('schedule.swapBlocked');
      return;
    }
    this.source = null;
    this.store.saveError = null;
    if (targetIsFree) this.move(a, employeeId, dateStr);
    else this.trade(a, b!);
  }

  /** The shift goes to the free person on that day; the giver's day becomes free. */
  private move(a: ConfirmedShiftPlan, employeeId: string, dateStr: string): void {
    const target = this.store.plan(employeeId, dateStr);
    const cells: CellRef[] = [
      { employeeId: a.employee_id, dateStr: a.date },
      { employeeId, dateStr },
    ];
    this.writes.apply(
      this.t.t('undo.schedule.moved', { employee: this.store.employeeName(employeeId) }),
      cells,
      () =>
        forkJoin([
          this.plans.deleteConfirmedShiftPlan(a.id),
          ...(target ? [this.plans.deleteConfirmedShiftPlan(target.id)] : []),
        ]).pipe(
          switchMap(() =>
            this.plans.createConfirmedShiftPlan(employeeId, {
              shift_id: a.shift_id,
              workstation_id: a.workstation_id,
              date: dateStr,
              is_present: true,
              creation_type: 'manual',
            }),
          ),
          map((created) => [created]),
        ),
      cells[1],
    );
  }

  /** Same day: the two trade shifts. Different days: each takes the other's on its day. */
  private trade(a: ConfirmedShiftPlan, b: ConfirmedShiftPlan): void {
    const label = this.t.t('undo.schedule.swapped', {
      a: this.store.employeeName(a.employee_id),
      b: this.store.employeeName(b.employee_id),
    });
    if (a.date === b.date) {
      this.writes.apply(
        label,
        [
          { employeeId: a.employee_id, dateStr: a.date },
          { employeeId: b.employee_id, dateStr: b.date },
        ],
        () =>
          forkJoin([
            this.plans.updateConfirmedShiftPlan(a.id, { shift_id: b.shift_id, workstation_id: b.workstation_id }),
            this.plans.updateConfirmedShiftPlan(b.id, { shift_id: a.shift_id, workstation_id: a.workstation_id }),
          ]),
        { employeeId: b.employee_id, dateStr: b.date },
      );
      return;
    }
    const take = (who: ConfirmedShiftPlan, what: ConfirmedShiftPlan) =>
      this.plans.createConfirmedShiftPlan(who.employee_id, {
        shift_id: what.shift_id,
        workstation_id: what.workstation_id,
        date: what.date,
        is_present: true,
        creation_type: 'manual',
      });
    this.writes.apply(
      label,
      [
        { employeeId: a.employee_id, dateStr: a.date },
        { employeeId: b.employee_id, dateStr: b.date },
        { employeeId: a.employee_id, dateStr: b.date },
        { employeeId: b.employee_id, dateStr: a.date },
      ],
      () =>
        forkJoin([this.plans.deleteConfirmedShiftPlan(a.id), this.plans.deleteConfirmedShiftPlan(b.id)]).pipe(
          switchMap(() => forkJoin([take(a, b), take(b, a)])),
        ),
      { employeeId: b.employee_id, dateStr: b.date },
    );
  }

  /**
   * An employee's request: only for a colleague's shift, today or later. On a
   * different day each must be free on the other's day — the same rule the
   * backend applies, checked here so the refusal comes before the dialog.
   */
  private requestTarget(a: ConfirmedShiftPlan, employeeId: string, dateStr: string, b: ConfirmedShiftPlan | null): void {
    if (!b?.is_present || !b.shift_id) {
      this.store.saveError = this.t.t('swaps.pickAShift');
      return;
    }
    if (dateStr < formatDate(normalizeDate(new Date()))) {
      this.store.saveError = this.t.t('swaps.inThePast');
      return;
    }
    const free = (p: ConfirmedShiftPlan | undefined) => !p || (!p.shift_id && (!p.absence_type || p.absence_type === 'free'));
    if (a.date !== dateStr && (!free(this.store.plan(a.employee_id, dateStr)) || !free(this.store.plan(employeeId, a.date)))) {
      this.store.saveError = this.t.t('schedule.swapBlocked');
      return;
    }
    this.source = null;
    this.store.saveError = null;
    const side = (plan: ConfirmedShiftPlan): SwapSide => ({
      date: new Date(`${plan.date}T00:00:00`).toLocaleDateString(this.t.locale, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }),
      shift: this.store.shifts.find((s) => s.id === plan.shift_id) ?? null,
      workstation: this.store.workstations.find((w) => w.id === plan.workstation_id) ?? null,
      free: false,
    });
    this.pending = {
      a,
      b,
      targetEmployeeId: employeeId,
      rows: [
        { name: this.store.employeeName(a.employee_id), from: side(a), to: side(b) },
        { name: this.store.employeeName(employeeId), from: side(b), to: side(a) },
      ],
    };
  }

  cancelRequest(): void {
    this.pending = null;
  }

  sendRequest(): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    const colleague = this.store.employeeName(pending.targetEmployeeId);
    this.swaps
      .create({
        requester_id: pending.a.employee_id,
        requester_date: pending.a.date,
        colleague_id: pending.targetEmployeeId,
        colleague_date: pending.b.date,
      })
      .subscribe({
        next: () => (this.store.notice = this.t.t('swaps.sent', { name: colleague })),
        error: (err) => this.store.showSaveError(err),
      });
  }
}
