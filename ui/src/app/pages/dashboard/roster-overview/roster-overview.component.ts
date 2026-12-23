import { NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Params, Router, RouterLink } from '@angular/router';
import { catchError, firstValueFrom, forkJoin, of, Subject, Subscription, switchMap, take } from 'rxjs';

import { CalendarNavComponent } from '../../../shared/components/ui/calendar-nav/calendar-nav.component';
import { EmptyStateComponent } from '../../../shared/components/ui/empty-state/empty-state.component';
import { LoadErrorComponent } from '../../../shared/components/ui/load-error/load-error.component';
import { SkeletonComponent } from '../../../shared/components/ui/skeleton/skeleton.component';
import { apiErrorMessage } from '../../../shared/http/api-error';
import { TranslatePipe } from '../../../shared/i18n/translate.pipe';
import { TranslationService } from '../../../shared/i18n/translation.service';
import { ConfirmedShiftPlan, ConfirmedShiftPlanService } from '../../../shared/services/confirmed-shift-plan.service';
import { Employee, EmployeeService } from '../../../shared/services/employee.service';
import { GlobalSearchService } from '../../../shared/services/global-search.service';
import { OpenShift, OpenShiftService } from '../../../shared/services/open-shift.service';
import { Shift, ShiftService } from '../../../shared/services/shift.service';
import { UndoService } from '../../../shared/services/undo.service';
import { UserService } from '../../../shared/services/user.service';
import {
  isClosedOn,
  WorkstationUnavailability,
  WorkstationUnavailabilityService,
} from '../../../shared/services/workstation-unavailability.service';
import { WorkstationService } from '../../../shared/services/workstation.service';
import { DayInfo } from '../../planner/kalender/plan-groups';
import { absenceLabelKey, formatDate, getMonday, isWeekend, normalizeDate, parseIsoDay, periodDays, shiftColor, shiftTint } from '../../planner/kalender/roster-cell';
import { SetupBannerComponent } from '../overview/setup-banner.component';
import { AssignSlotDialogComponent, OpenSlot } from './assign-slot-dialog.component';
import {
  buildTree,
  compactTime,
  DayCount,
  filterTree,
  isoWeek,
  NO_FILTER,
  PersonCell,
  scopeTree,
  ShowMode,
  Station,
  treeFigures,
  TreeFigures,
  TreeFilter,
  TreeShift,
  TreeStation,
  TreeView,
  workHours,
} from './roster-tree';

const UNDO_SCOPE = 'roster-overview';
/** Every row of the tenant: the tree counts, so a cut-off page would show gaps that are none. */
const ALL_EMPLOYEES = 2000;
const ALL_PLANS = 70000;

/**
 * The page at `/`: the confirmed roster as a tree — workstation, shift, people —
 * across the days of a period, with staffing against the minimum and the slots
 * still open. A planner assigns someone to an open slot in place; everything
 * else is read-only. What the rows mean is in `roster-tree.ts`.
 */
