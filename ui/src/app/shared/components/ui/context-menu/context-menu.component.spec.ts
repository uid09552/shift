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
});
