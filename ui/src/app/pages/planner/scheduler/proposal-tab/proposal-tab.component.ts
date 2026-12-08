import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { CalendarNavComponent } from '../../../../shared/components/ui/calendar-nav/calendar-nav.component';
import {
  CalendarTableCellClickEvent,
  CalendarTableCellContextMenuEvent,
  CalendarTableCellData,
  CalendarTableComponent,
  CalendarTableRow,
  CalendarTableRowContextMenuEvent,
} from '../../../../shared/components/ui/calendar-table/calendar-table.component';
import { ContextMenuItem, ContextMenuService } from '../../../../shared/components/ui/context-menu/context-menu.service';
import { ConfirmDialogService } from '../../../../shared/components/ui/confirm-dialog/confirm-dialog.service';
import { ModalComponent } from '../../../../shared/components/ui/modal/modal.component';
import { SkeletonComponent } from '../../../../shared/components/ui/skeleton/skeleton.component';
import { EmptyStateComponent } from '../../../../shared/components/ui/empty-state/empty-state.component';
import { GlobalSearchService } from '../../../../shared/services/global-search.service';
import { UndoService } from '../../../../shared/services/undo.service';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { TranslationService } from '../../../../shared/i18n/translation.service';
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
  shiftColor,
} from '../proposal-grid';
import { isoDate } from '../plan-inputs';
import { RosterCell } from '../plan-changes';
import { SCHEDULER_UNDO_SCOPE, SchedulerStore } from '../scheduler.store';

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
  imports: [FormsModule, CalendarNavComponent, CalendarTableComponent, ModalComponent, SkeletonComponent, EmptyStateComponent, TranslatePipe],
  templateUrl: './proposal-tab.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class ProposalTabComponent implements OnInit, OnDestroy {
  readonly store = inject(SchedulerStore);
  private readonly search = inject(GlobalSearchService);
  private readonly contextMenu = inject(ContextMenuService);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly undo = inject(UndoService);
  private readonly translations = inject(TranslationService);

  viewMode: 'workstation' | 'employee' = 'workstation';
  weekStart = monday(new Date());
  days: DayInfo[] = [];

  /** Employee rows picked for a bulk action. */
  editSelectedIds = new Set<string>();
  selectedCellDetail: { rowName: string; date: Date; cell: CalendarTableCellData } | null = null;
  editingAssignment: EditingAssignment | null = null;

  private searchTerm = '';
  private searchSub: Subscription | null = null;
  private grids: ProposalGrids | null = null;
  private gridsVersion = -1;
  private gridsChangesVersion = -1;
  private gridsShowChanges = true;

  ngOnInit(): void {
    this.computeDays();
    this.searchSub = this.search.searchTerm.subscribe((term) => (this.searchTerm = term));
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
      this.gridsShowChanges !== this.changes.show
    ) {
      this.grids = buildProposalGrids(this.store.selectedResult);
      if (this.changes.show) this.markChanges(this.grids);
      this.gridsVersion = this.store.resultVersion;
      this.gridsChangesVersion = this.changes.version;
      this.gridsShowChanges = this.changes.show;
    }
    return this.grids;
  }

  get changes() {
    return this.store.proposalChanges;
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

  getShiftColor(index: number): string {
    return shiftColor(index);
  }

  get uniqueShifts(): { id: string; name: string; colorIndex: number }[] {
    const schedule = this.store.selectedResult?.result.schedule ?? [];
    return [...this.allGrids.shiftColors].map(([id, colorIndex]) => {
      const shift = schedule.flatMap((d) => d.shifts).find((s) => s.shift_id === id);
      return { id, name: shift?.shift_name ?? id, colorIndex };
    });
  }

  get objectiveValue(): string {
    return this.store.selectedResult?.result.objective_value?.toFixed(2) ?? 'N/A';
  }

  get status(): string {
    return this.store.selectedResult?.result.status ?? 'N/A';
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
    this.selectedCellDetail = { rowName: event.row.name, date: event.day.date, cell: event.cell };
  }

  closeCellDetail(): void {
    this.selectedCellDetail = null;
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
      () =>
        this.undo.push({
          label: this.translations.t(labelKey, { employee: employee.name }),
          scope: SCHEDULER_UNDO_SCOPE,
          undo: () => {
            // Only the proposal it was made on: another one may be on screen by now.
            if (this.store.selectedResult?.id !== result.id) return Promise.reject(new Error('another proposal'));
            this.apply(employee, date, previous);
            return this.store.saveSelectedResult();
          },
        }),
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
