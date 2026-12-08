import { Shift } from '../../../shared/services/shift.service';
import { inRect, isCodeKey, moveCursor, rect, resolveShiftCode } from './schedule-keys';

const shift = (id: string, short: string, name = id): Shift =>
  ({ id, name, short_name: short, color: '#000', order: 0, weekday_times: [] }) as unknown as Shift;

describe('moveCursor', () => {
  it('moves one cell and stays inside the grid', () => {
    expect(moveCursor({ e: 1, d: 1 }, 'ArrowRight', false, 3, 7)).toEqual({ e: 1, d: 2 });
    expect(moveCursor({ e: 0, d: 0 }, 'ArrowUp', false, 3, 7)).toEqual({ e: 0, d: 0 });
    expect(moveCursor({ e: 2, d: 6 }, 'ArrowDown', false, 3, 7)).toEqual({ e: 2, d: 6 });
    expect(moveCursor({ e: 2, d: 6 }, 'ArrowRight', false, 3, 7)).toEqual({ e: 2, d: 6 });
  });

  it('jumps to the edge with Ctrl and to the row ends with Home/End', () => {
    expect(moveCursor({ e: 1, d: 3 }, 'ArrowLeft', true, 3, 7)).toEqual({ e: 1, d: 0 });
    expect(moveCursor({ e: 1, d: 3 }, 'ArrowDown', true, 3, 7)).toEqual({ e: 2, d: 3 });
    expect(moveCursor({ e: 1, d: 3 }, 'Home', false, 3, 7)).toEqual({ e: 1, d: 0 });
    expect(moveCursor({ e: 1, d: 3 }, 'End', false, 3, 7)).toEqual({ e: 1, d: 6 });
  });

  it('ignores other keys', () => {
    expect(moveCursor({ e: 0, d: 0 }, 'a', false, 3, 7)).toBeNull();
  });
});

describe('rect', () => {
  it('spans two corners whichever way round', () => {
    const r = rect({ e: 3, d: 5 }, { e: 1, d: 2 });
    expect(r).toEqual({ e0: 1, e1: 3, d0: 2, d1: 5 });
    expect(inRect(r, 2, 4)).toBeTrue();
    expect(inRect(r, 0, 4)).toBeFalse();
  });
});

describe('resolveShiftCode', () => {
  const shifts = [shift('early', 'F', 'Früh'), shift('late', 'S', 'Spät'), shift('night', 'N'), shift('fd', 'FD')];

  it('takes a code no other starts with at once, ignoring case', () => {
    expect(resolveShiftCode('s', shifts)).toEqual({ kind: 'shift', shift: shifts[1] });
    expect(resolveShiftCode('N', shifts)).toEqual({ kind: 'shift', shift: shifts[2] });
  });

  it('waits when a longer code starts the same way', () => {
    expect(resolveShiftCode('f', shifts)).toEqual({ kind: 'pending', shift: shifts[0] });
    expect(resolveShiftCode('fd', shifts)).toEqual({ kind: 'shift', shift: shifts[3] });
  });

  it('knows an unknown code', () => {
    expect(resolveShiftCode('x', shifts)).toEqual({ kind: 'none' });
    expect(resolveShiftCode('', shifts)).toEqual({ kind: 'none' });
  });
});

describe('isCodeKey', () => {
  const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods });
  it('accepts letters and digits only without a shortcut modifier', () => {
    expect(isCodeKey(key('f'))).toBeTrue();
    expect(isCodeKey(key('2'))).toBeTrue();
    expect(isCodeKey(key('c', { ctrlKey: true }))).toBeFalse();
    expect(isCodeKey(key('-'))).toBeFalse();
    expect(isCodeKey(key('Enter'))).toBeFalse();
  });
});
