import { ConfirmedShiftPlan } from '../../../shared/services/confirmed-shift-plan.service';
import { DailyPlanEntry, OptimizedShiftResultResponse } from '../../../shared/services/planner.service';
import { MonthStatus } from '../../../shared/services/roster.service';
import { changesVsPublished, summarize } from './plan-changes';

const MON = '2026-09-07';
const TUE = '2026-09-08';
const WED = '2026-09-09';

const on = (date: string, shiftId: string, workstationId = 'ward'): DailyPlanEntry =>
  ({ date, status: 'assigned', shift_id: shiftId, workstation_id: workstationId });
const off = (date: string): DailyPlanEntry => ({ date, status: 'free' });

function proposal(plans: Record<string, DailyPlanEntry[]>): OptimizedShiftResultResponse {
  return {
    id: 'r1',
    creation_date: '2026-09-01T00:00:00Z',
    result: {
      status: 'optimal',
      objective_value: 0,
      planning_period: { start_date: MON, end_date: WED },
      schedule: [],
      employee_plans: Object.entries(plans).map(([id, daily_plan]) => ({ employee_id: id, employee_name: id, daily_plan })),
    },
  } as unknown as OptimizedShiftResultResponse;
}

function roster(employeeId: string, date: string, shiftId: string | null, absence: string | null = null): ConfirmedShiftPlan {
  return {
    id: `${employeeId}-${date}`, employee_id: employeeId, shift_id: shiftId, workstation_id: shiftId ? 'ward' : null,
    date, is_present: !absence, absence_type: absence, creation_type: 'manual', created_at: '', updated_at: '',
  };
}

const published: ReadonlyMap<string, MonthStatus> = new Map([['2026-09', 'published']]);

describe('changesVsPublished', () => {
  it('lists the days whose entry differs, and only those', () => {
    const result = proposal({
      anna: [on(MON, 'early'), on(TUE, 'late'), off(WED)],
      ben: [on(MON, 'early')],
    });
    const changes = changesVsPublished(
      result,
      [roster('anna', MON, 'early'), roster('anna', TUE, 'early'), roster('ben', MON, 'early')],
      published, '2026-08-01', 7,
    );
    // Anna: Tue early → late, Wed nothing → day off. Ben unchanged except Tue/Wed: nothing there either side.
    expect(changes.map((c) => `${c.employeeId} ${c.date}`)).toEqual(['anna 2026-09-08', 'anna 2026-09-09']);
    expect(summarize(changes)).toEqual({ people: 1, days: 2, frozen: 0 });
  });

  it('takes a workstation the solver settles for a published shift as no change', () => {
    const bare = { ...roster('anna', MON, 'early'), workstation_id: null };
    const compare = (shift: string) => changesVsPublished(proposal({ anna: [on(MON, shift)] }), [bare], published, '2026-08-01', 7);
    expect(compare('early')).toEqual([]);
    expect(compare('late').length).toBe(1);
  });

  it('counts a roster entry the proposal leaves out as a change', () => {
    const changes = changesVsPublished(
      proposal({ anna: [on(MON, 'early')] }),
      [roster('anna', MON, 'early'), roster('anna', TUE, 'early')],
      published, '2026-08-01', 7,
    );
    expect(changes.length).toBe(1);
    expect(changes[0].date).toBe(TUE);
    expect(changes[0].after).toBeNull();
  });

  it('leaves draft months alone', () => {
    const changes = changesVsPublished(
      proposal({ anna: [on(MON, 'late')] }),
      [roster('anna', MON, 'early')],
      new Map([['2026-09', 'draft']]), '2026-08-01', 7,
    );
    expect(changes).toEqual([]);
  });

  it('takes an absence as another entry than a day off', () => {
    const changes = changesVsPublished(
      proposal({ anna: [off(MON)] }),
      [roster('anna', MON, null, 'sick')],
      published, '2026-08-01', 7,
    );
    expect(changes.length).toBe(1);
  });

  it('marks the days inside the freeze window', () => {
    const changes = changesVsPublished(
      proposal({ anna: [on(MON, 'late'), on(TUE, 'late'), on(WED, 'late')] }),
      [roster('anna', MON, 'early'), roster('anna', TUE, 'early'), roster('anna', WED, 'early')],
      published, TUE, 2, // today = Tue, freeze: Tue and Wed
    );
    expect(changes.map((c) => c.frozen)).toEqual([false, true, true]);
    expect(summarize(changes).frozen).toBe(2);
  });
});
