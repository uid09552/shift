import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { TranslatePipe } from '../../../i18n/translate.pipe';
import { NumberError } from './number-rules';

/** The message under a number field whose value will not be saved. */
@Component({
  selector: 'app-number-error',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    @if (error; as e) {
      <p class="mt-1 text-xs text-error-600 dark:text-error-400" role="alert" data-testid="number-error">
        @if (label) { {{ label }}: }{{ e.key | t: e.params }}
      </p>
    }
  `,
})
export class NumberErrorComponent {
  @Input() error: NumberError | null = null;
  /** Which field, where the message cannot sit directly under it. */
  @Input() label = '';
}
