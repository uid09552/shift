import { ComponentFixture, TestBed } from '@angular/core/testing';

import { axeFindings, inDarkTheme } from '../../../testing/axe';
import { CalendarTableComponent, CalendarTableDay, CalendarTableRow, CellFixState } from './calendar-table.component';

const ANNA: CalendarTableRow = { id: 'anna', name: 'Anna' };
const DAY: CalendarTableDay = { date: new Date(2026, 8, 7), label: 'Mon', dayNum: 7, isToday: false };
const KEY = 'anna|2026-09-07';

describe('CalendarTableComponent flagged cells', () => {
  let fixture: ComponentFixture<CalendarTableComponent>;
  const q = (testid: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testid}"]`);

  function render(fixes: Map<string, CellFixState> = new Map()): void {
    fixture.componentRef.setInput('rows', [ANNA]);
    fixture.componentRef.setInput('days', [DAY]);
    fixture.componentRef.setInput('cellFixes', fixes);
    fixture.componentRef.setInput(
      'cellMap',
      new Map([
        ['anna', new Map([
          ['2026-09-07', {
            groups: [{ shiftId: 'early', shiftName: 'Early', shiftColor: '#3B82F6', employeeNames: ['Anna'] }],
            issues: [
              { severity: 'error' as const, title: 'Working on a day away', detail: 'A hard absence.' },
              { severity: 'error' as const, title: 'More than 10 hours in a day', detail: 'At most 10 h.', statute: 'ArbZG §3' },
            ],
          }],
        ])],
      ]),
    );
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({});
    fixture = TestBed.createComponent(CalendarTableComponent);
  });

  it('flags the cell and counts the findings for a screen reader', () => {
    render();
    const flag = q('cell-issue-flag') as HTMLButtonElement;
    expect(flag).toBeTruthy();
    expect(flag.getAttribute('aria-label')).toContain('2');
    expect(flag.getAttribute('aria-label')).toContain('Anna');
    expect(q('cell-issues-panel')).toBeNull();
  });

  it('shows every finding, with the law, when the cell is focused', () => {
    render();
    const td = fixture.nativeElement.querySelector('[data-issues]') as HTMLElement;
    td.dispatchEvent(new Event('focusin'));
    fixture.detectChanges();
    const text = q('cell-issues-panel')?.textContent ?? '';
    expect(text).toContain('Working on a day away');
    expect(text).toContain('More than 10 hours in a day');
    expect(text).toContain('ArbZG §3');
  });

  it('asks the page for the options when it opens, once', () => {
    const opened: string[] = [];
    fixture.componentInstance.issuesOpen.subscribe((e) => opened.push(e.row.id));
    render();
    const td = fixture.nativeElement.querySelector('[data-issues]') as HTMLElement;
    td.dispatchEvent(new Event('mouseenter'));
    td.dispatchEvent(new Event('mouseenter'));
    expect(opened).toEqual(['anna']);
  });

  it('offers the fixes it is given and reports the one chosen', () => {
    const chosen: string[] = [];
    fixture.componentInstance.fixChosen.subscribe((e) => chosen.push(e.optionId));
    render(new Map<string, CellFixState>([[KEY, [
      { id: '0', label: 'Move to Ben', hint: 'Early · Ward' },
      { id: '1', label: 'Leave empty' },
    ]]]));
    (fixture.nativeElement.querySelector('[data-issues]') as HTMLElement).dispatchEvent(new Event('focusin'));
    fixture.detectChanges();
    const buttons = fixture.nativeElement.querySelectorAll('[data-testid="cell-fix"]') as NodeListOf<HTMLButtonElement>;
    expect(Array.from(buttons).map((b) => b.textContent?.trim())).toEqual(['Move to Ben Early · Ward', 'Leave empty']);
    buttons[0].click();
    fixture.detectChanges();
    expect(chosen).toEqual(['0']);
    expect(q('cell-issues-panel')).toBeNull();
  });

  it('says so while the options load', () => {
    render(new Map<string, CellFixState>([[KEY, 'loading']]));
    (fixture.nativeElement.querySelector('[data-issues]') as HTMLElement).dispatchEvent(new Event('focusin'));
    fixture.detectChanges();
    expect(q('cell-fix')).toBeNull();
    expect(q('cell-issues-panel')?.querySelector('[role="status"]')).toBeTruthy();
  });

  it('closes on Escape and when the pointer leaves', () => {
    render();
    const td = fixture.nativeElement.querySelector('[data-issues]') as HTMLElement;
    td.dispatchEvent(new Event('focusin'));
    fixture.detectChanges();
    td.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(q('cell-issues-panel')).toBeNull();
    td.dispatchEvent(new Event('mouseenter'));
    fixture.detectChanges();
    expect(q('cell-issues-panel')).toBeTruthy();
    td.dispatchEvent(new Event('mouseleave'));
    fixture.detectChanges();
    expect(q('cell-issues-panel')).toBeNull();
  });

  it('is flat: no shadow utility for depth, no pill', () => {
    render();
    (fixture.nativeElement.querySelector('[data-issues]') as HTMLElement).dispatchEvent(new Event('focusin'));
    fixture.detectChanges();
    const panel = q('cell-issues-panel') as HTMLElement;
    expect(panel.className).not.toMatch(/\bshadow-(sm|md|lg|xl)\b/);
    expect(panel.className).not.toContain('rounded-full');
    expect((q('cell-issue-flag') as HTMLElement).className).not.toContain('rounded-full');
  });

  it('is accessible with the explanation open, contrast included, in both themes', async () => {
    render(new Map<string, CellFixState>([[KEY, [
      { id: '0', label: 'Move to Ben', hint: 'Early · Ward' },
      { id: '1', label: 'Leave empty', hint: 'The post is then below its minimum.' },
    ]]]));
    document.body.appendChild(fixture.nativeElement);
    try {
      (fixture.nativeElement.querySelector('[data-issues]') as HTMLElement).dispatchEvent(new Event('focusin'));
      fixture.detectChanges();
      // The flag and the panel are new; the shift label beside them carries a colour the planner chose.
      const mine = [q('cell-issue-flag'), q('cell-issues-panel')] as HTMLElement[];
      const check = async () => {
        const found: string[] = [];
        for (const el of mine) found.push(...(await axeFindings(el, ['critical', 'serious'])));
        return found;
      };
      expect(await check()).withContext('light').toEqual([]);
      expect(await inDarkTheme(check)).withContext('dark').toEqual([]);
    } finally {
      fixture.nativeElement.remove();
    }
  });
});
