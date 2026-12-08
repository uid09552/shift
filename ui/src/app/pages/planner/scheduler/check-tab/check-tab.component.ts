import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EmptyStateComponent } from '../../../../shared/components/ui/empty-state/empty-state.component';
import { TranslatePipe } from '../../../../shared/i18n/translate.pipe';
import { PlanCheckState } from '../plan-check.state';
import { SchedulerStore } from '../scheduler.store';

/**
 * Check & fix tab: the assistant's check of the proposal on screen against
 * the ward's rules (and the law, under a labor-law profile), and its repair.
 * What it found lives in `PlanCheckState`, so it survives switching tabs.
 */
@Component({
  selector: 'app-scheduler-check-tab',
  standalone: true,
  imports: [FormsModule, EmptyStateComponent, TranslatePipe],
  templateUrl: './check-tab.component.html',
  styleUrl: './check-tab.component.css',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class CheckTabComponent {
  readonly store = inject(SchedulerStore);
  readonly check = inject(PlanCheckState);

  verifyPlan(): void {
    const id = this.store.selectedResult?.id;
    if (id) this.check.verify(id);
  }

  fixPlan(): void {
    const id = this.store.selectedResult?.id;
    if (id) this.check.fix(id, () => this.store.loadResultById(id));
  }

  /** Translation key for a change's action badge. */
  changeActionKey(change: { action: string }): string {
    return `scheduler.fixAction.${change.action}`;
  }
}
