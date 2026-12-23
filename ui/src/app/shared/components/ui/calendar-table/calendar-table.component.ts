import { Component, Input, Output, EventEmitter, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TranslatePipe } from '../../../i18n/translate.pipe';

export interface CalendarTableRow {
  id: string;
  name: string;
  available?: boolean;
}

export interface CalendarTableAssignment {
  employeeId: string;
  employeeName: string;
}

export interface CalendarTableGroup {
  shiftId: string;
  shiftName: string;
  shiftShortName?: string;
  shiftColor: string;
  employeeNames: string[];
  /** Structured employee identity per assignment, parallel to employeeNames. Used for editing. */
  assignments?: CalendarTableAssignment[];
  /** The proposal changes this day against the published roster. */
  changed?: boolean;
  /** What the published roster has there (shown struck through); null = nothing. */
  previous?: string | null;
}

/** A rule the plan breaks on this day, short and plain. */
export interface CellIssue {
  severity: 'error' | 'warning';
  title: string;
  detail: string;
  /** The law a labor-law finding rests on — never the reason behind a protected group. */
  statute?: string;
}

/** One checked way out of a flagged cell; `label` and `hint` are already translated. */
export interface CellFixOption {
  id: string;
  label: string;
  hint?: string;
}

/** What the page has for a flagged cell's options: still loading, failed, or the list. */
export type CellFixState = CellFixOption[] | 'loading' | 'failed';

export interface CalendarTableCellData {
  groups: CalendarTableGroup[];
  /** Rules the plan breaks on this day; the cell is flagged and explains itself on hover or focus. */
  issues?: CellIssue[];
}

export interface CalendarTableIssuesEvent {
  row: CalendarTableRow;
  day: CalendarTableDay;
}

export interface CalendarTableFixEvent extends CalendarTableIssuesEvent {
  optionId: string;
}

export interface CalendarTableDay {
  date: Date;
  label: string;
  dayNum: number;
  isToday: boolean;
  isWeekend?: boolean;
}

export interface CalendarTableCellClickEvent {
  row: CalendarTableRow;
  day: CalendarTableDay;
  cell: CalendarTableCellData;
}

export interface CalendarTableCellContextMenuEvent extends CalendarTableCellClickEvent {
  event: MouseEvent;
}

export interface CalendarTableRowContextMenuEvent {
  row: CalendarTableRow;
  event: MouseEvent;
}

