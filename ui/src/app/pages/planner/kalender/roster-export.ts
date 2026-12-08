/**
 * The Schedule page's two ways out: the printed ward roster (`print-roster.ts`,
 * printed from a hidden frame; the browser's dialog also saves a PDF) and the
 * Excel download. Both read what the grid shows, so a shift-viewer gets only
 * the published and locked months the backend lets them see.
 */
import { RosterMonth } from '../../../shared/services/roster.service';
import { GroupedCell } from './plan-groups';
import { PrintDay, PrintEntry, buildPrintRoster, entryKey } from './print-roster';
import { absenceLabelKey, formatDate, isWeekend, shiftShortName } from './roster-cell';
import { ScheduleStore } from './schedule.store';

/** The roster of the shown week or month: one landscape page per workstation. */
export function printRosterHtml(store: ScheduleStore, paper: 'A4' | 'A3', months: RosterMonth[]): string {
  const i18n = store.translations;
  const t = (key: string) => i18n.t(key);
  const locale = i18n.locale;
  const days: PrintDay[] = store.days.map((d) => ({
    iso: formatDate(d.date),
    label: d.date.toLocaleDateString(locale, { weekday: 'short', day: '2-digit' }),
    weekend: isWeekend(d),
  }));
  const absenceCodes: Record<string, string> = {
    sick: t('schedule.print.codeSick'),
    day_off: t('schedule.print.codeVacation'),
    holiday: t('schedule.print.codeHoliday'),
  };
  const entries = new Map<string, PrintEntry>();
  for (const emp of store.employees) {
    for (const day of store.days) {
      const cell = store.getCell(emp.id, day);
      if (!cell.plan) continue;
      const key = entryKey(emp.id, formatDate(day.date));
      if (!cell.isPresent) {
        if (cell.absenceType === 'free' || cell.absenceType === null) continue;
        entries.set(key, {
          kind: 'absence',
          code: absenceCodes[cell.absenceType] ?? t('schedule.print.codeAbsent'),
          name: t(absenceLabelKey(cell.absenceType)),
        });
      } else if (cell.shift) {
        entries.set(key, {
          kind: 'shift',
          code: cell.shift.short_name,
          name: cell.shift.name,
          workstationId: cell.workstation?.id ?? null,
          workstationName: cell.workstation?.name ?? '',
        });
      }
    }
  }
  const statuses = [...new Set(months.map((m) => t('rosterMonth.status.' + m.status)))];
  const title =
    store.viewMode === 'month'
      ? store.periodStart.toLocaleDateString(locale, { month: 'long', year: 'numeric' })
      : `${days[0]?.iso} – ${days[days.length - 1]?.iso}`;
  return buildPrintRoster({
    title,
    paper,
    days,
    people: store.employees.map((e) => ({ id: e.id, name: e.name })),
    entries,
    noWorkstationLabel: t('schedule.noWorkstation'),
    statusLabel: statuses.join(', ') || t('rosterMonth.status.draft'),
    printedLabel: i18n.t('schedule.print.printed', {
      date: new Date().toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }),
    }),
    legendTitle: t('schedule.print.legend'),
    employeeHeader: t('common.employee'),
    elsewhere: '↗',
    emptyLabel: t('schedule.print.empty'),
  });
}

/** Prints a document in a hidden frame, so the app's own page is untouched. */
export function printHtml(html: string): void {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  frame.srcdoc = html;
  frame.onload = () => {
    const win = frame.contentWindow;
    if (!win) return frame.remove();
    win.addEventListener('afterprint', () => frame.remove());
    win.focus();
    win.print();
  };
  document.body.appendChild(frame);
}

