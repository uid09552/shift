import { Injectable, OnDestroy, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { forkJoin, of, Subscription } from 'rxjs';
import { catchError, switchMap } from 'rxjs/operators';
import { ALL_EMPLOYEES, EmployeeService, Employee } from '../../../shared/services/employee.service';
import { ShiftService, Shift } from '../../../shared/services/shift.service';
import { WorkstationService, Workstation } from '../../../shared/services/workstation.service';
import { ConfirmedShiftPlanService, ConfirmedShiftPlan } from '../../../shared/services/confirmed-shift-plan.service';
import { ShiftWishService, ShiftWish } from '../../../shared/services/shift-wish.service';
import {
  WorkstationUnavailabilityService,
  WorkstationUnavailability,
  isClosedOn,
} from '../../../shared/services/workstation-unavailability.service';
import { GlobalSearchService } from '../../../shared/services/global-search.service';
import { HolidayService } from '../../../shared/services/holiday.service';
import { UserService } from '../../../shared/services/user.service';
import { TranslationService } from '../../../shared/i18n/translation.service';
import { apiErrorMessage } from '../../../shared/http/api-error';
import { ReplacementRequest } from './replacement-dialog.component';
import { followScheduleLinks } from './schedule-links';
import { FilterOption } from './schedule-views.component';
import { EMPTY_FILTERS, filterPeople, sameViewState, ScheduleFilters, ScheduleView, ScheduleViewState } from './schedule-view-state';
import { buildGroupRows, CellDetail, DayInfo, GroupMode, ShiftRow, WorkstationRow } from './plan-groups';
import {
  CellData,
  WishCellData,
  cellOf,
  formatDate,
  getMonday,
  normalizeDate,
  parseIsoDay,
  periodDays,
  periodLabel,
  shiftMinutes,
} from './roster-cell';

const SCHEDULE_VIEWS: readonly ScheduleView[] = ['day', 'week', 'month'];

/** Lens, week and filters in the address: a link from the weekly roster. */
const LINK_KEYS = ['group', 'week', 'workstations', 'shifts', 'capabilities', 'employees'];

/** The Schedule page's undo entries; dropped when the page closes. */
export const SCHEDULE_UNDO_SCOPE = 'schedule';

/**
 * The Schedule page's state: who and what is shown, for which period, and the
 * roster loaded for it. Provided by the page, so it lives as long as the page;
 * the toolbar, the grid and the dialogs read it, the editor and the swap
 * service write through it.
 */
@Injectable()
export class ScheduleStore implements OnDestroy {
  private readonly employeeService = inject(EmployeeService);
  private readonly shiftService = inject(ShiftService);
  private readonly workstationService = inject(WorkstationService);
  private readonly plansService = inject(ConfirmedShiftPlanService);
  private readonly wishService = inject(ShiftWishService);
  private readonly closureService = inject(WorkstationUnavailabilityService);
  private readonly holidayService = inject(HolidayService);
  private readonly search = inject(GlobalSearchService);
  private readonly userService = inject(UserService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly translations = inject(TranslationService);

  allEmployees: Employee[] = [];
  /** The people the grid shows: the search, then the filters. */
  employees: Employee[] = [];
  shifts: Shift[] = [];
  workstations: Workstation[] = [];

  /** Day: one day hour by hour. Week: the default, editable grid. Month: the overview. */
  viewMode: ScheduleView = 'week';
  anchorDate: Date = normalizeDate(new Date());
  days: DayInfo[] = [];

  /**
   * Which side of the plan the grid is read from. `employee` is the editable
   * default; the other two are read-only lenses, offered in the week view where
   * a cell has room for a list of people.
   */
  groupMode: GroupMode = 'employee';
  workstationRows: WorkstationRow[] = [];
  shiftRows: ShiftRow[] = [];
  /** The grouped cell whose people are shown in the details panel, if any. */
  detail: CellDetail | null = null;

  /** employeeId → date (YYYY-MM-DD) → confirmed entry. */
  planMap = new Map<string, Map<string, ConfirmedShiftPlan>>();
  /** Month view only: the employees' shift wishes instead of the confirmed plan. */
  wishesOnly = false;
  /** employeeId → date (YYYY-MM-DD) → wish. */
  wishMap = new Map<string, Map<string, ShiftWish>>();

  loading = true;
  error: string | null = null;
  /** The visible period's roster (or wishes) failed to load: never shown as an empty grid. */
  periodLoadError = false;
  /** The cell being written, for its spinner. */
  processingCell: { employeeId: string; dateStr: string } | null = null;

  /** Workstation closures overlapping the visible period. */
  private closures: WorkstationUnavailability[] = [];
  /** Public holidays of the visible period, date (YYYY-MM-DD) → name. */
  holidays = new Map<string, string>();

  /** Why the last edit in the grid was refused, until dismissed. */
  saveError: string | null = null;
  /** What just went well (a swap request sent), until dismissed. */
  notice: string | null = null;

  /** Planners and admins edit the roster and decide on swaps; everyone else requests them. */
  canPlan = false;
  isAdmin = false;
  /** The employee the signed-in user is (matched by e-mail), if any. */
  meId: string | null = null;

  /** Which workstations, shifts, capabilities and people the grid shows (empty = all); a saved view sets them. */
  filters: ScheduleFilters = { ...EMPTY_FILTERS };
  private searchTerm = '';
  /** The address named a view, month or day: a saved default view must not override a link. */
  linkedView = false;
  /** The address carries lens and filters (a link from the weekly roster): it is kept up to date. */
  private linkedState = false;
  workstationOptions: FilterOption[] = [];
  shiftOptions: FilterOption[] = [];
  capabilityOptions: FilterOption[] = [];
  employeeOptions: FilterOption[] = [];

  swapRequestsOpen = false;
  /** The absent person and day the replacement dialog is open for. */
  replacementRequest: ReplacementRequest | null = null;

  private subs: Subscription[] = [];
  private lastViewState?: ScheduleViewState;

  /** Reads the address, loads the page's data and follows later links into it. */
  init(): void {
    const params = this.route.snapshot.queryParamMap;
    // `?view=day|month` opens that view (old /day-view links redirect here).
    const view = params.get('view');
    this.linkedState = LINK_KEYS.some((key) => params.has(key));
    this.linkedView = this.linkedState || ['view', 'month', 'date'].some((key) => params.has(key));
    if (SCHEDULE_VIEWS.includes(view as ScheduleView)) this.viewMode = view as ScheduleView;
    // `?month=YYYY-MM` — the overview's publish-deadline link — opens that month.
    const month = /^(\d{4})-(\d{2})$/.exec(params.get('month') ?? '');
    if (month) {
      this.viewMode = 'month';
      this.anchorDate = new Date(Number(month[1]), Number(month[2]) - 1, 1);
    }
    // `?date=YYYY-MM-DD` — the overview's coverage grid — opens that day.
    const day = parseIsoDay(params.get('date'));
    if (day) {
      this.viewMode = 'day';
      this.anchorDate = day;
    }
    // `?group=&week=&workstations=&shifts=&capabilities=&employees=` — the weekly
    // roster's links — opens that lens and week, narrowed to those ids.
    const list = (key: string) => (params.get(key) ?? '').split(',').filter(Boolean);
    this.filters = { workstations: list('workstations'), shifts: list('shifts'), capabilities: list('capabilities'), employees: list('employees') };
    if (this.viewMode === 'week') {
      const group = params.get('group');
      if (group === 'workstation' || group === 'shift') this.groupMode = group;
      this.anchorDate = parseIsoDay(params.get('week')) ?? this.anchorDate;
    }
    this.computeDays();
    this.loadAll();
    this.loadIdentity();
    this.subs.push(followScheduleLinks(this, this.route));
    this.subs.push(this.search.searchTerm.subscribe((term) => this.filterEmployees(term)));
  }

  ngOnDestroy(): void {
    this.subs.forEach((s) => s.unsubscribe());
  }

  mergeQuery(queryParams: Record<string, string | null>): void {
    this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge', replaceUrl: true });
  }

  /** After a change of view, lens, period or filter: a linked address follows, so a reload shows the same. */
  private syncAddress(): void {
    if (!this.linkedState) return;
    const list = (ids: string[]) => ids.join(',') || null;
    this.mergeQuery({
      view: this.viewMode === 'week' ? null : this.viewMode,
      group: this.groupMode === 'employee' ? null : this.groupMode,
      week: this.viewMode === 'week' ? formatDate(getMonday(this.anchorDate)) : null,
      month: this.viewMode === 'month' ? formatDate(this.anchorDate).substring(0, 7) : null,
      date: this.viewMode === 'day' ? formatDate(this.anchorDate) : null,
      workstations: list(this.filters.workstations),
      shifts: list(this.filters.shifts),
      capabilities: list(this.filters.capabilities),
      employees: list(this.filters.employees),
    });
  }

  /** Who is looking: a planner, or which employee — that decides what the swap tools do. */
  private loadIdentity(): void {
    this.userService.canPlan().subscribe((canPlan) => (this.canPlan = canPlan));
    this.userService.isAdmin().subscribe((isAdmin) => (this.isAdmin = isAdmin));
    this.userService
      .getSelf()
      .pipe(
        switchMap((user) => (user?.email ? this.employeeService.getEmployeeByEmail(user.email) : of(null))),
        catchError(() => of(null)),
      )
      .subscribe((employee) => (this.meId = employee?.id ?? null));
  }

  // ── Filters and saved views ──────────────────────────────────────

  filterEmployees(term: string): void {
    this.searchTerm = term;
    this.applyFilters();
  }

  /**
   * The search, then the filters. The workstation and shift filters keep whoever
   * is planned there in the visible period, so it follows the loaded plans; the
   * grouped lenses show the same people, so they follow too.
   */
  applyFilters(): void {
    this.employees = filterPeople(this.allEmployees, this.filters, this.searchTerm, (employeeId) => {
      return [...(this.planMap.get(employeeId)?.values() ?? [])].filter((plan) => plan.is_present);
    });
    this.buildGroups();
  }

  /** What a saved view would store now; the same object while nothing changed. */
  get viewState(): ScheduleViewState {
    const next: ScheduleViewState = { view: this.viewMode, group: this.groupMode, wishesOnly: this.wishesOnly, ...this.filters };
    if (!this.lastViewState || !sameViewState(this.lastViewState, next)) this.lastViewState = next;
    return this.lastViewState;
  }

  /** Shows a saved view, or the filter panel's change. */
  applyViewState(state: ScheduleViewState): void {
    this.filters = { workstations: state.workstations, shifts: state.shifts, capabilities: state.capabilities, employees: state.employees };
    this.setViewMode(state.view);
    if (this.viewMode === 'week') this.setGroupMode(state.group);
    if (this.viewMode === 'month' && this.wishesOnly !== state.wishesOnly) this.toggleWishesOnly();
    this.applyFilters();
    this.syncAddress();
  }

  // ── Period and view ──────────────────────────────────────────────

  computeDays(): void {
    this.days = periodDays(this.viewMode, this.anchorDate, this.translations.locale);
  }

  setViewMode(mode: ScheduleView): void {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    // Keep the view in the address, so a reload or a shared link opens it.
    if (!this.linkedState) this.mergeQuery({ view: mode === 'week' ? null : mode });
    // Wishes are a month-view lens; leaving the month view drops back to the plan.
    if (mode !== 'month') this.wishesOnly = false;
    // A month of workstation or shift rows leaves no room for the people in a cell.
    if (mode !== 'week') this.setGroupMode('employee');
    this.syncAddress();
    this.detail = null;
    this.computeDays();
    this.loadPeriod();
  }

  /** A day heading in the week or month grid: that day, hour by hour. */
  openDay(date: Date): void {
    this.anchorDate = normalizeDate(date);
    this.setViewMode('day');
  }

  setGroupMode(mode: GroupMode): void {
    if (this.groupMode === mode) return;
    this.groupMode = mode;
    this.detail = null;
    this.buildGroups();
    this.syncAddress();
  }

  toggleWishesOnly(): void {
    this.wishesOnly = !this.wishesOnly;
    this.detail = null;
    this.loadPeriod();
  }

  prevPeriod(): void {
    this.step(-1);
  }

  nextPeriod(): void {
    this.step(1);
  }

  private step(by: 1 | -1): void {
    const a = this.anchorDate;
    if (this.viewMode === 'day') {
      this.anchorDate = new Date(a.getFullYear(), a.getMonth(), a.getDate() + by);
    } else if (this.viewMode === 'week') {
      const monday = getMonday(a);
      this.anchorDate = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7 * by);
    } else {
      this.anchorDate = new Date(a.getFullYear(), a.getMonth() + by, 1);
    }
    this.syncAddress();
    this.computeDays();
    this.loadPeriod();
  }

  goToday(): void {
    this.anchorDate = normalizeDate(new Date());
    this.syncAddress();
    this.computeDays();
    this.loadPeriod();
  }

  get periodStart(): Date {
    return this.days[0]?.date ?? this.anchorDate;
  }

  get periodEnd(): Date {
    return this.days[this.days.length - 1]?.date ?? this.anchorDate;
  }

  get periodLabel(): string {
    return periodLabel(this.viewMode, this.periodStart, this.periodEnd, this.translations.locale);
  }

  // ── Loading ──────────────────────────────────────────────────────

  loadAll(): void {
    this.loading = true;
    this.error = null;
    forkJoin({
      employees: this.employeeService.getEmployeeProfiles(ALL_EMPLOYEES, 0),
      shifts: this.shiftService.getShifts(),
      workstations: this.workstationService.getWorkstations(),
    }).subscribe({
      next: ({ employees, shifts, workstations }) => {
        this.allEmployees = employees.data;
        this.shifts = shifts;
        this.workstations = workstations;
        this.workstationOptions = workstations.map((w) => ({ id: w.id, name: w.name }));
        this.shiftOptions = shifts.map((s) => ({ id: s.id, name: s.name }));
        const capabilities = new Map<string, string>();
        for (const e of this.allEmployees) for (const c of e.capabilities ?? []) capabilities.set(c.id, c.name);
        this.capabilityOptions = [...capabilities].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
        this.employeeOptions = this.allEmployees.map((e) => ({ id: e.id, name: e.name }));
        this.applyFilters();
        this.loadPeriod();
      },
      error: (err) => {
        console.error('Failed to load base data', err);
        this.error = 'schedule.loadFailed';
        this.loading = false;
      },
    });
  }

  /** Whatever the grid shows for the visible period: the confirmed plan or — month, wishes only — the wishes. */
  loadPeriod(): void {
    // The day view loads its own day, with the night before for shifts past midnight.
    if (this.viewMode === 'day') {
      this.loading = false;
      return;
    }
    // Marks only; a holiday source that is down must not blank the grid.
    this.holidayService
      .getHolidays(formatDate(this.periodStart), formatDate(this.periodEnd))
      .pipe(catchError(() => of(new Map<string, string>())))
      .subscribe((holidays) => (this.holidays = holidays));
    if (this.wishesOnly) this.loadWishes();
    else this.loadPlans();
  }

  holidayName(day: DayInfo): string | null {
    return this.holidays.get(formatDate(day.date)) ?? null;
  }

  loadPlans(): void {
    this.loading = true;
    this.periodLoadError = false;
    const from = formatDate(this.periodStart);
    const to = formatDate(this.periodEnd);
    // A month spans far more employee×day cells than the week's fixed 7 columns.
    const limit = Math.max(500, this.allEmployees.length * this.days.length);
    forkJoin({
      plans: this.plansService.getConfirmedShiftPlans(from, to, limit, 0),
      // Only feeds the grouped lenses' "closed" marks, so it may fail quietly.
      closures: this.closureService.getAllUnavailabilities(from, to).pipe(catchError(() => of([] as WorkstationUnavailability[]))),
    }).subscribe({
      next: ({ plans, closures }) => {
        this.closures = closures;
        this.planMap = new Map();
        this.putPlans(plans.data);
        this.loading = false;
      },
      error: (err) => {
        console.error('Failed to load shift plans', err);
        this.periodLoadError = true;
        this.loading = false;
      },
    });
  }

  loadWishes(): void {
    this.loading = true;
    this.periodLoadError = false;
    this.wishService.getShiftWishes(undefined, formatDate(this.periodStart), formatDate(this.periodEnd)).subscribe({
      next: (wishes) => {
        this.wishMap = new Map();
        for (const w of wishes) {
          if (!this.wishMap.has(w.employee_id)) this.wishMap.set(w.employee_id, new Map());
          this.wishMap.get(w.employee_id)!.set(w.wish_date, w);
        }
        this.loading = false;
      },
      error: (err) => {
        console.error('Failed to load shift wishes', err);
        this.periodLoadError = true;
        this.loading = false;
      },
    });
  }

  // ── The roster in memory ─────────────────────────────────────────

  plan(employeeId: string, dateStr: string): ConfirmedShiftPlan | undefined {
    return this.planMap.get(employeeId)?.get(dateStr);
  }

  /** Entries the server wrote: they replace whatever their cells held. */
  putPlans(plans: ConfirmedShiftPlan[]): void {
    for (const p of plans) {
      if (!this.planMap.has(p.employee_id)) this.planMap.set(p.employee_id, new Map());
      this.planMap.get(p.employee_id)!.set(p.date, p);
    }
    this.applyFilters();
  }

  dropPlan(employeeId: string, dateStr: string): void {
    this.planMap.get(employeeId)?.delete(dateStr);
    this.applyFilters();
  }

  getCell(employeeId: string, day: DayInfo): CellData {
    return cellOf(this.plan(employeeId, formatDate(day.date)), this.shifts, this.workstations);
  }

  getWishCell(employeeId: string, day: DayInfo): WishCellData {
    const wish = this.wishMap.get(employeeId)?.get(formatDate(day.date));
    return wish ? { wish, shift: this.shifts.find((s) => s.id === wish.shift_id) ?? null } : { wish: null, shift: null };
  }

  /** Hours of the shifts this employee works in the visible period. */
  periodHours(employeeId: string): number {
    let minutes = 0;
    for (const day of this.days) {
      const cell = this.getCell(employeeId, day);
      if (cell.plan && cell.isPresent) minutes += shiftMinutes(cell.shift, day);
    }
    return Math.round(minutes / 6) / 10;
  }

  employeeName(id: string): string {
    return this.allEmployees.find((e) => e.id === id)?.name ?? '';
  }

  isProcessing(employeeId: string, dateStr: string): boolean {
    return this.processingCell?.employeeId === employeeId && this.processingCell.dateStr === dateStr;
  }

  /** Deactivated, or inside one of its closure periods, on that day. */
  isClosed(workstation: Workstation | null, day: DayInfo): boolean {
    if (!workstation) return false;
    if (!workstation.available) return true;
    return isClosedOn(this.closures.filter((c) => c.workstation_id === workstation.id), formatDate(day.date));
  }

  /** Re-derives the workstation and shift rows from the confirmed plans. */
  buildGroups(): void {
    if (this.groupMode === 'employee') {
      this.workstationRows = [];
      this.shiftRows = [];
      return;
    }
    const rows = buildGroupRows({
      days: this.days,
      employees: this.employees,
      plans: this.planMap,
      shifts: this.shifts,
      workstations: this.workstations,
      picks: this.filters,
      partial: !!(this.filters.capabilities.length || this.filters.employees.length || this.searchTerm.trim()),
      isClosed: (ws, day) => this.isClosed(ws, day),
      dateKey: formatDate,
    });
    this.workstationRows = rows.workstationRows;
    this.shiftRows = rows.shiftRows;
  }

  /** The server's reason when it gives one (a closed workstation, say), else a generic line. */
  showSaveError(err: unknown): void {
    this.saveError = apiErrorMessage(err, 'schedule.saveFailed', this.translations);
  }

  closeSwapRequests(): void {
    this.swapRequestsOpen = false;
    if (this.route.snapshot.queryParamMap.has('swaps')) this.mergeQuery({ swaps: null });
  }

  goToEmployeeCalendar(employeeId: string): void {
    this.router.navigate(['/employee-calendar'], { queryParams: { employeeId } });
  }
}
