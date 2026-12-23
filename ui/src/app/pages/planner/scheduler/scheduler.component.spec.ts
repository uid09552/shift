import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { SchedulerComponent } from './scheduler.component';
import { SchedulerStore } from './scheduler.store';
import { ProposalTabComponent } from './proposal-tab/proposal-tab.component';
import { By } from '@angular/platform-browser';
import { ALL_EMPLOYEES } from '../../../shared/services/employee.service';
import { UndoService } from '../../../shared/services/undo.service';

/** Real services, fake backend; requests the test does not care about stay unanswered. */
describe('SchedulerComponent', () => {
  let fixture: ComponentFixture<SchedulerComponent>;
  let http: HttpTestingController;

  const query = (sel: string): HTMLElement | null => fixture.nativeElement.querySelector(sel);
  const pending = (path: string): TestRequest[] =>
    http.match((r) => r.method === 'GET' && r.url.endsWith(path)).filter((r) => !r.cancelled);

  beforeEach(() => {
    spyOn(console, 'error'); // the page logs each failure for developers
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(SchedulerComponent);
    fixture.detectChanges();
  });

  it('shows a load error, not "no runs yet", when its data fails to load', () => {
    pending('/employees').forEach((r) => r.flush(null, { status: 0, statusText: '' }));
    fixture.detectChanges();
    expect(query('[data-testid="load-error"]')?.textContent).toContain('could not be loaded');
  });

  it('loads every employee, since "Select all" plans exactly those it lists', () => {
    expect(pending('/employees').map((r) => r.request.params.get('limit'))).toEqual([String(ALL_EMPLOYEES)]);
  });

  it('loads everything again on retry', () => {
    pending('/employees').forEach((r) => r.flush(null, { status: 500, statusText: 'Server Error' }));
    fixture.detectChanges();
    (query('[data-testid="load-error-retry"] button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(query('[data-testid="load-error"]')).toBeNull();
    expect(pending('/employees').length).toBe(1);
  });

  describe('Runs tab', () => {
    const result = (id: string, source?: 'manual' | 'auto') =>
      ({
        id,
        creation_date: '2026-10-25T02:00:00',
        result: {
          status: 'optimal',
          objective_value: 1,
          planning_period: { start_date: '2026-11-02', end_date: '2026-11-08' },
          schedule: [],
          employee_plans: [],
          source,
        },
      }) as unknown as SchedulerStore['allResults'][number];

    const task = (id: string, source: 'manual' | 'auto') =>
      ({ id, status: 'done', source, created_at: '2026-10-25T02:00:00', updated_at: '2026-10-25T02:01:00' }) as SchedulerStore['planningTasks'][number];

    function openRuns(): void {
      const page = fixture.componentInstance.store;
      page.allResults = [result('11111111-1111-1111-1111-111111111111', 'auto'), result('22222222-2222-2222-2222-222222222222', 'manual')];
      page.planningTasks = [task('33333333-3333-3333-3333-333333333333', 'auto'), task('44444444-4444-4444-4444-444444444444', 'manual')];
      page.setTab('runs', false);
      fixture.detectChanges();
    }

    it('marks the proposals the schedule made, and only those', () => {
      openRuns();
      const rows = fixture.nativeElement.querySelectorAll('[data-testid="optimizer-proposals"] > div');
      expect(rows.length).toBe(2);
      expect(rows[0].querySelector('[data-testid="run-auto-badge"]')?.textContent).toContain('Automatic');
      expect(rows[1].querySelector('[data-testid="run-auto-badge"]')).toBeNull();
    });

    it('marks the jobs the schedule started, and only those', () => {
      openRuns();
      expect(fixture.nativeElement.querySelectorAll('[data-testid="job-auto-badge"]').length).toBe(1);
    });
  });

  describe('a calculation while it runs', () => {
    const taskUrl = '/planner/plan/t1';
    const store = () => fixture.componentInstance.store;
    const button = (id: string) => query(`[data-testid="${id}"] button`) as HTMLButtonElement;
    const answer = (body: object) => {
      http.expectOne((r) => r.url.endsWith(`${taskUrl}/status`)).flush({ task_id: 't1', ...body });
      fixture.detectChanges();
    };
    const running = (progress?: object) => answer({ status: 'running', progress });
    const plan = (id: string, extra: object = {}) => ({
      id,
      creation_date: '2026-10-25T02:00:00',
      result: {
        status: 'optimal', objective_value: 1, schedule: [], employee_plans: [],
        planning_period: { start_date: '2026-11-02', end_date: '2026-11-08' }, ...extra,
      },
    });

    beforeEach(() => {
      jasmine.clock().install();
      store().setTab('calculate', false);
      store().inputs.proposals = 3;
      store().triggerPlan();
      const start = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/planner/plan'));
      expect(start.request.body.proposals).toBe(3);
      start.flush({ task_id: 't1' });
      fixture.detectChanges();
      jasmine.clock().tick(2000);
    });
    afterEach(() => {
      store().ngOnDestroy();
      jasmine.clock().uninstall();
    });

    it('offers the current plan only once there is one', () => {
      running();
      expect(query('[data-testid="run-progress"]')?.textContent).toContain('Waiting for the planner');
      expect(button('run-use-current').disabled).toBeTrue();

      jasmine.clock().tick(2000);
      running({ phase: 'objective', has_plan: true, seats_short: 2, elapsed_seconds: 41.2, seconds_since_improvement: 7 });
      expect(query('[data-testid="run-progress-detail"]')?.textContent).toBe('41 s · 2 seats short · last improved 7 s ago');
      button('run-use-current').click();
      http.expectOne((r) => r.method === 'POST' && r.url.endsWith(`${taskUrl}/stop`)).flush(null);
      expect(store().isPlanning).toBeTrue(); // the plan is still on its way
    });

    it('cancels, and stops asking', () => {
      running();
      button('run-cancel').click();
      http.expectOne((r) => r.method === 'POST' && r.url.endsWith(`${taskUrl}/cancel`)).flush(null);
      fixture.detectChanges();
      expect(query('[data-testid="run-progress"]')).toBeNull();
      jasmine.clock().tick(10000);
      http.expectNone((r) => r.url.endsWith(`${taskUrl}/status`));
    });

    it('shows why a run failed', () => {
      answer({ status: 'failed', error_message: 'Stopped before a plan was found.' });
      expect(fixture.nativeElement.textContent).toContain('Stopped before a plan was found.');
    });

    it('opens several proposals side by side', () => {
      answer({ status: 'completed', result_id: 'r1' });
      const of3 = (id: string, proposal: string) => plan(id, { proposal, proposal_group: 't1' });
      http.expectOne((r) => r.url.endsWith('/optimized-shifts/r1')).flush(of3('r1', 'balanced'));
      expect(store().activeTab).toBe('compare');
      store().allResults = [of3('r1', 'balanced'), of3('r3', 'fairest'), of3('r2', 'wishes'), plan('old')] as never;
      store().listsChanged.next();
      fixture.detectChanges();
      const names = [...fixture.nativeElement.querySelectorAll('[data-testid="compare-group"] li')].map((li: Element) => li.querySelector('p')?.textContent);
      expect(names).toEqual(['Balanced', 'Most wishes', 'Fairest']);
      expect([store().compareAId, store().compareBId]).toEqual(['r1', 'r2']);
    });

    it('names what cannot hold together when there is no plan', () => {
      answer({ status: 'completed', result_id: 'r1' });
      http.expectOne((r) => r.url.endsWith('/optimized-shifts/r1')).flush(plan('r1', {
        status: 'infeasible',
        conflicts: [{ rule: 'min_staffing', text: 'Night on 2 Nov needs 2 people.' }, { rule: 'locked_assignment', text: 'Anna is locked.' }],
      }));
      fixture.detectChanges();
      const items = [...fixture.nativeElement.querySelectorAll('[data-testid="plan-conflicts"] li')] as Element[];
      expect(items.length).toBe(2);
      expect(items[0].textContent).toContain('Night on 2 Nov needs 2 people.');
      expect(items[0].querySelector('a')?.getAttribute('href')).toBe('/planner-settings');
      expect(items[1].querySelector('a')).toBeNull();
    });
  });

  describe('editing a proposal', () => {
    const day = '2026-11-02';
    const proposal = () =>
      ({
        id: 'r1',
        task_id: 't1',
        status: 'optimal',
        created_at: '2026-11-01T00:00:00Z',
        result: {
          status: 'optimal',
          planning_period: { start_date: '2026-11-02', end_date: '2026-11-08' },
          schedule: [],
          employee_plans: [
            {
              employee_id: 'e1',
              employee_name: 'Anna Berg',
              daily_plan: [{ date: day, status: 'assigned', shift_id: 's1', shift_name: 'Early', workstation_id: 'w1', workstation_name: 'ICU' }],
            },
          ],
        },
      }) as never;
    const statusIn = (body: unknown) =>
      (body as { employee_plans: { daily_plan: { date: string; status: string }[] }[] }).employee_plans[0].daily_plan.find((d) => d.date === day)?.status;
    const settle = () => new Promise((resolve) => setTimeout(resolve));

    afterEach(() => TestBed.inject(UndoService).clear());

    it('applies a single-cell edit without asking, and Undo saves the cell back', async () => {
      const store = fixture.componentInstance.store;
      store.selectedResult = proposal();
      store.setTab('proposal', false);
      fixture.detectChanges();
      const tab = fixture.debugElement.query(By.directive(ProposalTabComponent)).componentInstance as ProposalTabComponent;

      tab.editingAssignment = { employeeId: 'e1', employeeName: 'Anna Berg', date: day, status: 'free', shiftId: null, workstationId: null };
      tab.saveEditAssignment();
      expect(query('[data-testid="confirm-dialog-confirm"]')).toBeNull();
      const save = http.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/optimized-shifts/r1'));
      expect(statusIn(save.request.body)).toBe('free');
      save.flush(store.selectedResult);
      await settle();

      const undoing = TestBed.inject(UndoService).undoLast();
      const back = http.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/optimized-shifts/r1'));
      expect(statusIn(back.request.body)).toBe('assigned');
      back.flush(store.selectedResult);
      expect(await undoing).toBeTrue();
    });
  });

  describe('changes against the published roster', () => {
    const monday = '2026-11-02';
    const proposal = () =>
      ({
        id: 'r2',
        task_id: 't2',
        status: 'optimal',
        created_at: '2026-11-01T00:00:00Z',
        result: {
          status: 'optimal',
          planning_period: { start_date: monday, end_date: '2026-11-08' },
          schedule: [],
          employee_plans: [
            { employee_id: 'e1', employee_name: 'Anna Berg', daily_plan: [{ date: monday, status: 'assigned', shift_id: 's2', shift_name: 'Late', workstation_id: 'w1', workstation_name: 'ICU' }] },
            { employee_id: 'e2', employee_name: 'Ben Roth', daily_plan: [{ date: monday, status: 'assigned', shift_id: 's1', shift_name: 'Early', workstation_id: 'w1', workstation_name: 'ICU' }] },
          ],
        },
      }) as never;
    const rosterEntry = (employee: string, shiftId: string) => ({
      id: `p-${employee}`, employee_id: employee, shift_id: shiftId, workstation_id: 'w1', date: monday,
      is_present: true, absence_type: null, creation_type: 'manual', created_at: '', updated_at: '',
    });

    function open(status: 'published' | 'draft'): void {
      const store = fixture.componentInstance.store;
      store.shifts = [
        { id: 's1', name: 'Early', short_name: 'E' },
        { id: 's2', name: 'Late', short_name: 'L' },
      ] as never;
      store.selectedResult = proposal();
      store.loading = false; // the page's own data requests are not answered here
      store.setTab('proposal', false);
      fixture.detectChanges();
      http.match((r) => r.url.includes('/roster-months')).forEach((r) =>
        r.flush([{ month: '2026-11', status, published_at: null, published_by: null, locked_at: null, locked_by: null, reopened: false, publish_by: '2026-10-05', deadline: null }]),
      );
      http.match((r) => r.url.includes('/confirmed-shift-plans')).forEach((r) =>
        r.flush({ data: [rosterEntry('e1', 's1'), rosterEntry('e2', 's1')], total: 2, limit: 500, offset: 0 }),
      );
      http.match((r) => r.url.endsWith('/planner-settings')).forEach((r) => r.flush({ freeze_days: 7 }));
      fixture.detectChanges();
    }

    it('says who is disturbed, and shows the old shift struck through', () => {
      open('published');
      const bar = query('[data-testid="proposal-changes-bar"]');
      expect(bar?.textContent).toContain('1 people affected');
      expect(bar?.textContent).toContain('1 employee-days changed');

      const tab = fixture.debugElement.query(By.directive(ProposalTabComponent)).componentInstance as ProposalTabComponent;
      tab.setView('employee');
      tab.weekStart = new Date(monday + 'T00:00:00');
      tab.computeDays();
      fixture.detectChanges();
      const previous = fixture.nativeElement.querySelectorAll('[data-testid="change-previous"]');
      expect(previous.length).toBe(1);
      expect(previous[0].textContent).toContain('E');
    });

    it('lists only the people with a changed day when asked', () => {
      open('published');
      const tab = fixture.debugElement.query(By.directive(ProposalTabComponent)).componentInstance as ProposalTabComponent;
      tab.setView('employee');
      tab.changes.onlyAffected = true;
      fixture.detectChanges();
      expect(tab.currentRows.map((r) => r.name)).toEqual(['Anna Berg']);
    });

    it('shows nothing about changes in a month that is still a draft', () => {
      open('draft');
      expect(query('[data-testid="proposal-changes-bar"]')).toBeNull();
    });
  });
});
