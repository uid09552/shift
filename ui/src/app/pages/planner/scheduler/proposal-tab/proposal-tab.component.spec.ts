import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { isoDate } from '../plan-inputs';
import { buildProposalGrids } from '../proposal-grid';
import { PlanCheckState } from '../plan-check.state';
import { ProposalChangesState } from '../proposal-changes.state';
import { SchedulerStore } from '../scheduler.store';
import { ProposalTabComponent } from './proposal-tab.component';

function result(id: string, start: string, end: string): any {
  return {
    id,
    result: {
      status: 'feasible',
      planning_period: { start_date: start, end_date: end },
      schedule: [{ date: start, shifts: [{ shift_id: 'late', shift_name: 'Late', assigned_dates: [] }] }],
      employee_plans: [],
    },
  };
}

describe('ProposalTabComponent', () => {
  let component: ProposalTabComponent;
  let store: SchedulerStore;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ProposalTabComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), SchedulerStore, PlanCheckState, ProposalChangesState],
    });
    store = TestBed.inject(SchedulerStore);
    component = TestBed.createComponent(ProposalTabComponent).componentInstance;
  });

  it('opens a plan on the first week of its period', () => {
    store.selectedResult = result('a', '2099-01-07', '2099-01-20');
    component.ngDoCheck();
    expect(isoDate(component.weekStart)).toBe('2099-01-05');
    expect(component.days.length).toBe(7);
  });

  it('stays on this week while today lies inside the period, and keeps a paged week', () => {
    store.selectedResult = result('b', '2000-01-01', '2099-12-31');
    component.ngDoCheck();
    const thisWeek = isoDate(component.weekStart);
    const today = new Date();
    expect(today.getTime() - component.weekStart.getTime()).toBeLessThan(7 * 24 * 3600 * 1000 + 3600 * 1000);
    component.nextWeek();
    component.ngDoCheck();
    expect(isoDate(component.weekStart)).not.toBe(thisWeek);
  });

  it('colours each shift as the Schedule page does', () => {
    const grids = buildProposalGrids(result('c', '2099-01-05', '2099-01-05'), [{ id: 'late', color: '#7C3AED' } as any]);
    expect(grids.shiftColors.get('late')).toBe('#7C3AED');
  });
});
