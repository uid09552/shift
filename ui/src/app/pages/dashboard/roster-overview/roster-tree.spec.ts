import { ConfirmedShiftPlan } from '../../../shared/services/confirmed-shift-plan.service';
import { Employee } from '../../../shared/services/employee.service';
import { Shift } from '../../../shared/services/shift.service';
import { formatDate, periodDays } from '../../planner/kalender/roster-cell';
import { buildTree, filterTree, isoWeek, NO_FILTER, scopeTree, Station, treeFigures, TreeInput } from './roster-tree';

const days = periodDays('week', new Date(2026, 11, 21), 'en-US');
const dates = days.map((d) => formatDate(d.date));

const shift = (id: string, over: Partial<Shift> = {}): Shift =>
  ({
    id, name: id, short_name: id[0].toUpperCase(), color: '#336699', order: 1, break_minutes: 30,
    weekday_times: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: '06:00:00', end_time: '14:30:00', min_employees: 1, max_employees: null, free_days_after_shift: 0 })),
    ...over,
  }) as Shift;
const icu = { id: 'icu', name: 'ICU', level: 2, skill_group: 'care' };
const station = (id: string, over: Partial<Station> = {}): Station =>
  ({ id, name: id, available: true, active_shift_ids: ['early'], priority: 'medium', min_employees: 1, max_employees: null, required_capabilities: [icu], ...over }) as Station;
const person = (id: string, capabilities: object[] = [icu]): Employee =>
  ({ id, name: id, email: '', weekly_working_hours: null, effective_weekly_working_hours: 40, available_shifts: [], capabilities }) as Employee;
const plan = (employee: string, date: string, over: Partial<ConfirmedShiftPlan> = {}): ConfirmedShiftPlan =>
  ({ id: `${employee}-${date}`, employee_id: employee, date, shift_id: 'early', workstation_id: 'A', is_present: true, absence_type: null, creation_type: 'manual', created_at: '', updated_at: '', ...over });

function input(plans: ConfirmedShiftPlan[], over: Partial<TreeInput> = {}): TreeInput {
  const map = new Map<string, Map<string, ConfirmedShiftPlan>>();
  for (const p of plans) {
    if (!map.has(p.employee_id)) map.set(p.employee_id, new Map());
    map.get(p.employee_id)!.set(p.date, p);
  }
  return { days, employees: [person('anna'), person('ben')], shifts: [shift('early')], stations: [station('A')], plans: map, isClosed: () => false, showStaffing: true, ...over };
}

describe('roster tree', () => {
  it('counts each day against the workstation minimum; a surplus does not hide a gap', () => {
    const [node] = buildTree(input([plan('anna', dates[0]), plan('ben', dates[0]), plan('anna', dates[1])]));
    expect(node.days.slice(0, 3).map((d) => [d.staffed, d.required, d.short])).toEqual([[2, 1, 0], [1, 1, 0], [0, 1, 1]]);
    expect([node.staffed, node.required, node.short]).toEqual([2, 7, 5]);
  });

  it('needs nobody on closed days, on days the shift does not run, and on inactive stations', () => {
    const weekdays = shift('early');
    weekdays.weekday_times = weekdays.weekday_times.filter((w) => w.weekday < 5);
    const [node] = buildTree(input([], { shifts: [weekdays], isClosed: (_, date) => date === dates[0] }));
    expect(node.days.map((d) => d.required)).toEqual([0, 1, 1, 1, 1, 0, 0]);
    expect(node.days[0].closed).toBeTrue();
    expect(buildTree(input([], { stations: [station('A', { available: false })] }))).toEqual([]);
  });

  it('shows a viewer no minimums', () => {
    const [node] = buildTree(input([plan('anna', dates[0])], { showStaffing: false }));
    expect([node.required, node.short, node.days[0].staffed]).toEqual([0, 0, 1]);
  });

  it('gives a person one cell per day: here, elsewhere, absent or off, and net hours over all', () => {
    const [a] = buildTree(
      input(
        [
          plan('anna', dates[0]),
          plan('anna', dates[1], { workstation_id: 'B' }),
          plan('anna', dates[2], { shift_id: null, workstation_id: null, is_present: false, absence_type: 'sick' }),
          plan('anna', dates[3], { shift_id: null, workstation_id: null, is_present: false, absence_type: 'free' }),
        ],
        { stations: [station('A'), station('B')] },
      ),
    );
    const [anna] = a.shifts[0].people;
    expect(anna.cells.map((c) => c.kind)).toEqual(['here', 'elsewhere', 'absent', 'off', 'off', 'off', 'off']);
    expect(anna.hours).toBe(16);
    expect(a.shifts[0].people.length).toBe(1);
  });

  it('counts no hours for on call from home', () => {
    const [node] = buildTree(input([plan('anna', dates[0])], { shifts: [shift('early', { duty_type: 'on_call' })] }));
    expect(node.shifts[0].people[0].hours).toBe(0);
  });

  it('collects shifts planned without a workstation at the end', () => {
    const tree = buildTree(input([plan('anna', dates[0], { workstation_id: null }), plan('ben', dates[0], { workstation_id: 'gone' })]));
    expect(tree.map((n) => n.key)).toEqual(['A', 'none']);
    expect(tree[1].shifts[0].people.length).toBe(2);
    expect(tree[1].required).toBe(0);
  });

  describe('filters', () => {
    const tree = buildTree(
      input([...dates.map((d) => plan('anna', d)), plan('ben', dates[0], { workstation_id: 'B' })], {
        employees: [person('anna'), person('ben', [])],
        stations: [station('A'), station('B', { required_capabilities: [] })],
      }),
    );
    const show = (over: object) => filterTree(scopeTree(tree, { ...NO_FILTER, ...over }), { ...NO_FILTER, ...over });

    it('keeps the counts of a shift when they hide its people', () => {
      const [a] = show({ search: 'anna' });
      expect([a.key, a.staffed]).toEqual(['A', 7]);
      expect(show({ search: 'anna' }).length).toBe(1);
      expect(show({ search: 'B' }).find((n) => n.key === 'B')!.shifts[0].people.length).toBe(1);
    });

    it('shows open slots only, without people', () => {
      const rows = show({ show: 'gaps' });
      expect(rows.map((n) => n.key)).toEqual(['B']);
      expect(rows[0].shifts[0].people).toEqual([]);
    });

    it('narrows to a workstation, a shift and a capability', () => {
      expect(show({ stationId: 'B' }).map((n) => n.key)).toEqual(['B']);
      expect(show({ shiftId: 'late' })).toEqual([]);
      expect(show({ capabilityId: 'icu' }).map((n) => n.key)).toEqual(['A']);
    });
  });

  it('sums the figures; a match needs the capability or a higher level, still valid that day', () => {
    const senior = person('ben', [{ id: 'icu3', name: 'ICU 3', level: 3, skill_group: 'care' }]);
    const lapsed = person('anna', [{ ...icu, valid_until: dates[0] }]);
    const tree = buildTree(input([plan('anna', dates[0]), plan('anna', dates[1]), plan('ben', dates[2]), plan('ben', dates[3])], { employees: [lapsed, senior] }));
    expect(treeFigures(tree, days)).toEqual({ stations: 1, staffed: 4, required: 7, short: 3, hours: 32, matchPercent: 75, activeStaff: 2 });
  });

  it('numbers weeks by ISO 8601', () => {
    expect(isoWeek(new Date(2026, 11, 21))).toBe(52);
    expect(isoWeek(new Date(2026, 11, 31))).toBe(53);
    expect(isoWeek(new Date(2027, 0, 4))).toBe(1);
  });
});
