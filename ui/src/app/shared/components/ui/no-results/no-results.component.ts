import { ChangeDetectionStrategy, Component, Input, inject } from '@angular/core';
import { TranslatePipe } from '../../../i18n/translate.pipe';
import { GlobalSearchService } from '../../../services/global-search.service';
import { EmptyStateComponent } from '../empty-state/empty-state.component';

/**
 * The page search matched nobody. Not an empty list: it says what was searched
 * for and offers to clear it (the field in the top bar follows).
 */
@Component({
  selector: 'app-no-results',
  imports: [EmptyStateComponent, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.Eager,
  host: { class: 'block', 'data-testid': 'no-results' },
  template: `
    <app-empty-state
      icon="search"
      [title]="'search.noResults' | t: { term: term.trim() }"
      [actionLabel]="'search.clear' | t"
      (action)="search.setSearchTerm('')"
    />
  `,
})
export class NoResultsComponent {
  @Input({ required: true }) term!: string;
  readonly search = inject(GlobalSearchService);
}
