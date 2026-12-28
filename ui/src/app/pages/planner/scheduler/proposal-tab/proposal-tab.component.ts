import { ChangeDetectionStrategy, Component, DoCheck, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';
import { CalendarNavComponent } from '../../../../shared/components/ui/calendar-nav/calendar-nav.component';
import {
  CalendarTableCellClickEvent,
  CalendarTableCellContextMenuEvent,
  CalendarTableCellData,
  CalendarTableComponent,
  CalendarTableFixEvent,
  CalendarTableIssuesEvent,
  CalendarTableRow,
  CellFixOption,
  CellFixState,
  CalendarTableRowContextMenuEvent,
} from '../../../../shared/components/ui/calendar-table/calendar-table.component';
import { ContextMenuItem, ContextMenuService } from '../../../../shared/components/ui/context-menu/context-menu.service';
import { ConfirmDialogService } from '../../../../shared/components/ui/confirm-dialog/confirm-dialog.service';
import { ModalComponent } from '../../../../shared/components/ui/modal/modal.component';
import { SkeletonComponent } from '../../../../shared/components/ui/skeleton/skeleton.component';
import { EmptyStateComponent } from '../../../../shared/components/ui/empty-state/empty-state.component';
import { GlobalSearchService } from '../../../../shared/services/global-search.service';
import { UndoService } from '../../../../shared/services/undo.service';
import { CellFix, PlanValidationService, ValidationFinding } from '../../../../shared/services/plan-validation.service';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { TranslationService } from '../../../../shared/i18n/translation.service';
import { ButtonComponent } from '../../../../shared/components/ui/button/button.component';
import { Shift } from '../../../../shared/services/shift.service';
import {
  AssignmentChange,
  AssignmentStatus,
  ProposalGrid,
  ProposalGrids,
  applyAssignment,
  buildProposalGrids,
  employeePlans,
  filterGrid,
  findDailyPlanEntry,
  rebuildSchedule,
} from '../proposal-grid';
import { PlanConflict } from '../../../../shared/services/planner.service';
import { isoDate } from '../plan-inputs';
import { RosterCell } from '../plan-changes';
import { SCHEDULER_UNDO_SCOPE, SchedulerStore } from '../scheduler.store';
import { ExplainDialogComponent, ExplainTarget } from './explain-dialog.component';
import { NoResultsComponent } from '../../../../shared/components/ui/no-results/no-results.component';

interface DayInfo {
  date: Date;
  label: string;
  dayNum: number;
  isToday: boolean;
}

interface EditingAssignment {
  employeeId: string;
  employeeName: string;
  date: string;
  status: AssignmentStatus;
  shiftId: string | null;
  workstationId: string | null;
}

function monday(d: Date): Date {
  const date = new Date(d);
  const day = date.getDay();
  date.setDate(date.getDate() + (day === 0 ? -6 : 1 - day));
  date.setHours(0, 0, 0, 0);
  return date;
}

/**
 * Proposal tab: the calculated plan as a week grid — by workstation or by
 * employee — edited in place (right-click a cell) and taken as the roster.
 * A single-cell edit applies at once and can be undone; clearing a whole cell
 * or a person's period still asks first.
 */
@Component({
  selector: 'app-scheduler-proposal-tab',
  standalone: true,
  imports: [NoResultsComponent, FormsModule, RouterLink, CalendarNavComponent, CalendarTableComponent, ModalComponent, SkeletonComponent, EmptyStateComponent, ButtonComponent, ExplainDialogComponent, TranslatePipe],
  templateUrl: './proposal-tab.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class ProposalTabComponent implements OnInit, DoCheck, OnDestroy {
  readonly store = inject(SchedulerStore);
  private readonly search = inject(GlobalSearchService);
  private readonly contextMenu = inject(ContextMenuService);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly undo = inject(UndoService);
  private readonly translations = inject(TranslationService);
  private readonly validation = inject(PlanValidationService);

  /** Options for flagged cells (`employeeId|date`), loaded when a cell's explanation opens. */
  cellFixes = new Map<string, CellFixState>();
  private cellFixRaw = new Map<string, CellFix[]>();

  viewMode: 'workstation' | 'employee' = 'workstation';
  weekStart = monday(new Date());
  days: DayInfo[] = [];

  /** Employee rows picked for a bulk action. */
  editSelectedIds = new Set<string>();
  selectedCellDetail: { rowId: string; rowName: string; date: Date; cell: CalendarTableCellData } | null = null;
  explaining: ExplainTarget | null = null;
  editingAssignment: EditingAssignment | null = null;

  searchTerm = '';
  private searchSub: Subscription | null = null;
  private grids: ProposalGrids | null = null;
  private gridsVersion = -1;
  private gridsChangesVersion = -1;
  private gridsShowChanges = true;
  private gridsReport: unknown = null;
  private gridsShifts: Shift[] | null = null;
  /** The plan the week on screen was chosen for. */
  private shownResultId: string | null = null;

  /** The page where a rule that made the period unplannable is changed. A lock is a decision of the run itself. */
  conflictLink(conflict: PlanConflict): { path: string; label: string } | null {
    switch (conflict.rule) {
      case 'min_staffing':
        return { path: '/planner-settings', label: 'scheduler.conflicts.settings' };
      case 'demand':
        return { path: conflict.workstation_id ? `/workstations/${conflict.workstation_id}/edit` : '/workstations', label: 'scheduler.conflicts.workstations' };
      case 'skill_mix':
      case 'pairing':
        return { path: '/staffing-rules', label: 'scheduler.conflicts.staffingRules' };
      default:
        return null;
    }
  }

  ngOnInit(): void {
    this.computeDays();
    this.searchSub = this.search.searchTerm.subscribe((term) => (this.searchTerm = term));
  }

  /** A plan opens on the first week of its period, or on today's week while
   * today lies inside it. Before the template reads the week. */
  ngDoCheck(): void {
    const result = this.store.selectedResult;
    if (!result || result.id === this.shownResultId) return;
    this.shownResultId = result.id;
    const { start_date, end_date } = result.result.planning_period;
    const today = isoDate(new Date());
    this.weekStart = monday(today >= start_date && today <= end_date ? new Date() : new Date(`${start_date}T00:00:00`));
    this.computeDays();
  }

  ngOnDestroy(): void {
    this.searchSub?.unsubscribe();
  }

  // ── Grid ──────────────────────────────────────────────────────────

  /** Both grids of the proposal on screen, rebuilt when it changes. */
  private get allGrids(): ProposalGrids {
    if (this.gridsVersion !== this.store.resultVersion || !this.grids) {
      this.changes.update(this.store.selectedResult);
    }
    if (
      !this.grids ||
      this.gridsVersion !== this.store.resultVersion ||
      this.gridsChangesVersion !== this.changes.version ||
      this.gridsShowChanges !== this.changes.show ||
      this.gridsReport !== this.currentReport() ||
      this.gridsShifts !== this.store.shifts
    ) {
      this.gridsShifts = this.store.shifts;
      this.grids = buildProposalGrids(this.store.selectedResult, this.store.shifts);
      if (this.changes.show) this.markChanges(this.grids);
      this.markIssues(this.grids);
      this.gridsReport = this.currentReport();
      this.gridsVersion = this.store.resultVersion;
      this.gridsChangesVersion = this.changes.version;
      this.gridsShowChanges = this.changes.show;
    }
    return this.grids;
  }

  get changes() {
    return this.store.proposalChanges;
  }

  private currentReport() {
    const id = this.store.selectedResult?.id;
    return id ? this.store.check.reportFor(id) : null;
  }

  /**
   * Flags the cells the check found something on, so each explains itself in
   * place. Employee view only: its cells are one person's day, which is what a
   * finding is about.
   */
  private markIssues(grids: ProposalGrids): void {
    const id = this.store.selectedResult?.id;
    if (!id) return;
    for (const [key, findings] of this.store.check.cellFindings(id)) {
      const [employeeId, date] = key.split('|');
      const cell = grids.employee.cellMap.get(employeeId)?.get(date);
      if (!cell) continue;
      cell.issues = findings.map((f: ValidationFinding) => ({
        severity: f.severity,
        title: f.title,
        detail: f.detail,
        statute: f.statute,
      }));
    }
  }

  // ── Fixes for a flagged cell ──────────────────────────────────────

  /** A flagged cell's explanation opened: ask which fixes the rules allow. */
  onIssuesOpen(event: CalendarTableIssuesEvent): void {
    const resultId = this.store.selectedResult?.id;
    if (!resultId || this.viewMode !== 'employee') return;
    const date = isoDate(event.day.date);
    const key = `${event.row.id}|${date}`;
    if (this.cellFixes.has(key)) return;
    this.setFixState(key, 'loading');
    this.validation.cellFixes(resultId, event.row.id, date).subscribe({
      next: ({ fixes }) => {
        this.cellFixRaw.set(key, fixes);
        this.setFixState(key, fixes.map((fix, i) => this.optionFor(fix, i)));
      },
      error: () => this.setFixState(key, 'failed'),
    });
  }

  private setFixState(key: string, state: CellFixState): void {
    this.cellFixes = new Map(this.cellFixes).set(key, state);
  }

  private optionFor(fix: CellFix, index: number): CellFixOption {
    const t = (key: string, params?: Record<string, string | number>) => this.translations.t(key, params);
    const name = fix.employee_name;
    switch (fix.kind) {
      case 'move':
        return { id: String(index), label: t('scheduler.cellIssues.move', { name }), hint: fix.description ?? undefined };
      case 'relocate':
        return { id: String(index), label: t('scheduler.cellIssues.relocate', { name }), hint: fix.description ?? undefined };
      default:
        return {
          id: String(index),
          label: t('scheduler.cellIssues.leaveEmpty'),
          hint: fix.leaves_short ? t('scheduler.cellIssues.leavesShort') : undefined,
        };
    }
  }

  /** One of a flagged cell's options was chosen: its edits go through the ordinary, undoable edit path. */
  onFixChosen(event: CalendarTableFixEvent): void {
    const key = `${event.row.id}|${isoDate(event.day.date)}`;
    const fix = this.cellFixRaw.get(key)?.[Number(event.optionId)];
    const result = this.store.selectedResult;
    if (!fix || !result) return;
    const nameOf = (id: string) => this.store.employees.find((e) => e.id === id)?.name ?? id;
    const edits = fix.edits.map((e) => ({
      employee: { id: e.employee_id, name: nameOf(e.employee_id) },
      date: e.date,
      change: { status: e.status, shiftId: e.shift_id, workstationId: e.workstation_id } as AssignmentChange,
    }));
    this.editMany(edits, 'undo.proposal.fixed', { employee: event.row.name });
  }

  /** The options and flags describe the plan as it was: drop them and check again. */
  private recheck(): void {
    this.cellFixes = new Map();
    this.cellFixRaw.clear();
    const id = this.store.selectedResult?.id;
    // Only where the planner has run the check: that is what the flags come from.
    if (id && this.store.check.reportFor(id)) this.store.check.verify(id);
  }

  /** Marks what the proposal changes in the published roster on the employee grid: the new entry, with the old one ghosted. */
  private markChanges(grids: ProposalGrids): void {
    const t = (key: string) => this.translations.t(key);
    const label = (cell: RosterCell | null): string | null => {
      if (!cell) return null;
      if (cell.shiftId) {
        const shift = this.store.shifts.find((s) => s.id === cell.shiftId);
        return shift ? `${shift.short_name || shift.name}` : cell.shiftId;
      }
      return cell.absence === 'free' || !cell.absence ? t('scheduler.changes.free') : cell.absence;
    };
    for (const change of this.changes.changes) {
      let days = grids.employee.cellMap.get(change.employeeId);
      if (!days) {
        days = new Map();
        grids.employee.cellMap.set(change.employeeId, days);
      }
      const previous = label(change.before);
      const existing = days.get(change.date);
      const group = existing?.groups[0];
      if (group) {
        group.changed = true;
        group.previous = previous;
      } else {
        days.set(change.date, {
          groups: [{
            shiftId: 'removed',
            shiftName: t('scheduler.changes.removed'),
            shiftColor: '#9CA3AF',
            employeeNames: [],
            changed: true,
            previous,
          }],
        });
      }
    }
  }

  get grid(): ProposalGrid {
    const grid = filterGrid(this.allGrids[this.viewMode], this.searchTerm);
    if (this.viewMode !== 'employee' || !this.changes.onlyAffected || !this.changes.affectsPublished) return grid;
    return { ...grid, rows: grid.rows.filter((row) => this.changes.isAffected(row.id)) };
  }

  /** The page search hid every row there is. */
  get noSearchMatch(): boolean {
    return !!this.searchTerm.trim() && this.allGrids[this.viewMode].rows.length > 0 && this.currentRows.length === 0;
  }

  get currentRows(): CalendarTableRow[] {
    return this.grid.rows;
  }

  get currentCellMap(): Map<string, Map<string, CalendarTableCellData>> {
    return this.grid.cellMap;
  }

  get currentRowLabel(): string {
    return this.translations.t(this.viewMode === 'workstation' ? 'common.workstation' : 'common.employee');
  }

  get currentRowIcon(): 'workstation' | 'employee' {
    return this.viewMode;
  }

  get currentCellMode(): 'count' | 'name' {
    return this.viewMode === 'workstation' ? 'count' : 'name';
  }

  setView(mode: 'workstation' | 'employee'): void {
    this.viewMode = mode;
  }

  get uniqueShifts(): { id: string; name: string; color: string }[] {
    const schedule = this.store.selectedResult?.result.schedule ?? [];
    return [...this.allGrids.shiftColors].map(([id, color]) => {
      const shift = schedule.flatMap((d) => d.shifts).find((s) => s.shift_id === id);
      return { id, name: shift?.shift_name ?? id, color };
    });
  }

  get objectiveValue(): string {
    return this.store.selectedResult?.result.objective_value?.toFixed(2) ?? 'N/A';
  }

  get status(): string {
    const status = this.store.selectedResult?.result.status;
    if (!status) return 'N/A';
    const key = `analytics.outcome.${status}`;
    const label = this.translations.t(key);
    return label === key ? status : label;
  }

  /** Open Check & fix and run the check, unless a report for this result is already there. */
  openCheck(): void {
    this.store.setTab('check');
    const id = this.store.selectedResult?.id;
    if (id && !this.store.check.reportFor(id)) this.store.check.verify(id);
  }

  // ── Week navigation ──────────────────────────────────────────────

  computeDays(): void {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    this.days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(this.weekStart);
      d.setDate(d.getDate() + i);
      return {
        date: d,
        label: d.toLocaleDateString(this.translations.locale, { weekday: 'short' }),
        dayNum: d.getDate(),
        isToday: d.getTime() === today.getTime(),
      };
    });
  }

  prevWeek(): void {
    this.weekStart = new Date(this.weekStart);
    this.weekStart.setDate(this.weekStart.getDate() - 7);
    this.computeDays();
  }

  nextWeek(): void {
    this.weekStart = new Date(this.weekStart);
    this.weekStart.setDate(this.weekStart.getDate() + 7);
    this.computeDays();
  }

  goToday(): void {
    this.weekStart = monday(new Date());
    this.computeDays();
  }

  get weekLabel(): string {
    const s = this.weekStart;
    const e = new Date(s);
    e.setDate(e.getDate() + 6);
    const locale = this.translations.locale;
    const month = (d: Date) => d.toLocaleDateString(locale, { month: 'short' });
    if (s.getMonth() === e.getMonth()) return `${month(s)} ${s.getDate()} - ${e.getDate()}, ${s.getFullYear()}`;
    return `${month(s)} ${s.getDate()} - ${month(e)} ${e.getDate()}, ${s.getFullYear()}`;
  }

  // ── Cell detail ───────────────────────────────────────────────────

  onTableCellClick(event: CalendarTableCellClickEvent): void {
    this.selectedCellDetail = { rowId: event.row.id, rowName: event.row.name, date: event.day.date, cell: event.cell };
  }

  closeCellDetail(): void {
    this.selectedCellDetail = null;
  }

  // ── Explanation of one day ───────────────────────────────────────

  openExplain(employeeId: string, employeeName: string, date: string): void {
    this.explaining = { employeeId, employeeName, date };
  }

  explainFromDetail(): void {
    const detail = this.selectedCellDetail;
    if (!detail) return;
    this.closeCellDetail();
    this.openExplain(detail.rowId, detail.rowName, isoDate(detail.date));
  }

  formatModalDate(date: Date): string {
    return date.toLocaleDateString(this.translations.locale, { weekday: 'long', month: 'short', day: 'numeric' });
  }

  // ── Context menus ─────────────────────────────────────────────────

  onCellContextMenu(evt: CalendarTableCellContextMenuEvent): void {
    const result = this.store.selectedResult;
    if (!result) return;
    const date = isoDate(evt.day.date);
    const t = (key: string, params?: Record<string, string | number>) => this.translations.t(key, params);

    if (this.viewMode === 'employee') {
      const employee = { id: evt.row.id, name: evt.row.name };
      const entry = findDailyPlanEntry(result, employee.id, date);
      const items: ContextMenuItem[] = [
        {
          label: t(entry?.status === 'assigned' ? 'scheduler.editAssignment' : 'scheduler.assignShift'),
          action: () => this.openEditAssignment(employee.id, employee.name, date),
        },
      ];
      if (entry?.status === 'assigned') {
        items.push({
          label: t('scheduler.markAsFree'),
          action: () => this.editCell(employee, date, { status: 'free', shiftId: null, workstationId: null }, 'undo.proposal.free'),
        });
        items.push({
          label: t('scheduler.removeEntry'),
          danger: true,
          action: () => this.editCell(employee, date, { status: 'unassigned', shiftId: null, workstationId: null }, 'undo.proposal.removed'),
        });
      } else if (entry?.status === 'free') {
        items.push({
          label: t('scheduler.clearUnassign'),
          action: () => this.editCell(employee, date, { status: 'unassigned', shiftId: null, workstationId: null }, 'undo.proposal.cleared'),
        });
      }
      items.push({
        label: t('scheduler.explain.menu'),
        testId: 'explain-day',
        // The agent reads the stored plan.
        disabled: this.store.savingSchedule,
        action: () => this.openExplain(employee.id, employee.name, date),
      });
      this.contextMenu.open(evt.event, items);
      return;
    }

    // Workstation view — bulk actions on all assignments visible in this cell
    const assignments = evt.cell.groups.flatMap((g) => g.assignments ?? []);
    if (assignments.length === 0) return;
    const ids = [...new Set(assignments.map((a) => a.employeeId))];
    this.contextMenu.open(evt.event, [
      {
        label: t('scheduler.takeAsPlanCount', {
          count: t(ids.length === 1 ? 'scheduler.oneEmployee' : 'scheduler.nEmployees', { count: ids.length }),
        }),
        action: () => this.store.takeAsPlan(ids),
      },
      {
        label: t('scheduler.removeAllInCell', { count: assignments.length }),
        danger: true,
        action: () => this.confirmRemoveCellAssignments(assignments, date),
      },
    ]);
  }

  onRowContextMenu(evt: CalendarTableRowContextMenuEvent): void {
    if (this.viewMode !== 'employee' || !this.store.selectedResult) return;
    const t = (key: string, params?: Record<string, string | number>) => this.translations.t(key, params);
    const selected = this.editSelectedIds;
    const ids = selected.has(evt.row.id) && selected.size > 1 ? [...selected] : [evt.row.id];
    const label = ids.length > 1 ? t('scheduler.selectedCount', { label: selected.size }) : evt.row.name;
    this.contextMenu.open(evt.event, [
      { label: t('scheduler.takeAsPlanFor', { label }), action: () => this.store.takeAsPlan(ids) },
      { label: t('scheduler.clearAssignmentsFor', { label }), danger: true, action: () => this.confirmClearEmployees(ids) },
    ]);
  }

  onRowSelectionToggle(rowId: string): void {
    if (this.editSelectedIds.has(rowId)) this.editSelectedIds.delete(rowId);
    else this.editSelectedIds.add(rowId);
  }

  clearEditSelection(): void {
    this.editSelectedIds.clear();
  }

  get editSelectedLabel(): string {
    if (this.editSelectedIds.size === 1) {
      const id = [...this.editSelectedIds][0];
      return this.store.employees.find((e) => e.id === id)?.name ?? this.translations.t('scheduler.oneEmployee');
    }
    return this.translations.t('scheduler.nEmployees', { count: this.editSelectedIds.size });
  }

  // ── Edit assignment dialog ───────────────────────────────────────

  openEditAssignment(employeeId: string, employeeName: string, date: string): void {
    const entry = findDailyPlanEntry(this.store.selectedResult, employeeId, date);
    const assigned = entry?.status === 'assigned';
    this.editingAssignment = {
      employeeId,
      employeeName,
      date,
      status: 'assigned',
      shiftId: assigned ? (entry.shift_id ?? null) : null,
      workstationId: assigned ? (entry.workstation_id ?? null) : null,
    };
  }

  closeEditAssignment(): void {
    this.editingAssignment = null;
  }

  saveEditAssignment(): void {
    const editing = this.editingAssignment;
    if (!editing) return;
    const { employeeId, employeeName, date, status, shiftId, workstationId } = editing;
    if (status === 'assigned' && !shiftId) return;
    const assigned = status === 'assigned';
    this.editCell({ id: employeeId, name: employeeName }, date, {
      status,
      shiftId: assigned ? shiftId : null,
      workstationId: assigned ? workstationId : null,
    }, 'undo.proposal.changed');
    this.closeEditAssignment();
  }

  // ── Edits ─────────────────────────────────────────────────────────

  /**
   * One employee-day: applied, stored, and offered for undo — no confirm
   * first. The undo writes the day back as it was, the same way.
   */
  private editCell(employee: { id: string; name: string }, date: string, change: AssignmentChange, labelKey: string): void {
    const result = this.store.selectedResult;
    if (!result) return;
    const before = findDailyPlanEntry(result, employee.id, date);
    const previous: AssignmentChange = before
      ? { status: before.status as AssignmentStatus, shiftId: before.shift_id ?? null, workstationId: before.workstation_id ?? null }
      : { status: 'unassigned', shiftId: null, workstationId: null };
    this.apply(employee, date, change);
    this.store.saveSelectedResult().then(
      () => {
        this.recheck();
        this.undo.push({
          label: this.translations.t(labelKey, { employee: employee.name }),
          scope: SCHEDULER_UNDO_SCOPE,
          undo: () => {
            // Only the proposal it was made on: another one may be on screen by now.
            if (this.store.selectedResult?.id !== result.id) return Promise.reject(new Error('another proposal'));
            this.apply(employee, date, previous);
            return this.store.saveSelectedResult().then(() => this.recheck());
          },
        });
      },
      () => {}, // the page already says the edit was not saved
    );
  }

  /** Several employee-days as one edit: stored once, one undo entry. */
  private editMany(
    edits: { employee: { id: string; name: string }; date: string; change: AssignmentChange }[],
    labelKey: string,
    params: Record<string, string>,
  ): void {
    const result = this.store.selectedResult;
    if (!result) return;
    const previous = edits.map((e) => {
      const before = findDailyPlanEntry(result, e.employee.id, e.date);
      const was: AssignmentChange = before
        ? { status: before.status as AssignmentStatus, shiftId: before.shift_id ?? null, workstationId: before.workstation_id ?? null }
        : { status: 'unassigned', shiftId: null, workstationId: null };
      return { ...e, change: was };
    });
    for (const e of edits) this.apply(e.employee, e.date, e.change);
    this.store.saveSelectedResult().then(
      () => {
        this.recheck();
        this.undo.push({
          label: this.translations.t(labelKey, params),
          scope: SCHEDULER_UNDO_SCOPE,
          undo: () => {
            if (this.store.selectedResult?.id !== result.id) return Promise.reject(new Error('another proposal'));
            for (const e of previous) this.apply(e.employee, e.date, e.change);
            return this.store.saveSelectedResult().then(() => this.recheck());
          },
        });
      },
      () => {}, // the page already says the edit was not saved
    );
  }

  private apply(employee: { id: string; name: string }, date: string, change: AssignmentChange): void {
    const result = this.store.selectedResult;
    if (!result) return;
    const lookup = { shifts: this.store.shifts, workstations: this.store.workstations, locale: this.translations.locale };
    applyAssignment(result, employee, date, change, lookup);
    rebuildSchedule(result, lookup);
  }

  private async confirmRemoveCellAssignments(assignments: { employeeId: string; employeeName: string }[], date: string): Promise<void> {
    const ok = await this.confirmDialog.confirm({
      title: this.translations.t('scheduler.confirmRemoveManyTitle'),
      message: this.translations.t('scheduler.confirmRemoveManyMessage', { count: assignments.length, date }),
      confirmLabel: this.translations.t('scheduler.remove'),
      danger: true,
    });
    if (!ok) return;
    for (const a of assignments) {
      this.apply({ id: a.employeeId, name: a.employeeName }, date, { status: 'unassigned', shiftId: null, workstationId: null });
    }
    void this.store.saveSelectedResult().catch(() => {});
  }

  async confirmClearEmployees(employeeIds: string[]): Promise<void> {
    const t = (key: string, params?: Record<string, string | number>) => this.translations.t(key, params);
    const label =
      employeeIds.length === 1
        ? (this.store.employees.find((e) => e.id === employeeIds[0])?.name ?? t('scheduler.oneEmployee'))
        : t('scheduler.nEmployees', { count: employeeIds.length });
    const ok = await this.confirmDialog.confirm({
      title: t('scheduler.confirmClearTitle'),
      message: t('scheduler.confirmClearMessage', { label }),
      confirmLabel: t('scheduler.clear'),
      danger: true,
    });
    const result = this.store.selectedResult;
    if (!ok || !result) return;
    for (const ep of employeePlans(result)) {
      if (!employeeIds.includes(ep.employee_id)) continue;
      for (const entry of ep.daily_plan) {
        if (entry.status !== 'assigned') continue;
        Object.assign(entry, { status: 'unassigned', shift_id: null, shift_name: null, workstation_id: null, workstation_name: null });
      }
    }
    rebuildSchedule(result, { shifts: this.store.shifts, workstations: this.store.workstations, locale: this.translations.locale });
    void this.store.saveSelectedResult().catch(() => {});
    this.editSelectedIds.clear();
  }
}
