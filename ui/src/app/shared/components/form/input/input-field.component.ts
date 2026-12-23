import { CommonModule } from '@angular/common';
import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';

@Component({
  selector: 'app-input-field',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="relative">
      <input
        [type]="type"
        [id]="id"
        [name]="name"
        [placeholder]="placeholder"
        [value]="value"
        [min]="min"
        [max]="max"
        [step]="step"
        [disabled]="disabled"
        [ngClass]="inputClasses"
        (input)="onInput($event)"
      />

      @if (hint) {
      <p class="mt-1.5 text-xs"
        [ngClass]="{
          'text-error-600 dark:text-error-400': error,
          'text-success-600 dark:text-success-400': success,
          'text-gray-500': !error && !success
        }">
        {{ hint }}
      </p>
      }
    </div>
  `,
})
export class InputFieldComponent {

  @Input() type: string = 'text';
  @Input() id?: string = '';
  @Input() name?: string = '';
  @Input() placeholder?: string = '';
  @Input() value: string | number = '';
  @Input() min?: string;
  @Input() max?: string;
  @Input() step?: number;
  @Input() disabled: boolean = false;
  @Input() success: boolean = false;
  @Input() error: boolean = false;
  @Input() hint?: string;
  @Input() className: string = '';

  @Output() valueChange = new EventEmitter<string | number>();

  get inputClasses(): string {
    let inputClasses = `h-8 w-full rounded-lg border appearance-none px-3 py-1 text-sm placeholder:text-gray-500 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-400 ${this.className}`;

    if (this.disabled) {
      inputClasses += ` text-gray-500 border-gray-100 bg-gray-100 cursor-not-allowed dark:bg-gray-800 dark:text-gray-500 dark:border-gray-800`;
    } else if (this.error) {
      inputClasses += ` border-error-600 dark:text-error-400 dark:border-error-400`;
    } else if (this.success) {
      inputClasses += ` border-success-600 dark:text-success-400 dark:border-success-400`;
    } else {
      inputClasses += ` bg-white text-gray-900 border-gray-300 dark:border-gray-600 dark:text-gray-100`;
    }
    return inputClasses;
  }

  onInput(event: Event) {
    const input = event.target as HTMLInputElement;
    // Half-typed ("-"): the browser reports '' — wait for the number.
    if (input.validity?.badInput) return;
    // An emptied number field is '' (not set), not 0.
    this.valueChange.emit(this.type === 'number' && input.value !== '' ? +input.value : input.value);
  }
}
