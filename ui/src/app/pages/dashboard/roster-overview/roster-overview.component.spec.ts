import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Route } from '@angular/router';

import { routes } from '../../../app.routes';
import { GlobalSearchService } from '../../../shared/services/global-search.service';
import { UndoService } from '../../../shared/services/undo.service';
import { formatDate, getMonday } from '../../planner/kalender/roster-cell';
import { RosterOverviewComponent } from './roster-overview.component';

describe('RosterOverviewComponent', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<RosterOverviewComponent>;
  const today = formatDate(new Date());
  const times = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: '06:00:00', end_time: '14:00:00', min_employees: 1 }));
  const shift = { id: 's1', name: 'Early', short_name: 'E', color: '#3B82F6', order: 1, break_minutes: 0, weekday_times: times };
  const ward = { id: 'w1', name: 'Ward A', available: true, active_shift_ids: ['s1'], priority: 'medium', min_employees: 2, required_capabilities: [{ id: 'c1', name: 'ICU' }] };
  const person = (id: string, name: string) => ({ id, name, email: '', effective_weekly_working_hours: 40, available_shifts: [], capabilities: [] });
  const row = { id: 'p1', employee_id: 'e1', date: today, shift_id: 's1', workstation_id: 'w1', is_present: true, absence_type: null, creation_type: 'manual' };

  const get = (path: string) => http.match((r) => r.method === 'GET' && r.url.endsWith(path)).filter((r) => !r.cancelled);
  const answer = (path: string, body: object) => get(path).forEach((r) => r.flush(body));
  const el = (testid: string) => fixture.nativeElement.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;

  function answerPeriod(plans: object[] = [row]) {
    answer('/confirmed-shift-plans', { data: plans, total: plans.length });
    answer('/workstation-unavailabilities', []);
    answer('/open-shifts', []);
    fixture.detectChanges();
  }

  function open(role: string, address: Record<string, string> = {}) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(address) } } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(RosterOverviewComponent);
    fixture.detectChanges();
    answer('/employees', { data: [person('e1', 'Anna'), person('e2', 'Ben')], total: 2 });
    answer('/shifts', [shift]);
    answer('/workstations', [ward]);
    answer('/self', { roles: [role] });
    fixture.detectChanges();
  }

  async function settle() {
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  }

  it('is the page at /', () => {
    const shell = routes.find((r) => r.path === '')!;
    expect(shell.children!.find((r: Route) => r.path === '' && r.pathMatch === 'full')?.component).toBe(RosterOverviewComponent);
  });

  it('shows the week as a tree with staffing and open slots', () => {
    open('shift-planner');
    answerPeriod();
    expect(el('roster-station-w1')!.textContent).toContain('1/14 staffed');
    expect(el('roster-person-e1')!.textContent).toContain('E 06–14');
    expect(el('roster-open-w1|s1')!.textContent).toContain('Requires ICU');
    expect(el('roster-kpi-gaps')!.textContent).toContain('13');
  });

  it('opens and closes a workstation', () => {
    open('shift-planner');
    answerPeriod();
    (el('roster-station-w1')!.querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el('roster-shift-w1|s1')).toBeNull();
  });

  it('follows the header search', () => {
    open('shift-planner');
    answerPeriod();
    TestBed.inject(GlobalSearchService).setSearchTerm('nobody like this');
    fixture.detectChanges();
    expect(el('roster-tree')).toBeNull();
    expect(el('empty-state')).not.toBeNull();
  });

  it('counts filled seats on the workstation row, so a surplus never looks like a full day', () => {
    open('shift-planner');
    answerPeriod([row, { ...row, id: 'p2', employee_id: 'e2' }]);
    const cells = [...el('roster-station-w1')!.querySelectorAll('td')].map((c) => c.textContent!.trim());
    expect(cells.filter((c) => c === '2/2').length).toBe(1);
  });

  it('links workstation, shift and person to their own views, with period and filters', () => {
    open('shift-planner', { capability: 'c1', show: 'all' });
    answerPeriod([row]);
    const page = fixture.componentInstance;
    const week = formatDate(getMonday(new Date()));
    const href = (testid: string) => {
      const url = new URL(el(testid)!.getAttribute('href')!, 'http://x');
      return [url.pathname, Object.fromEntries(url.searchParams)];
    };
    expect(href('roster-link-station-w1')).toEqual(['/kalender', { group: 'workstation', week, workstations: 'w1', capabilities: 'c1' }]);
    expect(href('roster-link-shift-w1|s1')).toEqual(['/kalender', { group: 'shift', week, shifts: 's1', capabilities: 'c1' }]);

    page.filter = { ...page.filter, capabilityId: '', stationId: 'w1', shiftId: 's1' };
    page.applyFilter();
    fixture.detectChanges();
    expect(href('roster-link-station-w1')[1]).toEqual({ group: 'workstation', week, workstations: 'w1', shifts: 's1' });
    expect(href('roster-link-shift-w1|s1')[1]).toEqual({ group: 'shift', week, workstations: 'w1', shifts: 's1' });
    expect(href('roster-link-person-e1')).toEqual(['/employee-calendar', { employeeId: 'e1', month: today.substring(0, 7) }]);
  });

  it('opens with the period and filters of its address', () => {
    open('shift-planner', { view: 'day', date: '2026-03-05', station: 'w1', q: 'early' });
    expect(http.match((r) => r.url.endsWith('/confirmed-shift-plans') && r.params.get('from_date') === '2026-03-05').length).toBe(1);
    expect(fixture.componentInstance.filter).toEqual({ stationId: 'w1', shiftId: '', capabilityId: '', show: 'all', search: 'early' });
  });

  it('shows the filters of its address in the dropdowns, although their options load later', async () => {
    open('shift-planner', { station: 'w1', shift: 's1' });
    answerPeriod();
    await settle();
    expect((el('roster-filter-station') as HTMLSelectElement).value).toBe('w1');
    expect((el('roster-filter-shift') as HTMLSelectElement).value).toBe('s1');
  });

  it("clears the header's term when leaving, so it does not filter the next page", () => {
    open('shift-planner');
    answerPeriod();
    const search = TestBed.inject(GlobalSearchService);
    search.setSearchTerm('Ward');
    fixture.destroy();
    expect(search.currentTerm).toBe('');
  });

  it('tells a viewer nothing about gaps', () => {
    open('shift-viewer');
    expect(get('/open-shifts').length).toBe(0);
    answerPeriod();
    expect(el('roster-person-e1')).not.toBeNull();
    expect(el('roster-open-w1|s1')).toBeNull();
    expect(el('roster-kpi-gaps')).toBeNull();
    expect(el('roster-filter-show')).toBeNull();
  });

  it('assigns someone the server allows, at once, and can undo it', async () => {
    open('shift-planner');
    answerPeriod();
    el(`roster-assign-w1|s1-${today}`)!.click();
    fixture.detectChanges();
    const ask = http.expectOne((r) => r.url.endsWith('/open-shifts/candidates'));
    expect(ask.request.params.get('date')).toBe(today);
    ask.flush([
      { employee_id: 'e1', eligible: false, reasons: ['Already working that day'] },
      { employee_id: 'e2', eligible: true, reasons: [] },
    ]);
    fixture.detectChanges();
    expect(el('assign-slot-e1')).toBeNull();
    expect(el('assign-slot-dialog')!.textContent).toContain('Already working that day');

    (el('assign-slot-e2')!.querySelector('button') as HTMLButtonElement).click();
    const write = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/employees/e2/confirmed-shift-plans'));
    expect(write.request.body).toEqual({ shift_id: 's1', workstation_id: 'w1', is_present: true, creation_type: 'manual', date: today });
    write.flush({ ...row, id: 'p2', employee_id: 'e2' });
    await settle();
    expect(el('assign-slot-dialog')).toBeNull();
    expect(el('roster-person-e2')).not.toBeNull();
    expect(el(`roster-assign-w1|s1-${today}`)).toBeNull();

    const undone = TestBed.inject(UndoService).undoLast();
    const removal = http.expectOne((r) => r.method === 'DELETE' && r.url.endsWith('/confirmed-shift-plans/p2'));
    expect(removal.request.headers.get('X-Change-Source')).toBe('undo');
    removal.flush({ deleted: true });
    expect(await undone).toBeTrue();
    fixture.detectChanges();
    expect(el('roster-person-e2')).toBeNull();
  });

  it('keeps the dialog open with the reason when the write is refused', async () => {
    open('shift-planner');
    answerPeriod();
    el(`roster-assign-w1|s1-${today}`)!.click();
    fixture.detectChanges();
    http.expectOne((r) => r.url.endsWith('/open-shifts/candidates')).flush([{ employee_id: 'e2', eligible: true, reasons: [] }]);
    fixture.detectChanges();
    (el('assign-slot-e2')!.querySelector('button') as HTMLButtonElement).click();
    http.expectOne((r) => r.method === 'POST').flush({ error: 'Month is locked' }, { status: 409, statusText: 'Conflict' });
    await settle();
    expect(el('assign-slot-dialog')!.textContent).toContain('Month is locked');
  });

  it('sends an offered slot to the Open shifts page', () => {
    open('shift-planner');
    answer('/confirmed-shift-plans', { data: [], total: 0 });
    answer('/workstation-unavailabilities', []);
    answer('/open-shifts', [{ id: 'o1', date: today, shift_id: 's1', workstation_id: 'w1', status: 'open' }]);
    fixture.detectChanges();
    expect(el(`roster-assign-w1|s1-${today}`)).toBeNull();
    expect(el('roster-open-w1|s1')!.querySelector('a[href="/open-shifts"]')).not.toBeNull();
  });

  it('says so when loading failed, and tries again', () => {
    open('shift-planner');
    get('/confirmed-shift-plans').forEach((r) => r.flush(null, { status: 500, statusText: 'x' }));
    fixture.detectChanges();
    const retry = el('load-error-retry')!;
    (retry.querySelector('button') ?? retry).click();
    answerPeriod();
    expect(el('roster-tree')).not.toBeNull();
  });
});
