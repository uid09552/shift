import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';

import { LoadErrorComponent } from '../../../shared/components/ui/load-error/load-error.component';
import { TranslatePipe } from '../../../shared/i18n/translate.pipe';
import { SkeletonComponent } from '../../../shared/components/ui/skeleton/skeleton.component';
import { EmptyStateComponent } from '../../../shared/components/ui/empty-state/empty-state.component';

/**
 * What a tab shows before its data: loading, a load error with Retry, or —
 * only when the load succeeded and found nothing — its empty state. The
 * content is projected only once there is something to draw, so a failure
 * never shows up as zero-valued charts.
 */
@Component({
  selector: 'app-panel-state',
  imports: [EmptyStateComponent, SkeletonComponent, LoadErrorComponent, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.Eager,
  host: { class: 'block' },
  template: `
    @if (error) {
      <div class="table-card"><app-load-error [message]="failedText | t" (retry)="retry.emit()" /></div>
    } @else if (loading) {
      <div class="table-card p-5" data-testid="analytics-loading">
        <app-skeleton variant="chart" [label]="'analytics.loading' | t" />
      </div>
    } @else if (empty) {
      <div class="table-card" data-testid="analytics-empty"><app-empty-state icon="chart" [title]="emptyText | t" /></div>
    } @else {
      <ng-content />
    }
  `,
})
export class PanelStateComponent {
  @Input() loading = false;
  @Input() error = false;
  @Input() empty = false;
  @Input() emptyText = 'analytics.empty';
  @Input() failedText = 'analytics.failed';
  @Output() retry = new EventEmitter<void>();
}
