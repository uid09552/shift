import { TestBed, fakeAsync, tick } from '@angular/core/testing';

import { UNDO_HISTORY, UNDO_TOAST_MS, UndoService, UndoToast } from './undo.service';

describe('UndoService', () => {
  let undo: UndoService;
  let toast: UndoToast | null;

  beforeEach(() => {
    undo = TestBed.inject(UndoService);
    undo.toast$.subscribe((t) => (toast = t));
  });

  afterEach(() => undo.clear());

  it('offers the edit just made, then hides the toast after a few seconds', fakeAsync(() => {
    undo.push({ label: 'Shift moved', undo: () => {} });
    expect(toast?.label).toBe('Shift moved');
    expect(toast?.state).toBe('ready');
    tick(UNDO_TOAST_MS);
    expect(toast).toBeNull();
    expect(undo.canUndo).toBeTrue(); // Ctrl+Z still reaches it
  }));

  it('undoes the newest edit first', async () => {
    const done: string[] = [];
    undo.push({ label: 'first', undo: () => { done.push('first'); } });
    undo.push({ label: 'second', undo: () => { done.push('second'); } });
    expect(await undo.undoLast()).toBeTrue();
    expect(await undo.undoLast()).toBeTrue();
    expect(await undo.undoLast()).toBeFalse();
    expect(done).toEqual(['second', 'first']);
  });

  it('undoes an edit once only', async () => {
    let calls = 0;
    undo.push({ label: 'Shift moved', undo: () => { calls++; } });
    const entry = toast!.entry;
    await undo.undo(entry);
    await undo.undo(entry);
    expect(calls).toBe(1);
    expect(toast?.state).toBe('undone');
  });

  it('waits for the write and says when it failed', async () => {
    undo.push({ label: 'Shift moved', undo: () => Promise.reject(new Error('409')) });
    expect(await undo.undoLast()).toBeFalse();
    expect(toast?.state).toBe('failed');
  });

  it('treats a resolved false as not undone', async () => {
    undo.push({ label: 'Shift moved', undo: () => Promise.resolve(false) });
    expect(await undo.undoLast()).toBeFalse();
    expect(toast?.state).toBe('failed');
  });

  it(`keeps the last ${UNDO_HISTORY} edits`, async () => {
    const done: number[] = [];
    for (let i = 0; i < UNDO_HISTORY + 3; i++) undo.push({ label: `${i}`, undo: () => { done.push(i); } });
    while (await undo.undoLast());
    expect(done.length).toBe(UNDO_HISTORY);
    expect(done[done.length - 1]).toBe(3);
  });

  it('forgets a closed page’s edits, and only those', () => {
    undo.push({ label: 'a', scope: 'schedule', undo: () => {} });
    undo.push({ label: 'b', scope: 'scheduler', undo: () => {} });
    undo.clear('scheduler');
    expect(toast).toBeNull();
    expect(undo.canUndo).toBeTrue();
    undo.clear('schedule');
    expect(undo.canUndo).toBeFalse();
  });
});
