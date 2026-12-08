import { ActivatedRoute } from '@angular/router';
import { Subscription } from 'rxjs';
import { formatDate, normalizeDate, parseIsoDay } from './roster-cell';
import type { ScheduleStore } from './schedule.store';

/**
 * Links followed while the Schedule page is already open: the swap panel
 * (`?swaps=open`), the palette's replacement (`?replace=&on=`), and a day or
 * month picked from the palette (`?date=`, `?month=`).
 */
export function followScheduleLinks(store: ScheduleStore, route: ActivatedRoute): Subscription {
  let first = true;
  // Only a changed `date` / `month` is a new request: the page's own view switches keep them in the URL.
  let lastDate = route.snapshot.queryParamMap.get('date');
  let lastMonth = route.snapshot.queryParamMap.get('month');
  return route.queryParamMap.subscribe((params) => {
    if (params.get('swaps') === 'open') store.swapRequestsOpen = true;
    // The command palette's "find replacement for …": that person's day, in its week.
    const replace = params.get('replace');
    if (replace) {
      const on = parseIsoDay(params.get('on')) ?? normalizeDate(new Date());
      if (store.viewMode === 'day') store.setViewMode('week');
      store.anchorDate = on;
      store.computeDays();
      if (!first) store.loadPeriod();
      store.replacementRequest = { employeeId: replace, date: formatDate(on) };
      store.mergeQuery({ replace: null, on: null });
    }
    const dateChanged = params.get('date') !== lastDate;
    const monthChanged = params.get('month') !== lastMonth;
    lastDate = params.get('date');
    lastMonth = params.get('month');
    if (!first) {
      const day = dateChanged ? parseIsoDay(params.get('date')) : null;
      if (day && (store.viewMode !== 'day' || day.getTime() !== store.anchorDate.getTime())) {
        store.anchorDate = day;
        if (store.viewMode === 'day') store.computeDays();
        else store.setViewMode('day');
      }
      const month = monthChanged ? /^(\d{4})-(\d{2})$/.exec(params.get('month') ?? '') : null;
      if (month) {
        const start = new Date(Number(month[1]), Number(month[2]) - 1, 1);
        const shown = new Date(store.anchorDate.getFullYear(), store.anchorDate.getMonth(), 1);
        if (store.viewMode !== 'month' || start.getTime() !== shown.getTime()) {
          store.anchorDate = start;
          if (store.viewMode === 'month') {
            store.computeDays();
            store.loadPeriod();
          } else {
            store.setViewMode('month');
          }
        }
      }
    }
    first = false;
  });
}
