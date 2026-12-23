import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { OntologyComponent } from './ontology.component';

describe('Week clock page', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<OntologyComponent>;
  const el = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const answer = (path: string, body: object) => http.expectOne((r) => r.url.split('?')[0].endsWith(path)).flush(body);

  const early = {
    id: 's1', name: 'Early', short_name: 'E', color: '#3B82F6', order: 1, break_minutes: 0,
    weekday_times: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: '06:00:00', end_time: '14:00:00', min_employees: 0, max_employees: null, free_days_after_shift: 0 })),
  };
  const ward = (id: string, min = 1) => ({ id, name: `Ward ${id}`, available: true, active_shift_ids: ['s1'], priority: 'medium', min_employees: min, max_employees: null, required_capabilities: [] });
  const anna = { id: 'e1', name: 'Anna Berg', email: '', weekly_working_hours: null, effective_weekly_working_hours: 40, available_shifts: [], capabilities: [] };
  const plan = { id: 'p1', employee_id: 'e1', date: '2026-12-21', shift_id: 's1', workstation_id: 'w1', is_present: true, absence_type: null };

  function open(stations: object[], week = '2026-12-23') {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({ week }) } } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(OntologyComponent);
    fixture.detectChanges();
    answer('/employees', { data: [anna], total: 1 });
    answer('/shifts', [early]);
    answer('/workstations', stations);
    answer('/workstation-demand', []);
  }

  function week() {
    answer('/confirmed-shift-plans', { data: [plan], total: 1 });
    answer('/workstation-unavailabilities', []);
    fixture.detectChanges();
  }

  it('draws the week of the address and leads from a gap to the Schedule', () => {
    open([ward('w1')]);
    const plans = http.expectOne((r) => r.url.endsWith('/confirmed-shift-plans'));
    expect(plans.request.urlWithParams).toContain('2026-12-20');
    expect(plans.request.urlWithParams).toContain('2026-12-27');
    plans.flush({ data: [plan], total: 1 });
    answer('/workstation-unavailabilities', []);
    fixture.detectChanges();

    expect(el('clock-percent')!.textContent).toBe('14 %');
    const short = el('clock-ring-w1')!.querySelectorAll('[data-state="short"]');
    expect(short.length).toBe(6);
    short[0].dispatchEvent(new MouseEvent('click'));
    fixture.detectChanges();
    expect(el('clock-detail')!.textContent).toContain('0 of 1 people planned');
    expect(el('clock-open')!.getAttribute('href')).toContain('group=workstation&week=2026-12-21&workstations=w1');
    expect(el('clock-gaps')!.textContent).toContain('48 h missing');
    expect(el('backup-w1')!.textContent).toContain('1 qualified, 1.4 needed');
    expect(el('backup-w1')!.textContent).toContain('1 short even with everyone here');
  });

  it('pages more rings than fit, thinnest first', () => {
    open(Array.from({ length: 10 }, (_, i) => ward(`w${i}`, i === 9 ? 3 : 1)));
    week();
    expect(fixture.componentInstance.drawn.length).toBe(8);
    expect(fixture.componentInstance.drawn[0].ring.station.id).toBe('w9');
    (el('clock-pages')!.querySelectorAll('button')[1] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.componentInstance.drawn.length).toBe(2);
    expect(el('clock-pages')!.textContent).toContain('9–10 of 10');
  });

  it('answers a quick second step with the second week only', () => {
    open([ward('w1')]);
    week();
    fixture.componentInstance.step(1);
    fixture.componentInstance.step(1);
    const open2 = http.match((r) => r.url.endsWith('/confirmed-shift-plans'));
    expect(open2.map((r) => r.cancelled)).toEqual([true, false]);
    http.match((r) => r.url.endsWith('/workstation-unavailabilities')).filter((r) => !r.cancelled).forEach((r) => r.flush([]));
    open2[1].flush({ data: [], total: 0 });
    fixture.detectChanges();
    expect(el('clock-percent')!.textContent).toBe('0 %');
  });

  it('offers a retry when the closures fail: without them a closed ward would look like a gap', () => {
    open([ward('w1')]);
    http.expectOne((r) => r.url.endsWith('/confirmed-shift-plans')).flush({ data: [], total: 0 });
    http.expectOne((r) => r.url.endsWith('/workstation-unavailabilities')).flush('', { status: 500, statusText: 'x' });
    fixture.detectChanges();
    expect(el('week-clock')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-load-error')).not.toBeNull();
  });
});