@Component({
  selector: 'app-roster-overview',
  imports: [
    AssignSlotDialogComponent,
    CalendarNavComponent,
    EmptyStateComponent,
    FormsModule,
    LoadErrorComponent,
    NgClass,
    RouterLink,
    SetupBannerComponent,
    SkeletonComponent,
    TranslatePipe,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './roster-overview.component.html',
})
export class RosterOverviewComponent implements OnInit, OnDestroy {
  readonly views: { view: TreeView; label: string }[] = [
    { view: 'day', label: 'rosterTree.view.day' },
    { view: 'week', label: 'rosterTree.view.week' },
    { view: 'two-weeks', label: 'rosterTree.view.twoWeeks' },
    { view: 'month', label: 'rosterTree.view.month' },
  ];
  readonly showModes: { mode: ShowMode; label: string }[] = [
    { mode: 'all', label: 'rosterTree.show.all' },
    { mode: 'people', label: 'rosterTree.show.people' },
    { mode: 'gaps', label: 'rosterTree.show.gaps' },
  ];

  view: TreeView = 'week';
  days: DayInfo[] = [];
  canPlan = false;
  loading = true;
  failed = false;

  employees: Employee[] = [];
  shifts: Shift[] = [];
  stations: Station[] = [];
  capabilities: { id: string; name: string }[] = [];
  filter: TreeFilter = { ...NO_FILTER };

  /** The rows on screen, and the figures over the picked stations and shifts. */
  rows: TreeStation[] = [];
  figures: TreeFigures | null = null;

  slot: OpenSlot | null = null;
  saving = false;
  assignError: string | null = null;

  private headerTerm = '';
  private anchor = normalizeDate(new Date());
  private baseLoaded = false;
  private plans = new Map<string, Map<string, ConfirmedShiftPlan>>();
  private closures: WorkstationUnavailability[] = [];
  /** `date|shift|station` of slots already offered as open shifts. */
  private offered = new Set<string>();
  private tree: TreeStation[] = [];
  /** Rows the user opened or closed; every other row follows `isOpen`'s default. */
  private readonly toggled = new Map<string, boolean>();
  private readonly period$ = new Subject<void>();
  private readonly subs = new Subscription();

  constructor(
    private readonly employeeService: EmployeeService,
    private readonly shiftService: ShiftService,
    private readonly stationService: WorkstationService,
    private readonly planService: ConfirmedShiftPlanService,
    private readonly closureService: WorkstationUnavailabilityService,
    private readonly openShiftService: OpenShiftService,
    private readonly userService: UserService,
    private readonly globalSearch: GlobalSearchService,
    private readonly undo: UndoService,
    private readonly i18n: TranslationService,
    private readonly route: ActivatedRoute,
    private readonly router: Router,
  ) {}

  ngOnInit(): void {
    this.readAddress();
    this.computeDays();
    // switchMap: stepping quickly through weeks never shows an older answer.
    this.subs.add(this.period$.pipe(switchMap(() => this.fetchPeriod())).subscribe((answer) => this.showPeriod(answer)));
    // The header's "Filter this page" box fills the page's own search.
    this.subs.add(
      this.globalSearch.searchTerm.subscribe((term) => {
        if (term === this.headerTerm) return;
        this.headerTerm = term;
        this.filter.search = term;
        this.applyFilter();
      }),
    );
    this.load();
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    this.undo.clear(UNDO_SCOPE);
    // Pages filter people by the header's term; one that named a workstation would empty the next page.
    if (this.headerTerm) this.globalSearch.setSearchTerm('');
  }

  // ── Loading ──────────────────────────────────────────────────────

  load(): void {
    this.loading = true;
    this.failed = false;
    if (this.baseLoaded) {
      this.period$.next();
      return;
    }
    this.subs.add(
      forkJoin({
        employees: this.employeeService.getEmployeeProfiles(ALL_EMPLOYEES, 0),
        shifts: this.shiftService.getShifts(),
        stations: this.stationService.getWorkstations(),
        canPlan: this.userService.canPlan().pipe(take(1)),
      }).subscribe({
        next: ({ employees, shifts, stations, canPlan }) => {
          this.employees = [...employees.data].sort((a, b) => a.name.localeCompare(b.name));
          this.shifts = [...shifts].sort((a, b) => a.order - b.order);
          this.stations = [...stations].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
          this.canPlan = canPlan;
          const names = new Map<string, string>();
          for (const c of [...this.employees.flatMap((e) => e.capabilities), ...this.stations.flatMap((s) => s.required_capabilities ?? [])]) {
            names.set(c.id, c.name);
          }
          this.capabilities = [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
          this.baseLoaded = true;
          this.period$.next();
        },
        error: () => this.fail(),
      }),
    );
  }

  private fetchPeriod() {
    const from = this.iso(this.days[0]);
    const to = this.iso(this.days[this.days.length - 1]);
    return forkJoin({
      plans: this.planService.getConfirmedShiftPlans(from, to, ALL_PLANS, 0),
      closures: this.closureService.getAllUnavailabilities(from, to).pipe(catchError(() => of([] as WorkstationUnavailability[]))),
      offers: this.canPlan ? this.openShiftService.list().pipe(catchError(() => of([] as OpenShift[]))) : of([] as OpenShift[]),
    }).pipe(catchError(() => of(null)));
  }

  private showPeriod(answer: { plans: { data: ConfirmedShiftPlan[] }; closures: WorkstationUnavailability[]; offers: OpenShift[] } | null): void {
    if (!answer) {
      this.fail();
      return;
    }
    this.plans = new Map();
    for (const plan of answer.plans.data) this.putPlan(plan);
    this.closures = answer.closures;
    this.offered = new Set(answer.offers.map((o) => `${o.date}|${o.shift_id}|${o.workstation_id}`));
    this.loading = false;
    this.rebuild();
  }

  private fail(): void {
    this.loading = false;
    this.failed = true;
  }

  private putPlan(plan: ConfirmedShiftPlan): void {
    if (!this.plans.has(plan.employee_id)) this.plans.set(plan.employee_id, new Map());
    this.plans.get(plan.employee_id)!.set(plan.date, plan);
  }

  private rebuild(): void {
    this.tree = buildTree({
      days: this.days,
      employees: this.employees,
      shifts: this.shifts,
      stations: this.stations,
      plans: this.plans,
      isClosed: (id, date) => isClosedOn(this.closures.filter((c) => c.workstation_id === id), date),
      showStaffing: this.canPlan,
    });
    this.showRows();
  }

  // ── Period ───────────────────────────────────────────────────────

  setView(view: TreeView): void {
    if (this.view === view) return;
    this.view = view;
    this.reload();
  }

  step(by: 1 | -1): void {
    const a = this.anchor;
    if (this.view === 'month') this.anchor = new Date(a.getFullYear(), a.getMonth() + by, 1);
    else this.anchor = new Date(a.getFullYear(), a.getMonth(), a.getDate() + by * (this.view === 'day' ? 1 : 7));
    this.reload();
  }

  goToday(): void {
    this.anchor = normalizeDate(new Date());
    this.reload();
  }

  private reload(): void {
    this.writeAddress();
    this.computeDays();
    this.load();
  }

  private computeDays(): void {
    const locale = this.i18n.locale;
    if (this.view === 'two-weeks') {
      const monday = getMonday(this.anchor);
      const next = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7);
      this.days = [...periodDays('week', monday, locale), ...periodDays('week', next, locale)];
    } else {
      this.days = periodDays(this.view, this.anchor, locale);
    }
  }

  get periodType(): 'day' | 'week' | 'month' {
    return this.view === 'two-weeks' ? 'week' : this.view;
  }

  get periodLabel(): string {
    const first = this.days[0].date;
    const last = this.days[this.days.length - 1].date;
    const locale = this.i18n.locale;
    if (this.view === 'month') return first.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
    if (this.view === 'day') return first.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
    const range = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }).formatRange(first, last);
    const weeks = this.view === 'week' ? `${isoWeek(first)}` : `${isoWeek(first)}–${isoWeek(last)}`;
    return this.i18n.t('rosterTree.week', { week: weeks, range });
  }

  /** Two weeks and a month leave room for the shift's code only. */
  get compact(): boolean {
    return this.view === 'two-weeks' || this.view === 'month';
  }

  iso(day: DayInfo): string {
    return formatDate(day.date);
  }

  weekend(day: DayInfo): boolean {
    return isWeekend(day);
  }

  // ── Rows and filters ─────────────────────────────────────────────

  applyFilter(): void {
    this.writeAddress();
    this.showRows();
  }

  private showRows(): void {
    const scoped = scopeTree(this.tree, this.filter);
    this.figures = treeFigures(scoped, this.days);
    this.rows = filterTree(scoped, this.filter);
  }

  get filtered(): boolean {
    return (Object.keys(NO_FILTER) as (keyof TreeFilter)[]).some((k) => this.filter[k] !== NO_FILTER[k]);
  }

  // ── The address: period and filters, so Back from a detail view returns here ──

  private readAddress(): void {
    const p = this.route.snapshot.queryParamMap;
    this.view = this.views.find((v) => v.view === p.get('view'))?.view ?? 'week';
    this.anchor = parseIsoDay(p.get('date')) ?? this.anchor;
    this.filter = {
      stationId: p.get('station') ?? '',
      shiftId: p.get('shift') ?? '',
      capabilityId: p.get('capability') ?? '',
      show: this.showModes.find((m) => m.mode === p.get('show'))?.mode ?? 'all',
      search: p.get('q') ?? '',
    };
  }

  private writeAddress(): void {
    const f = this.filter;
    const today = this.anchor.getTime() === normalizeDate(new Date()).getTime();
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        view: this.view === 'week' ? null : this.view,
        date: today ? null : formatDate(this.anchor),
        station: f.stationId || null,
        shift: f.shiftId || null,
        capability: f.capabilityId || null,
        show: f.show === 'all' ? null : f.show,
        q: f.search.trim() || null,
      },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  // ── Links to the detail views, which take over the period and the filters ──

  /** The day a week or month elsewhere opens on: today when it is on screen, else the first day. */
  private get focusDay(): DayInfo {
    return this.days.find((d) => d.isToday) ?? this.days[0];
  }

  /** The Schedule by workstation, narrowed to this one. */
  stationLink(station: Station): Params {
    return this.scheduleLink('workstation', station.id, this.filter.shiftId);
  }

  /** The Schedule by shift, narrowed to this one; `day` picks the week. */
  shiftLink(shift: Shift, day?: DayInfo): Params {
    return this.scheduleLink('shift', this.filter.stationId, shift.id, day);
  }

  private scheduleLink(group: 'workstation' | 'shift', stationId: string, shiftId: string, day = this.focusDay): Params {
    return {
      group,
      week: formatDate(getMonday(day.date)),
      ...(stationId && stationId !== 'none' ? { workstations: stationId } : {}),
      ...(shiftId ? { shifts: shiftId } : {}),
      ...(this.filter.capabilityId ? { capabilities: this.filter.capabilityId } : {}),
    };
  }

  personLink(employeeId: string): Params {
    return { employeeId, month: this.iso(this.focusDay).substring(0, 7) };
  }

  clearFilter(): void {
    this.filter = { ...NO_FILTER };
    this.applyFilter();
  }

  /** The first workstation and whatever is short start open; looking for something opens every hit. */
  isOpen(key: string, short: number, first: boolean): boolean {
    return this.toggled.get(key) ?? (first || short > 0 || !!this.filter.search.trim() || !!this.filter.capabilityId || this.filter.show === 'gaps');
  }

  toggle(key: string, open: boolean): void {
    this.toggled.set(key, !open);
  }

  setAll(open: boolean): void {
    for (const node of this.rows) {
      this.toggled.set(node.key, open);
      for (const s of node.shifts) this.toggled.set(s.key, open);
    }
  }

  shiftTimes(shift: Shift): string {
    const day = this.days.find((d) => compactTime(shift, d));
    return day ? compactTime(shift, day) : '';
  }

  showsOpenSlots(s: TreeShift): boolean {
    return s.short > 0 && this.filter.show !== 'people';
  }

  requires(node: TreeStation): string {
    return (node.station?.required_capabilities ?? []).map((c) => c.name).join(' · ');
  }

  dotClass(day: DayCount): string {
    if (day.short) return 'bg-error-500';
    return day.required ? 'bg-success-500' : 'bg-gray-300 dark:bg-gray-600';
  }

  // ── Cells ────────────────────────────────────────────────────────

  chipText(cell: PersonCell, day: DayInfo): string {
    switch (cell.kind) {
      case 'here':
      case 'elsewhere': {
        const code = cell.shift?.short_name || '?';
        return this.compact || !cell.shift ? code : `${code} ${compactTime(cell.shift, day)}`.trim();
      }
      case 'absent': {
        const label = this.i18n.t(absenceLabelKey(cell.type));
        return this.compact ? label.substring(0, 2) : label;
      }
      default:
        return this.compact ? '–' : this.i18n.t('rosterTree.off');
    }
  }

  /** The chip in full words: the tooltip, and what a screen reader hears. */
  chipTitle(cell: PersonCell, station: Station | null, day: DayInfo): string {
    switch (cell.kind) {
      case 'here':
      case 'elsewhere': {
        const at = cell.kind === 'here' ? station : cell.station;
        return [cell.shift?.name, cell.shift && compactTime(cell.shift, day), at?.name].filter(Boolean).join(' · ');
      }
      case 'absent':
        return this.i18n.t(absenceLabelKey(cell.type));
      default:
        return this.i18n.t('rosterTree.off');
    }
  }

  tint(cell: PersonCell): string | null {
    return cell.kind === 'here' ? shiftTint(cell.shift) : null;
  }

  color(shift: Shift): string {
    return shiftColor(shift);
  }

  number(value: number): string {
    return value.toLocaleString(this.i18n.locale, { maximumFractionDigits: 1 });
  }

  // ── Assigning ────────────────────────────────────────────────────

  /** Days gone by are history; an offered slot is filled on the Open shifts page. */
  slotState(node: TreeStation, s: TreeShift, day: DayCount): 'assign' | 'offered' | 'past' {
    if (day.date < formatDate(new Date())) return 'past';
    return this.offered.has(`${day.date}|${s.shift.id}|${node.station?.id}`) ? 'offered' : 'assign';
  }

  openAssign(node: TreeStation, s: TreeShift, day: DayCount): void {
    if (!node.station) return;
    this.assignError = null;
    this.slot = { station: node.station, shift: s.shift, date: day.date };
  }

  closeAssign(): void {
    if (!this.saving) this.slot = null;
  }

  readonly plannedHours = (employeeId: string): number => {
    const mine = this.plans.get(employeeId);
    return this.days.reduce((total, day) => {
      const plan = mine?.get(this.iso(day));
      return total + (plan?.is_present ? workHours(this.shifts.find((s) => s.id === plan.shift_id) ?? null, day) : 0);
    }, 0);
  };

  /** One normal roster write (the server's publish and freeze rules apply), offered back by the toast. */
  async assign(employee: Employee): Promise<void> {
    const slot = this.slot;
    if (!slot || this.saving) return;
    this.saving = true;
    this.assignError = null;
    const before = this.plans.get(employee.id)?.get(slot.date);
    const fields = { shift_id: slot.shift.id, workstation_id: slot.station.id, is_present: true, creation_type: 'manual' };
    try {
      const written = await firstValueFrom(
        before
          ? this.planService.updateConfirmedShiftPlan(before.id, fields)
          : this.planService.createConfirmedShiftPlan(employee.id, { ...fields, date: slot.date }),
      );
      this.putPlan(written);
      this.slot = null;
      this.rebuild();
      this.undo.push({
        label: this.i18n.t('undo.schedule.shiftSet', { employee: employee.name }),
        scope: UNDO_SCOPE,
        undo: () => this.revert(written, before),
      });
    } catch (err) {
      this.assignError = apiErrorMessage(err, 'schedule.saveFailed', this.i18n);
    } finally {
      this.saving = false;
    }
  }

  private async revert(written: ConfirmedShiftPlan, before: ConfirmedShiftPlan | undefined): Promise<void> {
    const options = { source: 'undo' as const };
    if (before) {
      const restored = await firstValueFrom(
        this.planService.updateConfirmedShiftPlan(
          written.id,
          {
            shift_id: before.shift_id,
            workstation_id: before.workstation_id,
            is_present: before.is_present,
            ...(before.absence_type ? { absence_type: before.absence_type } : {}),
            creation_type: before.creation_type,
          },
          options,
        ),
      );
      this.putPlan(restored);
    } else {
      await firstValueFrom(this.planService.deleteConfirmedShiftPlan(written.id, options));
      this.plans.get(written.employee_id)?.delete(written.date);
    }
    this.rebuild();
  }
}