@Component({
  selector: 'app-calendar-table',
  standalone: true,
  imports: [CommonModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './calendar-table.component.html',
})
export class CalendarTableComponent implements OnDestroy {
  @Input() rows: CalendarTableRow[] = [];
  @Input() days: CalendarTableDay[] = [];
  @Input() cellMap: Map<string, Map<string, CalendarTableCellData>> = new Map();
  /** Already-translated column header for the row axis. */
  @Input() rowLabel = '';
  @Input() rowIcon: 'workstation' | 'employee' = 'workstation';
  @Input() cellDisplayMode: 'count' | 'name' = 'count';
  @Input() rowColWidth = 220;
  /** When true, shows a selection checkbox next to each row label (for mass operations). */
  @Input() selectable = false;
  @Input() selectedRowIds: Set<string> = new Set();
  @Output() cellClick = new EventEmitter<CalendarTableCellClickEvent>();
  @Output() cellContextMenu = new EventEmitter<CalendarTableCellContextMenuEvent>();
  @Output() rowContextMenu = new EventEmitter<CalendarTableRowContextMenuEvent>();
  @Output() rowSelectionToggle = new EventEmitter<string>();
  /** Options for flagged cells, by `rowId|YYYY-MM-DD`; the page fills them when `issuesOpen` fires. */
  @Input() cellFixes: Map<string, CellFixState> = new Map();
  /** A flagged cell's explanation was opened: the page may load its options. */
  @Output() issuesOpen = new EventEmitter<CalendarTableIssuesEvent>();
  @Output() fixChosen = new EventEmitter<CalendarTableFixEvent>();

  /** The flagged cell whose explanation is open, as `rowId|YYYY-MM-DD`. */
  openKey: string | null = null;
  panelTop = 0;
  panelLeft = 0;

  private _resizing = false;
  private _resizeStartX = 0;
  private _resizeStartWidth = 0;
  private readonly _boundMove = this._onMove.bind(this);
  private readonly _boundEnd = this._onEnd.bind(this);

  formatDate(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${dd}`;
  }

  getCell(rowId: string, date: Date): CalendarTableCellData {
    return this.cellMap.get(rowId)?.get(this.formatDate(date)) ?? { groups: [] };
  }

  cellKey(row: CalendarTableRow, day: CalendarTableDay): string {
    return `${row.id}|${this.formatDate(day.date)}`;
  }

  /** The worst severity among a cell's issues. */
  issueSeverity(cell: CalendarTableCellData): 'error' | 'warning' {
    return cell.issues?.some((i) => i.severity === 'error') ? 'error' : 'warning';
  }

  /** The coloured edge under a flagged cell: an inset indicator, never a shadow for depth. */
  issueEdge(cell: CalendarTableCellData): string {
    if (!cell.issues?.length) return '';
    return this.issueSeverity(cell) === 'error'
      ? 'shadow-[inset_0_-3px_0_0_var(--color-error-700)]'
      : 'shadow-[inset_0_-3px_0_0_var(--color-warning-700)]';
  }

  fixState(row: CalendarTableRow, day: CalendarTableDay): CellFixState | undefined {
    return this.cellFixes.get(this.cellKey(row, day));
  }

  /** Opens the explanation under the cell. Fixed to the viewport so the table's own scrolling cannot clip it. */
  openIssues(row: CalendarTableRow, day: CalendarTableDay, anchor: HTMLElement): void {
    const key = this.cellKey(row, day);
    if (this.openKey === key) return;
    this.openKey = key;
    const rect = anchor.getBoundingClientRect();
    const width = 320;
    const height = 280;
    this.panelLeft = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    this.panelTop = rect.bottom + height > window.innerHeight ? Math.max(8, rect.top - height) : rect.bottom;
    this.issuesOpen.emit({ row, day });
  }

  toggleIssues(row: CalendarTableRow, day: CalendarTableDay, anchor: HTMLElement): void {
    if (this.openKey === this.cellKey(row, day)) this.closeIssues();
    else this.openIssues(row, day, anchor);
  }

  closeIssues(): void {
    this.openKey = null;
  }

  /** Focus left the cell and its panel: close. Moving inside keeps it open. */
  onCellFocusOut(event: FocusEvent, cellEl: HTMLElement): void {
    const next = event.relatedTarget as Node | null;
    if (!next || !cellEl.contains(next)) this.closeIssues();
  }

  chooseFix(row: CalendarTableRow, day: CalendarTableDay, option: CellFixOption): void {
    this.closeIssues();
    this.fixChosen.emit({ row, day, optionId: option.id });
  }

  onCellClick(row: CalendarTableRow, day: CalendarTableDay): void {
    const cell = this.getCell(row.id, day.date);
    if (cell.groups.length > 0) {
      this.cellClick.emit({ row, day, cell });
    }
  }

  onCellContextMenu(row: CalendarTableRow, day: CalendarTableDay, event: MouseEvent): void {
    const cell = this.getCell(row.id, day.date);
    this.cellContextMenu.emit({ row, day, cell, event });
  }

  onRowContextMenu(row: CalendarTableRow, event: MouseEvent): void {
    this.rowContextMenu.emit({ row, event });
  }

  toggleRowSelection(rowId: string, event: Event): void {
    event.stopPropagation();
    this.rowSelectionToggle.emit(rowId);
  }

  isRowSelected(rowId: string): boolean {
    return this.selectedRowIds.has(rowId);
  }

  onResizeStart(event: MouseEvent): void {
    event.preventDefault();
    this._resizing = true;
    this._resizeStartX = event.clientX;
    this._resizeStartWidth = this.rowColWidth;
    document.addEventListener('mousemove', this._boundMove);
    document.addEventListener('mouseup', this._boundEnd);
  }

  private _onMove(e: MouseEvent): void {
    if (!this._resizing) return;
    this.rowColWidth = Math.max(120, Math.min(400, this._resizeStartWidth + e.clientX - this._resizeStartX));
  }

  private _onEnd(): void {
    this._resizing = false;
    document.removeEventListener('mousemove', this._boundMove);
    document.removeEventListener('mouseup', this._boundEnd);
  }

  ngOnDestroy(): void {
    document.removeEventListener('mousemove', this._boundMove);
    document.removeEventListener('mouseup', this._boundEnd);
  }
}
