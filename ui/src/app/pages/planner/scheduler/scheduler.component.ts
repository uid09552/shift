import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { PageBreadcrumbComponent } from '../../../shared/components/common/page-breadcrumb/page-breadcrumb.component';
import { TabItem, TabsComponent } from '../../../shared/components/ui/tabs/tabs.component';
import { LoadErrorComponent } from '../../../shared/components/ui/load-error/load-error.component';
import { TranslatePipe } from '../../../shared/i18n/translate.pipe';
import { TranslationService } from '../../../shared/i18n/translation.service';
import { SchedulerStore } from './scheduler.store';
import { PlanCheckState } from './plan-check.state';
import { ProposalChangesState } from './proposal-changes.state';
import { CalculateTabComponent } from './calculate-tab/calculate-tab.component';
import { ProposalTabComponent } from './proposal-tab/proposal-tab.component';
import { CheckTabComponent } from './check-tab/check-tab.component';
import { CompareTabComponent } from './compare-tab/compare-tab.component';
import { RunProgressComponent } from './run-progress/run-progress.component';
import { RunsTabComponent } from './runs-tab/runs-tab.component';

/**
 * The optimizer page: a header, the tabs and the tab on screen. Each tab is a
 * component of its own; what they share lives in `SchedulerStore` and
 * `PlanCheckState`, provided here so they live as long as the page.
 */
@Component({
  selector: 'app-scheduler',
  standalone: true,
  imports: [
    PageBreadcrumbComponent,
    TabsComponent,
    LoadErrorComponent,
    TranslatePipe,
    CalculateTabComponent,
    ProposalTabComponent,
    CheckTabComponent,
    CompareTabComponent,
    RunsTabComponent,
    RunProgressComponent,
  ],
  providers: [SchedulerStore, PlanCheckState, ProposalChangesState],
  templateUrl: './scheduler.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class SchedulerComponent implements OnInit {
  readonly store = inject(SchedulerStore);
  private readonly translations = inject(TranslationService);

  ngOnInit(): void {
    this.store.init();
  }

  /** Badges say what a tab holds without opening it. */
  get tabItems(): TabItem[] {
    const t = (key: string, params?: Record<string, string | number>) => this.translations.t(key, params);
    const open = this.store.check.openIssues;
    const running = this.store.planningTasks.filter((task) => task.status === 'scheduled').length;
    return [
      { id: 'calculate', label: t('scheduler.tab.calculate') },
      { id: 'proposal', label: t('scheduler.tab.proposal') },
      { id: 'check', label: t('scheduler.tab.check'), badge: open === null ? null : open || '✓' },
      { id: 'compare', label: t('scheduler.tab.compare'), disabled: this.store.compareCandidates.length < 2 },
      {
        id: 'runs',
        label: t('scheduler.tab.runs'),
        badge: running ? t('scheduler.tab.runningBadge', { count: running }) : this.store.allResults.length || null,
      },
    ];
  }
}
