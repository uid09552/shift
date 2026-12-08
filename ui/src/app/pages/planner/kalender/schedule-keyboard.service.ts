import { Injectable, inject } from '@angular/core';
import { CellEdit, CellTarget, ScheduleEditor } from './schedule-editor.service';
import { GridPos, GridRect, inRect, isCodeKey, moveCursor, rect, resolveShiftCode } from './schedule-keys';
import { formatDate } from './roster-cell';
import { ScheduleSwap } from './schedule-swap.service';
import { ScheduleStore } from './schedule.store';

/** What a copied cell becomes when pasted. Null: the cell was empty. */
type Copied = CellTarget | null;

/** How long a typed code waits for a longer one (`F` … `FD`) before it counts. */
const CODE_PAUSE_MS = 600;

/**
 * Spreadsheet-style editing of the Schedule grid. Arrow keys move the cell
 * cursor (Shift extends a range, Ctrl jumps to the edge); typing a shift code
 * assigns that shift to the cell or range, Delete clears it, `-` makes it a day
 * off; Ctrl/⌘+C and +V copy a cell, range or week over other people or weeks;
 * `?` lists all of it. Every edit is the page's normal, undoable write.
 */
@Injectable()
export class ScheduleKeyboard {
  private readonly store = inject(ScheduleStore);
  private readonly editor = inject(ScheduleEditor);
  private readonly swap = inject(ScheduleSwap);

  /** The cell the keyboard is on (row, column), and where the range started. */
  cursor: GridPos | null = null;
  anchor: GridPos | null = null;
  helpOpen = false;
  /** Read out by the grid's live region: what the last key did. */
  announcement = '';

  private clipboard: Copied[][] | null = null;
  private typed = '';
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Cells can be selected and moved between whenever the employee grid shows. */
  get active(): boolean {
    return this.store.groupMode === 'employee' && !this.store.loading;
  }

  /** Only planners edit, and not while a swap waits for its target or in the wishes view. */
  get canEdit(): boolean {
    return this.store.canPlan && !this.swap.source && !this.store.wishesOnly;
  }

  get selection(): GridRect | null {
    return this.cursor ? rect(this.anchor ?? this.cursor, this.cursor) : null;
  }

  isCursor(e: number, d: number): boolean {
    return this.cursor?.e === e && this.cursor?.d === d;
  }

  /** In a range of more than one cell. */
  inRange(e: number, d: number): boolean {
    const r = this.selection;
    return !!r && (r.e0 !== r.e1 || r.d0 !== r.d1) && inRect(r, e, d);
  }

  /** The one cell that is in the tab order: the cursor, or the first cell. */
  isTabStop(e: number, d: number): boolean {
    return this.cursor ? this.isCursor(e, d) : e === 0 && d === 0;
  }

  onFocus(e: number, d: number): void {
    if (this.isCursor(e, d)) return;
    this.cursor = { e, d };
    this.anchor = { e, d };
  }

  /** Shift+click extends the range from where the cursor was. */
  onMouseDown(event: MouseEvent, e: number, d: number): void {
    if (event.shiftKey && this.cursor) {
      this.cursor = { e, d };
      event.preventDefault();
      this.focusCell(this.cursor);
    }
  }

