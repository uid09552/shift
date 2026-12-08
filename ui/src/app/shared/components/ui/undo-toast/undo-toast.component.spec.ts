import { ComponentFixture, TestBed } from '@angular/core/testing';

import { UndoToastComponent } from './undo-toast.component';
import { UndoService } from '../../../services/undo.service';

describe('UndoToastComponent', () => {
  let fixture: ComponentFixture<UndoToastComponent>;
  let undo: UndoService;
  let undone: number;
  const q = (testid: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testid}"]`);
  const press = (init: KeyboardEventInit, target: EventTarget = document.body) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };
  /** Lets the undo's promise settle; the toast's own hide timer keeps the zone busy, so no whenStable. */
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  beforeEach(() => {
    fixture = TestBed.createComponent(UndoToastComponent);
    undo = TestBed.inject(UndoService);
    undone = 0;
    undo.push({ label: 'Shift moved', undo: () => { undone++; } });
    fixture.detectChanges();
  });

  afterEach(() => undo.clear());

  it('says what was done, with an Undo button, in a live region', () => {
    expect(q('undo-toast-label')?.textContent).toContain('Shift moved');
    expect(q('undo-toast-undo')?.textContent).toContain('Undo');
    expect(fixture.nativeElement.querySelector('[aria-live="polite"]')).not.toBeNull();
  });

  it('undoes on click and says so', async () => {
    q('undo-toast-undo')!.click();
    await settle();
    fixture.detectChanges();
    expect(undone).toBe(1);
    expect(q('undo-toast-label')?.textContent).toContain('Undone');
    expect(q('undo-toast-undo')).toBeNull();
  });

  it('undoes on Ctrl+Z and ⌘Z', async () => {
    expect(press({ key: 'z', ctrlKey: true }).defaultPrevented).toBeTrue();
    await settle();
    undo.push({ label: 'again', undo: () => { undone++; } });
    press({ key: 'z', metaKey: true });
    await settle();
    expect(undone).toBe(2);
  });

  it('leaves Ctrl+Z to a text field being typed in', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    try {
      expect(press({ key: 'z', ctrlKey: true }, input).defaultPrevented).toBeFalse();
      expect(undone).toBe(0);
    } finally {
      input.remove();
    }
  });

  it('ignores Ctrl+Shift+Z and a plain z', () => {
    press({ key: 'z', ctrlKey: true, shiftKey: true });
    press({ key: 'z' });
    expect(undone).toBe(0);
  });
});
