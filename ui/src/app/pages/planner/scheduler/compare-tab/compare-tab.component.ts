import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription, of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { ShiftWish, ShiftWishService } from '../../../../shared/services/shift-wish.service';
import { ButtonComponent } from '../../../../shared/components/ui/button/button.component';
import { OptimizedShiftResultResponse } from '../../../../shared/services/planner.service';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { TranslationService } from '../../../../shared/i18n/translation.service';
import { CellChange, PlanComparison, Slot, comparePlans } from '../plan-comparison';
import { dayColumnLabel } from '../plan-inputs';
import { SchedulerStore } from '../scheduler.store';

/**
 * Compare tab: two stored plans — proposals or what-if scenarios — side by
 * side: how good each is, and who works differently. Which two is kept by the
 * store; the comparison is worked out here whenever the tab opens.
 */
@Component({
  selector: 'app-scheduler-compare-tab',
  standalone: true,
  imports: [DecimalPipe, NgTemplateOutlet, FormsModule, ButtonComponent, TranslatePipe],
  templateUrl: './compare-tab.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class CompareTabComponent implements OnInit, OnDestroy {
  readonly store = inject(SchedulerStore);
  private readonly shiftWishes = inject(ShiftWishService);
  private readonly translations = inject(TranslationService);

  // Grid geometry: the label column is fixed, the days share the rest.
  readonly COMPARE_LABEL_WIDTH = 130;
  readonly COMPARE_MIN_DAY_WIDTH = 28;

  comparison: PlanComparison | null = null;
  compareError: string | null = null;
  /** Wishes for the dates last compared, so switching plans over the same period needs no request. */
  private compareWishes: { range: string; wishes: ShiftWish[] } | null = null;
  private wishSub: Subscription | null = null;
  private listsSub: Subscription | null = null;

  ngOnInit(): void {
    // Opened from the URL before the runs arrived: compare once they are here.
    this.listsSub = this.store.listsChanged.subscribe(() => this.openCompare());
    this.openCompare();
  }

  ngOnDestroy(): void {
    this.listsSub?.unsubscribe();
    this.wishSub?.unsubscribe();
  }

  /** The plan on screen against the run before it, unless a pair is already picked. */
  openCompare(): void {
    const store = this.store;
    const candidates = store.compareCandidates;
    const a = store.selectedResult?.id ?? store.allResults[0]?.id ?? null;
    // `?tab=compare&b=<id>` — the Scenarios page's "compare with the proposal".
    const fromUrl = store.queryParam('b');
    if (fromUrl && !store.compareBId && candidates.some((r) => r.id === fromUrl)) store.compareBId = fromUrl;
    if (!store.compareAId || !candidates.some((r) => r.id === store.compareAId)) store.compareAId = a;
    if (!store.compareBId || store.compareBId === store.compareAId || !candidates.some((r) => r.id === store.compareBId)) {
      // Another proposal of the same run first: they belong side by side.
      const others = [...store.proposalsOf(candidates.find((r) => r.id === store.compareAId)), ...candidates];
      store.compareBId = others.find((r) => r.id !== store.compareAId)?.id ?? null;
    }
    this.runComparison();
  }

  /** The proposals of plan A's run. */
  get group(): OptimizedShiftResultResponse[] {
    return this.store.proposalsOf(this.store.compareCandidates.find((r) => r.id === this.store.compareAId));
  }

  /** Puts one of them on the Proposal tab, to edit and take. */
  open(result: OptimizedShiftResultResponse): void {
    this.store.loadResultById(result.id);
    this.store.setTab('proposal');
  }

  swapCompare(): void {
    [this.store.compareAId, this.store.compareBId] = [this.store.compareBId, this.store.compareAId];
    this.runComparison();
  }

  runComparison(): void {
    const a = this.store.compareCandidates.find((r) => r.id === this.store.compareAId);
    const b = this.store.compareCandidates.find((r) => r.id === this.store.compareBId);
    this.compareError = null;
    if (!a || !b || a.id === b.id) {
      this.comparison = null;
      this.compareError = 'scheduler.compare.pickTwo';
      return;
    }

    // Wishes for both periods, so each plan's "wishes granted" is counted on its own dates.
    const from = [a, b].map((r) => r.result.planning_period.start_date).sort()[0];
    const to = [a, b].map((r) => r.result.planning_period.end_date).sort().reverse()[0];
    const range = `${from}|${to}`;
    const compute = (wishes: ShiftWish[]) => {
      this.comparison = comparePlans(a.result, b.result, {
        shifts: this.store.shifts,
        workstations: this.store.workstations,
        closures: this.store.closures,
        wishes,
      });
    };
    if (this.compareWishes?.range === range) {
      compute(this.compareWishes.wishes);
      return;
    }
    this.wishSub?.unsubscribe();
    this.wishSub = this.shiftWishes
      .getShiftWishes(undefined, from, to)
      .pipe(catchError(() => of([] as ShiftWish[])))
      .subscribe((wishes) => {
        this.compareWishes = { range, wishes };
        compute(wishes);
      });
  }

  /** B against A, and whether that is better: fewer places short, more wishes, a smaller hours gap. */
  compareDelta(a: number, b: number, better: 'lower' | 'higher' | null): { text: string; tone: 'better' | 'worse' | 'same' | 'neutral' } {
    const d = Math.round((b - a) * 10) / 10;
    if (d === 0) return { text: '±0', tone: 'same' };
    const text = (d > 0 ? '+' : '−') + Math.abs(d).toLocaleString(this.translations.locale);
    if (!better) return { text, tone: 'neutral' };
    return { text, tone: (d < 0) === (better === 'lower') ? 'better' : 'worse' };
  }

  /** Column heading of the changes grid. */
  coverageDayLabel(date: string, first: boolean): { weekday: string; day: string; month: string | null } {
    return dayColumnLabel(date, first, this.translations.locale);
  }

  get compareRows() {
    const rows = this.comparison?.rows ?? [];
    return this.store.compareOnlyChanged ? rows.filter((r) => r.changes.size > 0) : rows;
  }

  /** "F→S", "F→–", "–→N"; "F ⇄" when only the station moved. */
  changeLabel(change: CellChange): string {
    const short = (slot: Slot | null) => (slot ? this.store.shifts.find((s) => s.id === slot.shiftId)?.short_name ?? '?' : '–');
    if (change.kind === 'changed' && change.before!.shiftId === change.after!.shiftId) {
      return `${short(change.before)} ⇄`;
    }
    return `${short(change.before)}→${short(change.after)}`;
  }

  /** Spelled out for the tooltip: shift and station before and after. */
  changeTitle(change: CellChange): string {
    const describe = (slot: Slot | null) => {
      if (!slot) return this.translations.t('scheduler.compare.off');
      const shift = this.store.shifts.find((s) => s.id === slot.shiftId)?.name ?? slot.shiftId;
      const station = slot.workstationId ? this.store.workstations.find((w) => w.id === slot.workstationId)?.name : null;
      return station ? `${shift} · ${station}` : shift;
    };
    return `A: ${describe(change.before)}  →  B: ${describe(change.after)}`;
  }
}