  onKeydown(event: KeyboardEvent, e: number, d: number): void {
    if (!this.active || event.defaultPrevented) return;
    if (!this.cursor) this.onFocus(e, d);
    const pos = this.cursor!;
    const command = event.ctrlKey || event.metaKey;

    if (event.key === '?' ) {
      event.preventDefault();
      this.helpOpen = true;
      return;
    }
    const moved = moveCursor(pos, event.key, command, this.store.employees.length, this.store.days.length);
    if (moved) {
      event.preventDefault();
      this.resetCode();
      this.cursor = moved;
      if (!event.shiftKey) this.anchor = moved;
      this.focusCell(moved);
      return;
    }
    if (event.key === 'Escape') {
      this.anchor = this.cursor;
      this.resetCode();
      return;
    }
    if (command && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      this.anchor = { e: 0, d: 0 };
      this.cursor = { e: this.store.employees.length - 1, d: this.store.days.length - 1 };
      return;
    }
    if (command && event.key.toLowerCase() === 'c') {
      event.preventDefault();
      this.copy();
      return;
    }
    if (!this.canEdit) return;
    if (command && event.key.toLowerCase() === 'v') {
      event.preventDefault();
      void this.paste();
      return;
    }
    if (command) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      void this.apply({ kind: 'clear' }, 'schedule.keys.cleared');
      return;
    }
    if (event.key === '-') {
      event.preventDefault();
      void this.apply({ kind: 'off' }, 'schedule.keys.off');
      return;
    }
    if (isCodeKey(event)) {
      event.preventDefault();
      this.type(event.key);
    }
  }

  // ── Typing a shift code ───────────────────────────────────────────

  private type(char: string): void {
    this.typed += char;
    if (this.timer) clearTimeout(this.timer);
    const match = resolveShiftCode(this.typed, this.store.shifts);
    if (match.kind === 'shift') {
      this.commitCode(match.shift.id);
    } else if (match.kind === 'pending') {
      const shift = match.shift;
      this.timer = setTimeout(() => (shift ? this.commitCode(shift.id) : this.resetCode()), CODE_PAUSE_MS);
    } else {
      this.announce(this.store.translations.t('schedule.keys.unknownCode', { code: this.typed.toUpperCase() }));
      this.resetCode();
    }
  }

  private commitCode(shiftId: string): void {
    this.resetCode();
    void this.apply({ kind: 'shift', shiftId }, 'schedule.keys.assigned');
  }

  private resetCode(): void {
    this.typed = '';
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // ── Editing the selection ─────────────────────────────────────────

  /** The cells of the selection, row by row. */
  private cells(r: GridRect): { e: number; d: number; employeeId: string; dateStr: string }[] {
    const out = [];
    for (let e = r.e0; e <= r.e1; e++) {
      const employee = this.store.employees[e];
      for (let d = r.d0; d <= r.d1; d++) {
        const day = this.store.days[d];
        if (employee && day) out.push({ e, d, employeeId: employee.id, dateStr: formatDate(day.date) });
      }
    }
    return out;
  }

  private async apply(target: CellTarget, messageKey: string): Promise<void> {
    const r = this.selection;
    if (!r) return;
    const items: CellEdit[] = this.cells(r).map((c) => ({ cell: { employeeId: c.employeeId, dateStr: c.dateStr }, target }));
    const written = await this.editor.setMany(items);
    this.announce(this.store.translations.t(messageKey, { count: written, total: items.length }));
  }

  private copy(): void {
    const r = this.selection;
    if (!r) return;
    const rows: Copied[][] = [];
    for (let e = r.e0; e <= r.e1; e++) {
      const row: Copied[] = [];
      for (let d = r.d0; d <= r.d1; d++) {
        const employee = this.store.employees[e];
        const day = this.store.days[d];
        const plan = employee && day ? this.store.plan(employee.id, formatDate(day.date)) : undefined;
        if (!plan) row.push(null);
        else if (plan.is_present && plan.shift_id) row.push({ kind: 'shift', shiftId: plan.shift_id, workstationId: plan.workstation_id });
        else if (!plan.is_present && (!plan.absence_type || plan.absence_type === 'free')) row.push({ kind: 'off' });
        else row.push(null); // an absence is not copied
      }
      rows.push(row);
    }
    this.clipboard = rows;
    this.announce(this.store.translations.t('schedule.keys.copied', { count: rows.length * rows[0].length }));
  }

  private async paste(): Promise<void> {
    const clip = this.clipboard;
    const at = this.selection ? { e: this.selection.e0, d: this.selection.d0 } : null;
    if (!clip || !at) return;
    const items: CellEdit[] = [];
    clip.forEach((row, i) =>
      row.forEach((copied, j) => {
        const employee = this.store.employees[at.e + i];
        const day = this.store.days[at.d + j];
        if (!employee || !day) return; // off the grid: the rest is dropped
        items.push({
          cell: { employeeId: employee.id, dateStr: formatDate(day.date) },
          target: copied ?? { kind: 'clear' },
        });
      }),
    );
    // What was pasted becomes the selection, so the next paste or edit is on it.
    this.anchor = at;
    this.cursor = { e: Math.min(at.e + clip.length - 1, this.store.employees.length - 1), d: Math.min(at.d + clip[0].length - 1, this.store.days.length - 1) };
    const written = await this.editor.setMany(items);
    this.announce(this.store.translations.t('schedule.keys.pasted', { count: written, total: items.length }));
  }

  // ── Focus and announcements ───────────────────────────────────────

  private focusCell(pos: GridPos): void {
    const employee = this.store.employees[pos.e];
    const day = this.store.days[pos.d];
    if (!employee || !day) return;
    const id = `schedule-cell-${employee.id}-${formatDate(day.date)}`;
    queueMicrotask(() => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.focus());
  }

  private announce(text: string): void {
    // A repeated message must still be read out: clear first.
    this.announcement = '';
    queueMicrotask(() => (this.announcement = text));
  }
}
