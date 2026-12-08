import { Injectable, OnDestroy, inject } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';
import {
  ConfirmedShiftPlan,
  ConfirmedShiftPlanService,
} from '../../../shared/services/confirmed-shift-plan.service';
import { UndoService } from '../../../shared/services/undo.service';
import { SCHEDULE_UNDO_SCOPE, ScheduleStore } from './schedule.store';

/** One employee-day of the confirmed roster. */
export interface CellRef {
  employeeId: string;
  dateStr: string;
}

/** What the cells of one edit held before it. */
type Snapshot = (CellRef & { before: ConfirmedShiftPlan | undefined })[];

/**
 * Every roster write of the Schedule page goes through here: applied at once,
 * kept in the store, and offered for undo ("Shift moved · Undo", Ctrl+Z). No
 * confirmation first — the undo is a normal write back, marked
 * `X-Change-Source: undo`, so the roster guard still asks for a reason where
 * the month needs one, a published month gets the correcting change notice and
 * the audit log shows both the edit and its undo.
 */
@Injectable()
export class ScheduleWrites implements OnDestroy {
  private readonly store = inject(ScheduleStore);
  private readonly plans = inject(ConfirmedShiftPlanService);
  private readonly undo = inject(UndoService);

  ngOnDestroy(): void {
    this.undo.clear(SCHEDULE_UNDO_SCOPE);
  }

  /**
   * Runs `write` on these cells. It answers with the entries it wrote; a cell
   * it does not answer for is empty afterwards. On success the edit is offered
   * for undo under `label`; on failure the server's reason is shown and the
   * period reloaded when more than one cell was involved.
   */
  apply(label: string, cells: CellRef[], write: () => Observable<ConfirmedShiftPlan[]>, spinner: CellRef = cells[0]): Promise<boolean> {
    const snapshot: Snapshot = cells.map((c) => ({ ...c, before: this.store.plan(c.employeeId, c.dateStr) }));
    this.store.saveError = null;
    this.store.processingCell = spinner;
    return new Promise((resolve) => {
      write().subscribe({
        next: (written) => {
          this.settle(cells, written);
          this.undo.push({ label, scope: SCHEDULE_UNDO_SCOPE, undo: () => this.restore(snapshot) });
          resolve(true);
        },
        error: (err) => {
          console.error('Roster write failed', err);
          this.store.showSaveError(err);
          this.store.processingCell = null;
          if (cells.length > 1) this.store.loadPlans();
          resolve(false);
        },
      });
    });
  }

  /** The cells after a write: what the server answered, the rest empty. */
  private settle(cells: CellRef[], written: ConfirmedShiftPlan[]): void {
    for (const c of cells) {
      if (!written.some((p) => p.employee_id === c.employeeId && p.date === c.dateStr)) {
        this.store.planMap.get(c.employeeId)?.delete(c.dateStr);
      }
    }
    this.store.putPlans(written);
    this.store.processingCell = null;
  }

  /**
   * Writes the cells back as they were: removals first, so a recreated entry
   * never meets the one it replaces, then one write per cell, in order. A
   * failure stops there, shows the reason and reloads the period.
   */
  private async restore(snapshot: Snapshot): Promise<void> {
    const opts = { source: 'undo' as const };
    const ordered = [...snapshot].sort((a, b) => Number(!!a.before) - Number(!!b.before));
    try {
      for (const { employeeId, dateStr, before } of ordered) {
        const now = this.store.plan(employeeId, dateStr);
        if (!before) {
          if (now) await firstValueFrom(this.plans.deleteConfirmedShiftPlan(now.id, opts));
          this.store.planMap.get(employeeId)?.delete(dateStr);
          continue;
        }
        const fields = {
          shift_id: before.shift_id,
          workstation_id: before.workstation_id,
          is_present: before.is_present,
          ...(before.absence_type ? { absence_type: before.absence_type } : {}),
          creation_type: before.creation_type,
        };
        const restored = now
          ? await firstValueFrom(this.plans.updateConfirmedShiftPlan(now.id, fields, opts))
          : await firstValueFrom(this.plans.createConfirmedShiftPlan(employeeId, { ...fields, date: dateStr }, opts));
        this.store.putPlans([restored]);
      }
      this.store.applyFilters();
    } catch (err) {
      this.store.showSaveError(err);
      this.store.loadPlans();
      throw err;
    }
  }
}
