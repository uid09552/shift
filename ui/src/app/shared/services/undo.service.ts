import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

/** One edit that can be taken back. */
export interface UndoEntry {
  /** What was done, said in the toast: "Shift moved". */
  label: string;
  /**
   * Restores the previous state, as a normal write. Resolves when done; a
   * rejection (or `false`) means it could not be undone — the toast says so.
   */
  undo: () => Promise<unknown> | void;
  /** The page that made the edit; `clear(scope)` forgets its edits when it closes. */
  scope?: string;
}

export interface UndoToast {
  label: string;
  /** `ready`: offers Undo · `running`: undoing · `undone` / `failed`: the outcome. */
  state: 'ready' | 'running' | 'undone' | 'failed';
  entry: UndoEntry;
}

/** How long the toast stays up after an edit. */
export const UNDO_TOAST_MS = 6000;
/** How many edits Ctrl+Z can walk back. */
export const UNDO_HISTORY = 10;

/**
 * Undo for small edits instead of asking first: the page applies an edit at
 * once, then hands its inverse here. A toast offers it ("Shift moved · Undo")
 * for a few seconds, and Ctrl+Z walks back the last few edits of the session.
 * Destructive bulk actions still confirm — this is for single edits.
 */
@Injectable({ providedIn: 'root' })
export class UndoService {
  private readonly history: UndoEntry[] = [];
  private readonly _toast = new BehaviorSubject<UndoToast | null>(null);
  readonly toast$ = this._toast.asObservable();
  private hideTimer: ReturnType<typeof setTimeout> | null = null;

  /** Records an edit that has just been made and shows the toast. */
  push(entry: UndoEntry): void {
    this.history.push(entry);
    if (this.history.length > UNDO_HISTORY) this.history.shift();
    this.show({ label: entry.label, state: 'ready', entry });
  }

  get canUndo(): boolean {
    return this.history.length > 0;
  }

  /** Undoes the most recent edit (Ctrl+Z). False when there is none. */
  undoLast(): Promise<boolean> {
    const entry = this.history[this.history.length - 1];
    return entry ? this.undo(entry) : Promise.resolve(false);
  }

  /** Undoes one recorded edit — the toast's button. */
  async undo(entry: UndoEntry): Promise<boolean> {
    const i = this.history.indexOf(entry);
    if (i === -1 || this._toast.value?.state === 'running') return false;
    this.history.splice(i, 1);
    this.show({ label: entry.label, state: 'running', entry }, false);
    try {
      const result = await entry.undo();
      if (result === false) throw new Error('not undone');
      this.show({ label: entry.label, state: 'undone', entry });
      return true;
    } catch {
      this.show({ label: entry.label, state: 'failed', entry });
      return false;
    }
  }

  /** Forgets the edits of a page (or all of them) — call when it closes. */
  clear(scope?: string): void {
    for (let i = this.history.length - 1; i >= 0; i--) {
      if (scope === undefined || this.history[i].scope === scope) this.history.splice(i, 1);
    }
    const shown = this._toast.value;
    if (shown && (scope === undefined || shown.entry.scope === scope) && shown.state !== 'running') this.dismiss();
  }

  dismiss(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
    this._toast.next(null);
  }

  private show(toast: UndoToast, autoHide = true): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = autoHide ? setTimeout(() => this.dismiss(), UNDO_TOAST_MS) : null;
    this._toast.next(toast);
  }
}
