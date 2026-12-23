import { TestBed } from '@angular/core/testing';

import { ContextMenuComponent } from './context-menu.component';
import { ContextMenuService } from './context-menu.service';

describe('ContextMenuComponent', () => {
  it('opened in a lower corner, stays inside the window', () => {
    const fixture = TestBed.createComponent(ContextMenuComponent);
    const event = new MouseEvent('contextmenu', { clientX: window.innerWidth - 5, clientY: window.innerHeight - 5 });
    TestBed.inject(ContextMenuService).open(event, Array.from({ length: 8 }, (_, i) => ({ label: `Item ${i}` })));
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();

    const box = (fixture.nativeElement.querySelector('[role="menu"]') as HTMLElement).getBoundingClientRect();
    expect(box.right).toBeLessThanOrEqual(window.innerWidth);
    expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
    TestBed.inject(ContextMenuService).close();
    fixture.nativeElement.remove();
  });

  it('opens a sub menu in place, goes back, and runs what is chosen there', () => {
    const fixture = TestBed.createComponent(ContextMenuComponent);
    const chosen: string[] = [];
    TestBed.inject(ContextMenuService).open(new MouseEvent('contextmenu'), [
      { label: 'Workstation', testId: 'parent', children: [{ label: 'Ward A', testId: 'child', action: () => chosen.push('a') }] },
    ]);
    fixture.detectChanges();
    const click = (id: string) => {
      (fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement).click();
      fixture.detectChanges();
    };

    click('parent');
    expect(fixture.nativeElement.querySelector('[data-testid="child"]')).not.toBeNull();
    click('context-menu-back');
    expect(fixture.nativeElement.querySelector('[data-testid="child"]')).toBeNull();
    click('parent');
    click('child');
    expect(chosen).toEqual(['a']);
    expect(fixture.nativeElement.querySelector('[role="menu"]')).toBeNull();
  });
});
