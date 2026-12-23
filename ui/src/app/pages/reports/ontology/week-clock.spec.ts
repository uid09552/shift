import { ConfirmedShiftPlan } from '../../../shared/services/confirmed-shift-plan.service';
import { Employee } from '../../../shared/services/employee.service';
import { Shift } from '../../../shared/services/shift.service';
import { Station } from '../../dashboard/roster-overview/roster-tree';
import { angleAt, arcPath, backupDepth, buildClock, ClockInput, clockTime, shortByDay, staffedPercent, thinnest, WEEK } from './week-clock';
import { wrapName } from './ontology.component';

const monday = new Date(2026, 11, 21);
const shift = (id: string, start: string, end: string, extra: Partial<Shift> = {}): Shift => ({
  id, name: id, short_name: id, color: '#000000', order: 1, break_minutes: 0,
  weekday_times: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday, start_time: start, end_time: end, min_employees: 0, max_employees: null, free_days_after_shift: 0,
  })),
  ...extra,
});
const early = shift('E', '06:00:00', '14:00:00');
const night = shift('N', '22:00:00', '06:00:00');
const station = (id: string, extra: Partial<Station> = {}): Station => ({
  id, name: id, available: true, active_shift_ids: ['E'], priority: 'medium', min_employees: 1, max_employees: null, ...extra,
});
let n = 0;
const plan = (date: string, shiftId = 'E', ws = 'w1', extra: Partial<ConfirmedShiftPlan> = {}) =>
  ({ id: `p${n++}`, employee_id: `e${n}`, date, shift_id: shiftId, workstation_id: ws, is_present: true, absence_type: null, ...extra }) as ConfirmedShiftPlan;
const clock = (extra: Partial<ClockInput> = {}) =>
  buildClock({ monday, shifts: [early], stations: [station('w1')], plans: [], demand: [], isClosed: () => false, ...extra });
const at = (ring: ReturnType<typeof clock>[number], day: number, hour: number) =>
  ring.segments.find((s) => s.start <= day * 1440 + hour * 60 && day * 1440 + hour * 60 < s.end)!;

