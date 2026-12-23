import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { firstValueFrom, of } from 'rxjs';

import { ALL_EMPLOYEES } from '../../../shared/services/employee.service';
import { KalenderComponent } from './kalender.component';
import { ScheduleKeyboard } from './schedule-keyboard.service';
import { formatDate } from './roster-cell';
import { UndoService } from '../../../shared/services/undo.service';

/**
 * Real services, fake backend: the page's own requests are answered here, and
 * whatever else its children ask for is left unanswered.
 */
describe('KalenderComponent', () => {
  let fixture: ComponentFixture<KalenderComponent>;
  let http: HttpTestingController;

  const anna = {
    id: 'e1', name: 'Anna Berg', email: 'anna@clinic.test', weekly_working_hours: null,
    effective_weekly_working_hours: 40, available_shifts: [], capabilities: [],
  };
  const query = (sel: string): HTMLElement | null => fixture.nativeElement.querySelector(sel);
  const pending = (path: string, method = 'GET'): TestRequest[] =>
    http.match((r) => r.method === method && r.url.endsWith(path));

  function open(queryParams: Record<string, string> = {}) {
    const params = convertToParamMap(queryParams);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: params }, queryParamMap: of(params) } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KalenderComponent);
    fixture.detectChanges();
    const team = pending('/employees');
    // Every employee: a cut-off page would leave people out of the roster.
    expect(team.every((r) => r.request.params.get('limit') === String(ALL_EMPLOYEES))).toBeTrue();
    team.forEach((r) => r.flush({ data: [anna], total: 1 }));
    pending('/shifts').forEach((r) => r.flush([]));
    pending('/workstations').forEach((r) => r.flush([]));
  }

  /** The roster is fetched together with the closures; both must answer. */
  function answerRoster(plans: unknown[]) {
    pending('/confirmed-shift-plans').forEach((r) => r.flush({ data: plans, total: plans.length }));
    http
      .match((r) => r.url.includes('/workstation-unavailabilities'))
      .filter((r) => !r.cancelled) // the failed attempt's half, dropped with it
      .forEach((r) => r.flush([]));
  }

  beforeEach(() => spyOn(console, 'error')); // the page logs each failure for developers

  it('shows a load error, not an empty roster, when the roster fails to load', () => {
    open();
    pending('/confirmed-shift-plans').forEach((r) => r.flush({ error: 'boom' }, { status: 500, statusText: 'Server Error' }));
    fixture.detectChanges();
    expect(query('[data-testid="load-error"]')?.textContent).toContain('roster for this period could not be loaded');
  });

  it('loads the roster again on retry', () => {
    open();
    pending('/confirmed-shift-plans').forEach((r) => r.flush(null, { status: 0, statusText: '' }));
    fixture.detectChanges();
    (query('[data-testid="load-error-retry"] button') as HTMLButtonElement).click();
    answerRoster([]);
    fixture.detectChanges();
    expect(query('[data-testid="load-error"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Anna Berg');
  });

  it('gives the grid the height the page frame leaves, with no guessed limit', () => {
    open();
    answerRoster([]);
    fixture.detectChanges();
    const scroll = query('[data-testid="schedule-scroll"]') as HTMLElement;
    expect(getComputedStyle(scroll).flexGrow).toBe('1');
    expect(getComputedStyle(scroll).flexBasis).toBe('0px');
    expect(scroll.className).toContain('overflow-auto');
    expect(scroll.className).toContain('min-h-[24rem]');
    expect(scroll.className).not.toContain('max-h');
    expect(query('[data-testid="schedule-card"]')?.className).toContain('flex-1');
    expect(getComputedStyle(fixture.nativeElement).flexDirection).toBe('column'); // the frame
    expect(scroll.querySelector('table')).not.toBeNull();
  });

  it('renders the grouped grid inside the same scroll area, with no box of its own', () => {
    open();
    answerRoster([]);
    fixture.componentInstance.store.groupMode = 'workstation';
    fixture.detectChanges();
    const grouped = query('[data-testid="schedule-scroll"] app-grouped-plan-view') as HTMLElement;
    expect(grouped).not.toBeNull();
    expect(grouped.querySelector('[class*="overflow"]')).toBeNull();
  });

  it('lets the Day view fill the frame in place of the grid', () => {
    open();
    answerRoster([]);
    fixture.componentInstance.store.viewMode = 'day';
    fixture.detectChanges();
    const day = query('[data-testid="schedule-card"] > app-day-view') as HTMLElement;
    expect(day.classList).toContain('framed');
    expect(day.classList).toContain('flex-1');
    expect(query('[data-testid="schedule-scroll"]')).toBeNull();
  });

  it("keeps the assignment and shows the server's reason when a delete is refused", () => {
    open();
    answerRoster([]);
    const store = fixture.componentInstance.store;
    const plan = { id: 'p1', employee_id: 'e1', date: '2026-10-26' } as never;
    store.planMap.set('e1', new Map([['2026-10-26', plan]]));

    fixture.componentInstance.editor.remove('e1', '2026-10-26');
    pending('/confirmed-shift-plans/p1', 'DELETE').forEach((r) =>
      r.flush({ error: 'October 2026 is locked' }, { status: 403, statusText: 'Forbidden' }),
    );
    fixture.detectChanges();

    expect(query('[data-testid="error-notice"]')?.textContent).toContain('October 2026 is locked');
    expect(store.planMap.get('e1')?.get('2026-10-26')).toBe(plan);
  });

  describe('undo instead of confirming', () => {
    const entry = {
      id: 'p1', employee_id: 'e1', date: '2026-10-26', shift_id: 's1', workstation_id: 'w1',
      is_present: true, absence_type: null, creation_type: 'manual', created_at: '', updated_at: '',
    };

    afterEach(() => TestBed.inject(UndoService).clear());

    it('removes an entry at once, and the undo writes it back marked as an undo', async () => {
      open();
      answerRoster([]);
      const store = fixture.componentInstance.store;
      store.putPlans([entry]);
      const undo = TestBed.inject(UndoService);

      const removing = fixture.componentInstance.editor.remove('e1', '2026-10-26');
      const del = http.expectOne((r) => r.method === 'DELETE' && r.url.endsWith('/confirmed-shift-plans/p1'));
      expect(del.request.headers.has('X-Change-Source')).toBeFalse();
      del.flush({ deleted: true });
      expect(await removing).toBeTrue();
      expect(store.plan('e1', '2026-10-26')).toBeUndefined();
      expect(undo.canUndo).toBeTrue();

      const undoing = undo.undoLast();
      const post = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/employees/e1/confirmed-shift-plans'));
      expect(post.request.headers.get('X-Change-Source')).toBe('undo');
      expect(post.request.body).toEqual(jasmine.objectContaining({ date: '2026-10-26', shift_id: 's1', workstation_id: 'w1', is_present: true }));
      post.flush({ ...entry, id: 'p2' });
      expect(await undoing).toBeTrue();
      expect(store.plan('e1', '2026-10-26')?.id).toBe('p2');
    });

    it('changes a shift without asking and undoes it back to the old shift', async () => {
      open();
      answerRoster([]);
      const store = fixture.componentInstance.store;
      store.putPlans([entry]);
      const undo = TestBed.inject(UndoService);
      const day = { date: new Date(2026, 9, 26), label: '', dayNum: 26, isToday: false };

      const setting = fixture.componentInstance.editor.setShift('e1', day, 's2');
      const put = http.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/confirmed-shift-plans/p1'));
      expect(put.request.body).toEqual({ shift_id: 's2' });
      put.flush({ ...entry, shift_id: 's2' });
      expect(await setting).toBeTrue();

      const undoing = undo.undoLast();
      const back = http.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/confirmed-shift-plans/p1'));
      expect(back.request.headers.get('X-Change-Source')).toBe('undo');
      expect(back.request.body).toEqual(jasmine.objectContaining({ shift_id: 's1', workstation_id: 'w1' }));
      back.flush(entry);
      expect(await undoing).toBeTrue();
      expect(store.plan('e1', '2026-10-26')?.shift_id).toBe('s1');
    });
  });

  it('opens the Day view on the day a `?date=` link names', () => {
    open({ date: '2026-11-05' });
    const component = fixture.componentInstance.store;
    expect(component.viewMode).toBe('day');
    expect(component.anchorDate.getFullYear()).toBe(2026);
    expect(component.anchorDate.getMonth()).toBe(10);
    expect(component.anchorDate.getDate()).toBe(5);
  });

  it('ignores a `?date=` that is no date and opens the week', () => {
    open({ date: 'junk' });
    expect(fixture.componentInstance.store.viewMode).toBe('week');
    TestBed.resetTestingModule();
    open({ date: '2026-02-30' });
    expect(fixture.componentInstance.store.viewMode).toBe('week');
  });

  describe('saved views and filters', () => {
    const ben = { ...anna, id: 'e2', name: 'Ben Ott', email: 'ben@clinic.test', capabilities: [{ id: 'c1', name: 'ICU care' }] };
    const plan = (employee_id: string, date: string, workstation_id: string) => ({
      id: `${employee_id}-${date}`, employee_id, date, shift_id: 's1', workstation_id, is_present: true, absence_type: null, creation_type: 'manual',
    });

    function openWithTwo(queryParams: Record<string, string> = {}) {
      const params = convertToParamMap(queryParams);
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: params }, queryParamMap: of(params) } },
        ],
      });
      http = TestBed.inject(HttpTestingController);
      fixture = TestBed.createComponent(KalenderComponent);
      fixture.detectChanges();
      pending('/employees').forEach((r) => r.flush({ data: [anna, ben], total: 2 }));
      pending('/shifts').forEach((r) => r.flush([{ id: 's1', name: 'Early', short_name: 'E', color: '#3B82F6', weekday_times: [] }]));
      pending('/workstations').forEach((r) => r.flush([
        { id: 'w1', name: 'ICU', available: true, active_shift_ids: ['s1'], priority: 'high', min_employees: 1, max_employees: null },
        { id: 'w2', name: 'Ward A', available: true, active_shift_ids: ['s1'], priority: 'low', min_employees: 1, max_employees: null },
      ]));
      fixture.detectChanges();
      const monday = formatDate(fixture.componentInstance.store.days[0].date);
      answerRoster([plan('e1', monday, 'w1'), plan('e2', monday, 'w2')]);
      fixture.detectChanges();
    }
    const names = () => fixture.componentInstance.store.employees.map((e) => e.name);

    it("opens with the user's default view and narrows the grid to it", () => {
      openWithTwo();
      expect(names()).toEqual(['Anna Berg', 'Ben Ott']);
      pending('/saved-views').forEach((r) =>
        r.flush({
          page: 'schedule',
          views: [{ id: 'v1', page: 'schedule', name: 'Ward A', shared: false, mine: true, owner_name: null, filters: { workstations: ['w2'] }, created_at: '', updated_at: '' }],
          default_view_id: 'v1',
          last_view_id: null,
        }),
      );
      fixture.detectChanges();
      expect(names()).toEqual(['Ben Ott']);
      expect(query('[data-testid="schedule-views"]')!.textContent).toContain('Ward A');
    });

    it('filters by capability, together with the header search', () => {
      openWithTwo();
      fixture.componentInstance.store.applyViewState({ ...fixture.componentInstance.store.viewState, capabilities: ['c1'] });
      expect(names()).toEqual(['Ben Ott']);
      fixture.componentInstance.store.filterEmployees('anna');
      expect(names()).toEqual([]);
      fixture.componentInstance.store.applyViewState({ ...fixture.componentInstance.store.viewState, capabilities: [] });
      expect(names()).toEqual(['Anna Berg']);
    });

    it('does not let a saved default override a link that names the view', () => {
      openWithTwo({ view: 'month' });
      pending('/saved-views').forEach((r) =>
        r.flush({
          page: 'schedule',
          views: [{ id: 'v1', page: 'schedule', name: 'Ward A', shared: false, mine: true, owner_name: null, filters: { workstations: ['w2'] }, created_at: '', updated_at: '' }],
          default_view_id: 'v1',
          last_view_id: null,
        }),
      );
      fixture.detectChanges();
      expect(fixture.componentInstance.store.viewMode).toBe('month');
      expect(fixture.componentInstance.store.filters.workstations).toEqual([]);
    });

    it("opens the weekly roster's links: one workstation or shift, in its week, with the filters", () => {
      openWithTwo({ group: 'workstation', week: '2026-03-04', workstations: 'w2', shifts: 's1' });
      const store = fixture.componentInstance.store;
      expect([store.viewMode, store.groupMode, formatDate(store.days[0].date)]).toEqual(['week', 'workstation', '2026-03-02']);
      expect(store.workstationRows.map((r) => r.key)).toEqual(['w2']);
      expect(names()).toEqual(['Ben Ott']);
      expect(store.linkedView).toBeTrue();

      store.setGroupMode('shift');
      expect(store.shiftRows.map((r) => [r.key, r.total, ...r.stations.map((s) => s.key)])).toEqual([['s1', 1, 'w2']]);
    });

    it('counts against no minimum when a filter hides people', () => {
      openWithTwo({ group: 'workstation' });
      const store = fixture.componentInstance.store;
      const bucket = () => store.workstationRows[0].cells[0].buckets[0];
      expect(bucket().required).toBe(1);
      store.filterEmployees('anna');
      expect(bucket().required).toBe(0);
    });

    it("opens the replacement dialog for the command palette's link", () => {
      openWithTwo({ replace: 'e2', on: '2026-11-18' });
      expect(fixture.componentInstance.store.replacementRequest).toEqual({ employeeId: 'e2', date: '2026-11-18' });
      expect(formatDate(fixture.componentInstance.store.anchorDate)).toBe('2026-11-18');
    });
  });

  describe('duties', () => {
    it('marks on-call and standby duties in the cell and records a call-in', () => {
      open();
      const monday = formatDate(fixture.componentInstance.store.days[0].date);
      fixture.componentInstance.store.shifts = [
        { id: 'oc', name: 'Night on call', short_name: 'OC', color: '#6366F1', order: 1, duty_type: 'on_call', weekday_times: [] },
      ] as never;
      answerRoster([{ id: 'p1', employee_id: 'e1', date: monday, shift_id: 'oc', workstation_id: null, is_present: true, absence_type: null, creation_type: 'manual' }]);
      fixture.detectChanges();
      expect(query('[data-testid="duty-badge-on_call"]')?.textContent).toContain('On call');

      fixture.componentInstance.editor.openCallIn('e1', monday);
      http.expectOne((r) => r.url.endsWith('/call-ins') && r.method === 'GET').flush([]);
      fixture.componentInstance.editor.callIn!.minutes = 45;
      fixture.componentInstance.editor.saveCallIn();
      const put = http.expectOne((r) => r.url.endsWith('/call-ins') && r.method === 'PUT');
      expect(put.request.body).toEqual({ employee_id: 'e1', date: monday, minutes: 45, note: null });
      put.flush({ ...put.request.body, recorded_by: 'p' });
      expect(fixture.componentInstance.editor.callIn).toBeNull();
      expect(fixture.componentInstance.store.notice).toContain('45 min');
    });
  });

  describe('keyboard editing', () => {
    const SHIFTS = [
      { id: 's1', name: 'Early', short_name: 'F', color: '#10B981', order: 1, weekday_times: [] },
      { id: 's2', name: 'Late', short_name: 'S', color: '#F59E0B', order: 2, weekday_times: [] },
    ];
    const cellOf = (day: number) =>
      query(`[data-testid="schedule-cell-e1-${formatDate(fixture.componentInstance.store.days[day].date)}"]`) as HTMLElement;
    const press = (el: HTMLElement, key: string, init: KeyboardEventInit = {}) =>
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    const writes = (method: string) =>
      http.match((r) => r.method === method && r.url.includes('confirmed-shift-plans'));

    function openEditable(plans: unknown[] = []) {
      open();
      const store = fixture.componentInstance.store;
      store.shifts = SHIFTS as never;
      store.canPlan = true;
      answerRoster(plans);
      fixture.detectChanges();
    }

    afterEach(() => TestBed.inject(UndoService).clear());

    it('has one cell in the tab order and moves the cursor with the arrow keys', () => {
      openEditable();
      expect(cellOf(0).getAttribute('tabindex')).toBe('0');
      expect(cellOf(1).getAttribute('tabindex')).toBe('-1');
      expect(query('table')?.getAttribute('role')).toBe('grid');

      press(cellOf(0), 'ArrowRight');
      fixture.detectChanges();
      expect(cellOf(1).getAttribute('tabindex')).toBe('0');
      expect(cellOf(0).getAttribute('tabindex')).toBe('-1');
    });

    it('selects a range with Shift and the arrow keys', () => {
      openEditable();
      press(cellOf(0), 'ArrowRight', { shiftKey: true });
      press(cellOf(1), 'ArrowRight', { shiftKey: true });
      fixture.detectChanges();
      expect(cellOf(0).classList).toContain('cell-in-range');
      expect(cellOf(2).classList).toContain('cell-in-range');
      expect(cellOf(3).classList).not.toContain('cell-in-range');
    });

    it('assigns the shift whose code is typed', async () => {
      openEditable();
      const day = formatDate(fixture.componentInstance.store.days[0].date);
      press(cellOf(0), 'f');
      const [post] = writes('POST');
      expect(post.request.body).toEqual(jasmine.objectContaining({ shift_id: 's1', date: day, is_present: true }));
      post.flush({ id: 'p1', employee_id: 'e1', date: day, shift_id: 's1', workstation_id: null, is_present: true, absence_type: null, creation_type: 'manual', created_at: '', updated_at: '' });
      await fixture.whenStable();
      expect(fixture.componentInstance.store.plan('e1', day)?.shift_id).toBe('s1');
    });

    it('assigns a typed code to every cell of the range, as one undoable edit', async () => {
      openEditable();
      press(cellOf(0), 'ArrowRight', { shiftKey: true });
      press(cellOf(1), 's');
      const posts = writes('POST');
      expect(posts.length).toBe(2);
      posts.forEach((r, i) => r.flush({
        id: `p${i}`, employee_id: 'e1', date: r.request.body.date, shift_id: 's2', workstation_id: null,
        is_present: true, absence_type: null, creation_type: 'manual', created_at: '', updated_at: '',
      }));
      await fixture.whenStable();
      const toast = await firstValueFrom(TestBed.inject(UndoService).toast$);
      expect(toast?.label).toContain('2 entries changed');
    });

    it('sets a day off with the minus key and clears with Delete', async () => {
      const day = () => formatDate(fixture.componentInstance.store.days[0].date);
      openEditable();
      press(cellOf(0), '-');
      const [post] = writes('POST');
      expect(post.request.body).toEqual(jasmine.objectContaining({ shift_id: null, is_present: false, absence_type: 'free', date: day() }));
      post.flush({ id: 'p9', employee_id: 'e1', date: day(), shift_id: null, workstation_id: null, is_present: false, absence_type: 'free', creation_type: 'manual', created_at: '', updated_at: '' });
      await fixture.whenStable();
      fixture.detectChanges();

      press(cellOf(0), 'Delete');
      writes('DELETE').forEach((r) => r.flush(null));
      await fixture.whenStable();
      expect(fixture.componentInstance.store.plan('e1', day())).toBeUndefined();
    });

    it('copies a cell and pastes it on another day', async () => {
      const store = () => fixture.componentInstance.store;
      openEditable();
      const monday = formatDate(store().days[0].date);
      const tuesday = formatDate(store().days[1].date);
      store().putPlans([{ id: 'p1', employee_id: 'e1', date: monday, shift_id: 's1', workstation_id: 'w1', is_present: true, absence_type: null, creation_type: 'manual', created_at: '', updated_at: '' }]);
      fixture.detectChanges();

      press(cellOf(0), 'c', { ctrlKey: true });
      press(cellOf(0), 'ArrowRight');
      press(cellOf(1), 'v', { ctrlKey: true });
      const [post] = writes('POST');
      expect(post.request.body).toEqual(jasmine.objectContaining({ shift_id: 's1', workstation_id: 'w1', date: tuesday }));
      post.flush({ id: 'p2', employee_id: 'e1', date: tuesday, shift_id: 's1', workstation_id: 'w1', is_present: true, absence_type: null, creation_type: 'manual', created_at: '', updated_at: '' });
      await fixture.whenStable();
    });

    it('opens the shortcut list with ? and names a shift code in it', () => {
      openEditable();
      press(cellOf(0), '?');
      fixture.detectChanges();
      expect(fixture.debugElement.injector.get(ScheduleKeyboard).helpOpen).toBeTrue();
      expect(query('[data-testid="schedule-keys-dialog"]')?.textContent).toContain('Early');
    });

    it('lets a viewer move and copy, but not change the roster', () => {
      open();
      fixture.componentInstance.store.shifts = SHIFTS as never;
      fixture.componentInstance.store.canPlan = false;
      answerRoster([]);
      fixture.detectChanges();
      press(cellOf(0), 'f');
      press(cellOf(0), '-');
      expect(writes('POST').length).toBe(0);
    });
  });
});