/** What the grid shows as an Excel sheet (HTML table), with the file's kind. */
export function excelHtml(store: ScheduleStore): { html: string; kind: string } {
  const i18n = store.translations;
  const fmt = (d: Date) => d.toLocaleDateString(i18n.locale, { weekday: 'short', day: '2-digit', month: '2-digit' });
  const noStation = i18n.t('schedule.noWorkstation');
  const rowHeader = i18n.t(
    store.groupMode === 'workstation' ? 'common.workstation' : store.groupMode === 'shift' ? 'common.shift' : 'common.employee',
  );

  let html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
<head><meta charset="UTF-8">
<style>
  th { background:#2563EB; color:#fff; font-weight:bold; border:1px solid #ccc; padding:6px 8px; white-space:nowrap; }
  td { border:1px solid #ccc; padding:5px 8px; font-size:12px; vertical-align:middle; }
  tr:nth-child(even) td { background:#f0f4ff; }
  .emp-cell { font-weight:600; background:#EFF6FF; }
  .group-cell { font-weight:700; background:#E0E7FF; }
  .absent { background:#FEF3C7; color:#92400E; }
  .sick { background:#FEE2E2; color:#991B1B; }
  .empty { color:#9CA3AF; }
</style></head><body><table>
<thead><tr><th>${rowHeader}</th>`;
  for (const day of store.days) html += `<th>${fmt(day.date)}</th>`;
  html += `</tr></thead><tbody>`;
  const close = `</tbody></table></body></html>`;

  // The grouped lenses export what they show: the people behind each cell.
  if (store.groupMode !== 'employee') {
    const people = (cell: GroupedCell, withShift: boolean): string =>
      cell.total === 0
        ? `<td class="empty">—</td>`
        : `<td>${cell.buckets
            .map((b) => (withShift ? `[${b.shift?.short_name ?? '?'}] ` : '') + b.people.map((p) => p.employeeName).join(', '))
            .join(withShift ? ' | ' : ', ')}</td>`;
    if (store.groupMode === 'workstation') {
      for (const row of store.workstationRows) {
        html += `<tr><td class="emp-cell">${row.workstation?.name ?? noStation}</td>`;
        html += row.cells.map((c) => people(c, true)).join('') + `</tr>`;
      }
    } else {
      for (const row of store.shiftRows) {
        html += `<tr><td class="group-cell">${row.shift?.name ?? '?'}</td>`;
        html += row.cells.map((c) => `<td class="group-cell">${c.total || ''}</td>`).join('') + `</tr>`;
        for (const station of row.stations) {
          html += `<tr><td class="emp-cell">&nbsp;&nbsp;${station.workstation?.name ?? noStation}</td>`;
          html += station.cells.map((c) => people(c, false)).join('') + `</tr>`;
        }
      }
    }
    return { html: html + close, kind: store.groupMode };
  }

  for (const emp of store.employees) {
    html += `<tr><td class="emp-cell">${emp.name}</td>`;
    for (const day of store.days) {
      // The wishes-only view exports what it shows: the requested shifts.
      if (store.wishesOnly) {
        const wish = store.getWishCell(emp.id, day);
        html += wish.wish ? `<td>[${shiftShortName(wish.shift)}] ${wish.shift?.name ?? '?'}</td>` : `<td class="empty">—</td>`;
        continue;
      }
      const cell = store.getCell(emp.id, day);
      if (!cell.plan) {
        html += `<td class="empty">—</td>`;
      } else if (!cell.isPresent) {
        html += `<td class="${cell.absenceType === 'sick' ? 'sick' : 'absent'}">${i18n.t(absenceLabelKey(cell.absenceType))}</td>`;
      } else {
        const shift = cell.shift ? `[${cell.shift.short_name}] ${cell.shift.name}` : '?';
        html += `<td>${shift}${cell.workstation ? ` – ${cell.workstation.name}` : ''}</td>`;
      }
    }
    html += `</tr>`;
  }
  return { html: html + close, kind: store.wishesOnly ? 'wishes' : 'schedule' };
}

export function downloadExcel(html: string, fileName: string): void {
  const blob = new Blob(['﻿' + html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