describe('Week clock', () => {
  it('covers the whole week without holes, and compares each shift with the minimum', () => {
    const [ring] = clock({ plans: [plan('2026-12-21'), plan('2026-12-22'), plan('2026-12-22')] });
    expect(ring.segments[0].start).toBe(0);
    expect(ring.segments[ring.segments.length - 1].end).toBe(WEEK);
    ring.segments.slice(1).forEach((s, i) => expect(s.start).toBe(ring.segments[i].end));
    expect(at(ring, 0, 8).state).toBe('met');
    expect(at(ring, 1, 8).state).toBe('over');
    expect(at(ring, 2, 8)).toEqual(jasmine.objectContaining({ state: 'short', have: 0, need: 1, short: 1, date: '2026-12-23' }));
    expect(at(ring, 2, 16).state).toBe('none');
    expect(ring.shortHours).toBe(5 * 8);
    expect(staffedPercent([ring])).toBe(29);
  });

  it("starts with last Sunday's night shift and cuts this Sunday's at midnight", () => {
    const [ring] = clock({ shifts: [night], stations: [station('w1', { active_shift_ids: ['N'] })], plans: [plan('2026-12-20', 'N')] });
    expect(ring.segments[0]).toEqual(jasmine.objectContaining({ start: 0, end: 360, state: 'met', date: '2026-12-20' }));
    const last = ring.segments[ring.segments.length - 1];
    expect(last).toEqual(jasmine.objectContaining({ start: 6 * 1440 + 1320, end: WEEK, state: 'short', date: '2026-12-27' }));
    // One night is one stretch, linked to the evening it starts.
    expect(at(ring, 1, 2)).toBe(at(ring, 0, 23));
    // Mon–Sat nights in full, Sunday's until midnight.
    expect(ring.shortHours).toBe(6 * 8 + 2);
    expect(shortByDay(ring)[0]).toBe(2);
    expect(shortByDay(ring)[1]).toBe(8);
  });

  it('never lets a surplus on one shift hide a gap on an overlapping one', () => {
    const middle = shift('M', '10:00:00', '18:00:00');
    const [ring] = clock({
      shifts: [early, middle], stations: [station('w1', { active_shift_ids: ['E', 'M'] })],
      plans: [plan('2026-12-21'), plan('2026-12-21')],
    });
    expect(at(ring, 0, 12)).toEqual(jasmine.objectContaining({ need: 2, have: 2, short: 1, state: 'short', shifts: ['E', 'M'] }));
  });

  it('asks for nothing while a workstation is closed, and leaves out one that is switched off', () => {
    const rings = clock({ stations: [station('w1'), station('w2', { available: false })], isClosed: (_, d) => d === '2026-12-21' });
    expect(rings.map((r) => r.station.id)).toEqual(['w1']);
    expect(at(rings[0], 0, 8).state).toBe('none');
    expect(at(rings[0], 1, 8).state).toBe('short');
  });

  it('counts neither on-call duties nor people who are absent or elsewhere', () => {
    const onCall = shift('R', '16:00:00', '08:00:00', { duty_type: 'on_call' });
    const [ring] = clock({
      shifts: [early, onCall], stations: [station('w1', { active_shift_ids: ['E', 'R'] })],
      plans: [
        plan('2026-12-21', 'R'), plan('2026-12-21', 'E', 'w1', { is_present: false, absence_type: 'sick' }), plan('2026-12-21', 'E', 'w9'),
      ],
    });
    expect(at(ring, 0, 8)).toEqual(jasmine.objectContaining({ have: 0, state: 'short' }));
    expect(at(ring, 0, 20).state).toBe('none');
  });

  it('follows a demand curve instead of the minimum on its weekday', () => {
    const hours = Array(24).fill(0);
    hours[7] = 2;
    hours[8] = 1;
    const [ring] = clock({ plans: [plan('2026-12-21')], demand: [{ workstation_id: 'w1', weekdays: [{ weekday: 0, hours }] }] });
    expect(at(ring, 0, 6).state).toBe('over');
    expect(at(ring, 0, 7)).toEqual(jasmine.objectContaining({ start: 420, end: 480, need: 2, have: 1, short: 1 }));
    expect(at(ring, 0, 8).state).toBe('met');
    expect(at(ring, 1, 8).state).toBe('short');
    expect(ring.needHours).toBe(3 + 6 * 8);
  });

  it('puts gaps at the same time of day together, most missing hours first', () => {
    const rings = clock({ stations: [station('w1'), station('w2', { min_employees: 2 })], plans: ['21', '22', '23', '24', '25'].map((d) => plan(`2026-12-${d}`)) });
    const gaps = thinnest(rings);
    expect(gaps.map((g) => [g.station.id, g.hours, g.segments.length])).toEqual([['w2', 112, 7], ['w1', 16, 2]]);
    expect([clockTime(gaps[0].start), clockTime(gaps[0].end, true)]).toEqual(['06:00', '14:00']);
  });

  it('says nothing about a week that needs nobody, and never rounds a gap up to 100', () => {
    expect(staffedPercent(clock({ stations: [station('w1', { min_employees: 0 })] }))).toBeNull();
    const [ring] = clock();
    expect(staffedPercent([{ ...ring, neededMinutes: 1000, staffedMinutes: 999 }])).toBe(99);
  });

  it('draws clockwise from twelve and leaves room for the names', () => {
    expect(angleAt(0)).toBeCloseTo(-Math.PI / 2);
    expect(angleAt(WEEK)).toBeLessThan(1.5 * Math.PI - 1);
    expect(arcPath(10, 20, 0, 60)).toMatch(/^M0 -20A20 20 0 0 1 /);
    expect(clockTime(1440, true)).toBe('24:00');
  });

  it('wraps long names and cuts what does not fit', () => {
    expect(wrapName('Interdisziplinäre Notaufnahme mit Beobachtungsstation', 20, 2)).toEqual(['Interdisziplinäre', 'Notaufnahme mit …']);
    expect(wrapName('ICU', 20, 2)).toEqual(['ICU']);
  });
});

describe('Backup depth', () => {
  const cap = (id: string, extra = {}) => ({ id, name: id, ...extra });
  const person = (id: string, capabilities: object[], hours = 40) =>
    ({ id, name: id, email: '', weekly_working_hours: null, effective_weekly_working_hours: hours, available_shifts: [], capabilities }) as unknown as Employee;

  it('counts who holds everything required all week, those with no other place first', () => {
    const rings = clock({ stations: [station('icu', { required_capabilities: [cap('ic')] }), station('ward', { required_capabilities: [] })] });
    const rows = backupDepth(
      rings,
      [person('Ada', [cap('ic')]), person('Bo', [cap('ic', { valid_until: '2026-12-24' })]), person('Cy', [])],
      '2026-12-27',
    );
    expect(rows[0].people.map((p) => p.employee.id)).toEqual(['Ada']);
    expect(rows[0].people[0].elsewhere.map((s) => s.id)).toEqual(['ward']);
    expect(rows[1].people.map((p) => p.employee.id)).toEqual(['Bo', 'Cy', 'Ada']);
    // 7 × 8 h at 40 h a week.
    expect(rows[0].needed).toBe(1.4);
    expect(rows[0].missing).toBe(1);
    expect(rows[1].missing).toBe(0);
  });

  it('goes by the usual hours of whoever is qualified', () => {
    const [row] = backupDepth(clock(), [person('Half', [], 20), person('None', [], 0)], '2026-12-27');
    expect(row.needed).toBe(2.8);
  });
});
