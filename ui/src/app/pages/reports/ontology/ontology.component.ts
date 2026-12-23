import { DecimalPipe, NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { ActivatedRoute, Params, Router, RouterLink } from '@angular/router';
import { catchError, forkJoin, of, Subject, Subscription, switchMap } from 'rxjs';

import { PageBreadcrumbComponent } from '../../../shared/components/common/page-breadcrumb/page-breadcrumb.component';
import { ButtonComponent } from '../../../shared/components/ui/button/button.component';
import { CalendarNavComponent } from '../../../shared/components/ui/calendar-nav/calendar-nav.component';
import { EmptyStateComponent } from '../../../shared/components/ui/empty-state/empty-state.component';
import { LoadErrorComponent } from '../../../shared/components/ui/load-error/load-error.component';
import { SkeletonComponent } from '../../../shared/components/ui/skeleton/skeleton.component';
import { TranslatePipe } from '../../../shared/i18n/translate.pipe';
import { TranslationService } from '../../../shared/i18n/translation.service';
import { ConfirmedShiftPlanService } from '../../../shared/services/confirmed-shift-plan.service';
import { DemandService, WorkstationDemand } from '../../../shared/services/demand.service';
import { ALL_EMPLOYEES, Employee, EmployeeService } from '../../../shared/services/employee.service';
import { Shift, ShiftService } from '../../../shared/services/shift.service';
import { isClosedOn, WorkstationUnavailabilityService } from '../../../shared/services/workstation-unavailability.service';
import { WorkstationService } from '../../../shared/services/workstation.service';
import { isoWeek, Station } from '../../dashboard/roster-overview/roster-tree';
import { formatDate, getMonday, initials, parseIsoDay } from '../../planner/kalender/roster-cell';
import {
  addDays,
  arcPath,
  backupDepth,
  BackupRow,
  buildClock,
  ClockGap,
  ClockRing,
  ClockSegment,
  ClockState,
  clockTime,
  pointAt,
  shortByDay,
  staffedPercent,
  thinnest,
} from './week-clock';

/** Every entry of the week: a cut-off page would show gaps that are none. */
const ALL_PLANS = 70000;
/** More rings than this cannot be read; the rest are a page further. */
export const RINGS = 8;
/** The dots a row shows before it only counts. */
const MAX_DOTS = 40;
const SIZE = 700;
const INNER = 108;
const OUTER = 276;

interface DrawnRing {
  ring: ClockRing;
  number: number;
  /** Middle of the ring's band, where its name stands. */
  labelY: number;
  lines: string[];
  arcs: { segment: ClockSegment; path: string }[];
}

/**
 * Reports › Week clock: when the confirmed roster runs thin — one turn is a
 * week, one ring per workstation, red where people are missing — and below it
 * the backup depth, how many people are qualified for each workstation against
 * how many it takes. Read-only. What a stretch means is in `week-clock.ts`.
 * (The page's address and feature key are still `ontology`, its first name.)
 */
@Component({
  selector: 'app-ontology',
  standalone: true,
  imports: [
    ButtonComponent, CalendarNavComponent, DecimalPipe, EmptyStateComponent, LoadErrorComponent, NgClass,
    PageBreadcrumbComponent, RouterLink, SkeletonComponent, TranslatePipe,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './ontology.component.html',
})
export class OntologyComponent implements OnInit, OnDestroy {
  readonly size = SIZE;
  readonly maxDots = MAX_DOTS;
  readonly legend: ClockState[] = ['short', 'met', 'over', 'none'];
  readonly initials = initials;
  readonly time = clockTime;

  loading = true;
  failed = false;
  monday = getMonday(new Date());

  rings: ClockRing[] = [];
  percent: number | null = null;
  gaps: ClockGap[] = [];
  backups: BackupRow[] = [];
  table: { ring: ClockRing; days: number[] }[] = [];

  /** First ring shown; more than `RINGS` are paged, thinnest first. */
  offset = 0;
  drawn: DrawnRing[] = [];
  days: { label: string; short: string; line: string; x: number; y: number; anchor: string }[] = [];
  /** 12 px on screen in the drawing's own units, however wide it is shown. */
  fontSize = 13;
  /** Too narrow for names beside the rings: numbers, with the names listed below. */
  narrow = false;

  selected: { station: Station; segment: ClockSegment } | null = null;
  tip: { x: number; y: number; station: Station; segment: ClockSegment } | null = null;

  private employees: Employee[] = [];
  private shifts: Shift[] = [];
  private stations: Station[] = [];
  private demand: WorkstationDemand[] = [];
  private baseLoaded = false;
  private readonly week$ = new Subject<void>();
  private readonly subs = new Subscription();
  private resize?: ResizeObserver;

  /** The drawing appears after the first load; its width decides text size and labels. */
  @ViewChild('clock') set clock(el: ElementRef<HTMLElement> | undefined) {
    this.resize?.disconnect();
    if (!el) return;
    this.resize = new ResizeObserver(([entry]) => this.fit(entry.contentRect.width));
    this.resize.observe(el.nativeElement);
  }

  constructor(
    private employeeService: EmployeeService,
    private shiftService: ShiftService,
    private stationService: WorkstationService,
    private planService: ConfirmedShiftPlanService,
    private closureService: WorkstationUnavailabilityService,
    private demandService: DemandService,
    private route: ActivatedRoute,
    private router: Router,
    private i18n: TranslationService,
  ) {}

  ngOnInit(): void {
    const week = parseIsoDay(this.route.snapshot.queryParamMap.get('week'));
    if (week) this.monday = getMonday(week);
    this.subs.add(this.week$.pipe(switchMap(() => this.fetchWeek())).subscribe((answer) => this.show(answer)));
    this.load();
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    this.resize?.disconnect();
  }

  // ── Loading ──────────────────────────────────────────────────────

  load(): void {
    this.loading = true;
    this.failed = false;
    if (this.baseLoaded) {
      this.week$.next();
      return;
    }
    this.subs.add(
      forkJoin({
        employees: this.employeeService.getEmployeeProfiles(ALL_EMPLOYEES, 0),
        shifts: this.shiftService.getShifts(),
        stations: this.stationService.getWorkstations(),
        demand: this.demandService.all(),
      }).subscribe({
        next: ({ employees, shifts, stations, demand }) => {
          this.employees = employees.data;
          this.shifts = [...shifts].sort((a, b) => a.order - b.order);
          this.stations = [...stations].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
          this.demand = demand;
          this.baseLoaded = true;
          this.week$.next();
        },
        error: () => this.fail(),
      }),
    );
  }

  /** From the Sunday before, whose night shift reaches into Monday. A closure that did not load would look like a gap, so that fails too. */
  private fetchWeek() {
    const monday = this.monday;
    const from = formatDate(addDays(monday, -1));
    const to = formatDate(addDays(monday, 6));
    return forkJoin({
      monday: of(monday),
      plans: this.planService.getConfirmedShiftPlans(from, to, ALL_PLANS, 0),
      closures: this.closureService.getAllUnavailabilities(from, to),
    }).pipe(catchError(() => of(null)));
  }

  private show(answer: { monday: Date; plans: { data: Parameters<typeof buildClock>[0]['plans'] }; closures: Parameters<typeof isClosedOn>[0] } | null): void {
    if (!answer) {
      this.fail();
      return;
    }
    const rings = buildClock({
      monday: answer.monday,
      shifts: this.shifts,
      stations: this.stations,
      plans: answer.plans.data,
      demand: this.demand,
      isClosed: (id, date) => isClosedOn(answer.closures.filter((c) => c.workstation_id === id), date),
    });
    this.backups = backupDepth(rings, this.employees, formatDate(addDays(answer.monday, 6)));
    this.percent = staffedPercent(rings);
    this.gaps = thinnest(rings).slice(0, 6);
    this.rings = rings.length > RINGS ? [...rings].sort((a, b) => b.shortHours - a.shortHours) : rings;
    this.table = rings.map((ring) => ({ ring, days: shortByDay(ring) }));
    this.offset = 0;
    this.selected = null;
    this.tip = null;
    this.loading = false;
    this.draw();
  }

  private fail(): void {
    this.loading = false;
    this.failed = true;
  }

  // ── Week ─────────────────────────────────────────────────────────

  step(weeks: number): void {
    this.go(addDays(this.monday, weeks * 7));
  }

  goToday(): void {
    this.go(getMonday(new Date()));
  }

  private go(monday: Date): void {
    this.monday = monday;
    const current = formatDate(monday) === formatDate(getMonday(new Date()));
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { week: current ? null : formatDate(monday) },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
    this.load();
  }

  get locale(): string {
    return this.i18n.locale;
  }

  get weekLabel(): string {
    const range = new Intl.DateTimeFormat(this.i18n.locale, { day: 'numeric', month: 'short', year: 'numeric' }).formatRange(
      this.monday,
      addDays(this.monday, 6),
    );
    return this.i18n.t('rosterTree.week', { week: `${isoWeek(this.monday)}`, range });
  }

  // ── Drawing ──────────────────────────────────────────────────────

  page(by: 1 | -1): void {
    this.offset += by * RINGS;
    this.tip = null;
    this.draw();
  }

  get lastShown(): number {
    return Math.min(this.offset + RINGS, this.rings.length);
  }

  private fit(width: number): void {
    if (!width) return;
    this.narrow = width < 520;
    this.fontSize = (12 * SIZE) / width;
    this.draw();
  }

  private draw(): void {
    const shown = this.rings.slice(this.offset, this.offset + RINGS);
    const band = Math.min(46, (OUTER - INNER) / Math.max(1, shown.length));
    const outer = INNER + band * shown.length;
    // The names stand in the open part of the turn, about 200 units wide.
    const chars = Math.max(8, Math.floor(200 / (this.fontSize * 0.58)));
    const maxLines = Math.max(1, Math.floor(band / (this.fontSize * 1.1)));
    this.drawn = shown.map((ring, i) => {
      const top = outer - i * band;
      return {
        ring,
        number: this.offset + i + 1,
        labelY: -(top - band / 2),
        lines: this.narrow ? [`${this.offset + i + 1}`] : wrapName(ring.station.name, chars, maxLines),
        arcs: ring.segments.map((segment) => ({ segment, path: arcPath(top - band + 3, top, segment.start, segment.end) })),
      };
    });
    this.days = Array.from({ length: 7 }, (_, d) => {
      const date = addDays(this.monday, d);
      const from = pointAt(INNER - 2, d * 1440);
      const to = pointAt(outer + 12, d * 1440);
      const at = pointAt(outer + 14 + this.fontSize * 0.6, d * 1440 + 720);
      const side = at.x / Math.hypot(at.x, at.y);
      return {
        label: date.toLocaleDateString(this.i18n.locale, { weekday: 'short', day: 'numeric' }),
        short: date.toLocaleDateString(this.i18n.locale, { weekday: 'short' }),
        line: `M${from.x} ${from.y}L${to.x} ${to.y}`,
        x: at.x,
        y: at.y,
        anchor: Math.abs(side) < 0.3 ? 'middle' : side > 0 ? 'start' : 'end',
      };
    });
  }

  fill(state: ClockState): string {
    return {
      short: 'fill-error-600 dark:fill-error-400',
      met: 'fill-brand-500/30 dark:fill-brand-400/35',
      over: 'fill-brand-500 dark:fill-brand-400',
      none: 'fill-gray-100 dark:fill-white/5',
    }[state];
  }

  // ── Reading a stretch ────────────────────────────────────────────

  hover(event: MouseEvent, station: Station, segment: ClockSegment): void {
    this.tip = {
      x: Math.min(event.clientX + 14, window.innerWidth - 280),
      y: Math.min(event.clientY + 14, window.innerHeight - 100),
      station,
      segment,
    };
  }

  select(station: Station, segment: ClockSegment): void {
    this.selected = { station, segment };
  }

  when(s: ClockSegment): string {
    const day = (minute: number) => addDays(this.monday, Math.floor(minute / 1440)).toLocaleDateString(this.i18n.locale, { weekday: 'short' });
    return `${day(s.start)} ${clockTime(s.start)}–${clockTime(s.end, true)}`;
  }

  /** The days a gap falls on, by the day the shift starts. */
  gapDays(gap: ClockGap): string {
    return gap.segments
      .map((s) => parseIsoDay(s.date)!.toLocaleDateString(this.i18n.locale, { weekday: 'short' }))
      .join(', ');
  }

  /** The Schedule by workstation, narrowed to this one, in the week of `date`. */
  scheduleLink(station: Station, date: string): Params {
    return { group: 'workstation', week: formatDate(getMonday(parseIsoDay(date)!)), workstations: station.id };
  }

  /** The person's calendar in this month. */
  personLink(employee: Employee): Params {
    return { employeeId: employee.id, month: formatDate(this.monday).slice(0, 7) };
  }

  personHint(row: BackupRow['people'][number]): string {
    const where = row.elsewhere.map((s) => s.name).join(', ');
    return `${row.employee.name} — ${where ? this.i18n.t('weekClock.backup.also', { names: where }) : this.i18n.t('weekClock.backup.onlyHere')}`;
  }

  /** The line stands after the people the week takes: before dot `i`, or after the last one. */
  markerAt(row: BackupRow, i: number): boolean {
    return i > 0 && !row.missing && i === Math.ceil(row.needed);
  }

  get anyMissing(): boolean {
    return this.backups.some((b) => b.missing > 0);
  }

  /** The words inside the ring, on two lines where it is small. */
  get centreLines(): string[] {
    return wrapName(this.i18n.t(this.percent === null ? 'weekClock.nothingRequired' : 'weekClock.staffed'), this.narrow ? 10 : 30, 2);
  }

  dots(count: number): number[] {
    return Array.from({ length: Math.min(count, MAX_DOTS) }, (_, i) => i);
  }
}

/** `name` in at most `lines` lines of about `chars` characters; what does not fit ends in an ellipsis. */
export function wrapName(name: string, chars: number, lines: number): string[] {
  const out: string[] = [''];
  for (const word of name.split(/\s+/)) {
    const next = `${out[out.length - 1]} ${word}`.trim();
    if (next.length > chars && out[out.length - 1]) out.push(word);
    else out[out.length - 1] = next;
  }
  const kept = out.slice(0, lines);
  if (out.length > lines) kept[lines - 1] += ' …';
  return kept.map((l) => (l.length > chars + 2 ? `${l.slice(0, chars)}…` : l));
}
