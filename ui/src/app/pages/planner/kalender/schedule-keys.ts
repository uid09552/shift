import { Shift } from '../../../shared/services/shift.service';

/** A cell of the grid by position: employee row, day column. */
export interface GridPos {
  e: number;
  d: number;
}

/** A rectangle of cells, inclusive. */
export interface GridRect {
  e0: number;
  e1: number;
  d0: number;
  d1: number;
}

export function rect(a: GridPos, b: GridPos): GridRect {
  return { e0: Math.min(a.e, b.e), e1: Math.max(a.e, b.e), d0: Math.min(a.d, b.d), d1: Math.max(a.d, b.d) };
}

export function inRect(r: GridRect, e: number, d: number): boolean {
  return e >= r.e0 && e <= r.e1 && d >= r.d0 && d <= r.d1;
}

/**
 * Where an arrow key (or Home/End/PageUp/PageDown) takes the cursor, kept
 * inside the grid. Ctrl with an arrow jumps to the edge, as in a spreadsheet.
 * Null for any other key.
 */
export function moveCursor(pos: GridPos, key: string, ctrl: boolean, employees: number, days: number): GridPos | null {
  const lastE = employees - 1;
  const lastD = days - 1;
  const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));
  switch (key) {
    case 'ArrowUp':
      return { e: ctrl ? 0 : clamp(pos.e - 1, lastE), d: pos.d };
    case 'ArrowDown':
      return { e: ctrl ? lastE : clamp(pos.e + 1, lastE), d: pos.d };
    case 'ArrowLeft':
      return { e: pos.e, d: ctrl ? 0 : clamp(pos.d - 1, lastD) };
    case 'ArrowRight':
      return { e: pos.e, d: ctrl ? lastD : clamp(pos.d + 1, lastD) };
    case 'Home':
      return { e: ctrl ? 0 : pos.e, d: 0 };
    case 'End':
      return { e: ctrl ? lastE : pos.e, d: lastD };
    case 'PageUp':
      return { e: clamp(pos.e - 10, lastE), d: pos.d };
    case 'PageDown':
      return { e: clamp(pos.e + 10, lastE), d: pos.d };
    default:
      return null;
  }
}

/** The code a shift is typed by: its short name, or the first letter of its name. */
export function shiftCode(shift: Shift): string {
  return (shift.short_name || shift.name.slice(0, 1)).trim().toLowerCase();
}

export type CodeMatch =
  | { kind: 'shift'; shift: Shift }
  /** Longer codes still start with what was typed: wait for more. */
  | { kind: 'pending'; shift: Shift | null }
  | { kind: 'none' };

/**
 * What the typed characters mean. A code that is also the start of a longer one
 * (`F` and `FD`) is `pending` with the exact match, so the caller can take it
 * once the typing pauses.
 */
export function resolveShiftCode(typed: string, shifts: readonly Shift[]): CodeMatch {
  const code = typed.trim().toLowerCase();
  if (!code) return { kind: 'none' };
  const exact = shifts.find((s) => shiftCode(s) === code) ?? null;
  const longer = shifts.some((s) => shiftCode(s) !== code && shiftCode(s).startsWith(code));
  if (exact && !longer) return { kind: 'shift', shift: exact };
  if (longer) return { kind: 'pending', shift: exact };
  return { kind: 'none' };
}

/** A key that types a shift code: one printable character, no shortcut modifier. */
export function isCodeKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): boolean {
  return event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && /[\p{L}\p{N}]/u.test(event.key);
}
