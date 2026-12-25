import { CommonModule } from '@angular/common';
import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { SafeHtmlPipe } from '../../../pipe/safe-html.pipe';

@Component({
  selector: 'app-button',
  imports: [
    CommonModule,
    SafeHtmlPipe,
  ],
  templateUrl: './button.component.html',
  styles: ``,
  changeDetection: ChangeDetectionStrategy.Eager,
  host: {

  },
})
export class ButtonComponent {

  @Input() size: 'sm' | 'md' = 'md';
  @Input() variant: 'primary' | 'outline' | 'danger' = 'primary';
  @Input() disabled = false;
  @Input() className = '';
  @Input() startIcon?: string; // SVG or icon class, or use ng-content for more flexibility
  @Input() endIcon?: string;

  @Output() btnClick = new EventEmitter<Event>();

  get sizeClasses(): string {
    // Cloudscape button: bold 14/20, 20px radius, 4px 20px padding (32px high); sm is the compact toolbar size.
    return this.size === 'sm'
      ? 'h-7 px-4 text-sm font-bold leading-5 whitespace-nowrap rounded-[20px]'
      : 'h-8 px-5 text-sm font-bold leading-5 whitespace-nowrap rounded-[20px]';
  }

  get variantClasses(): string {
    const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 dark:focus-visible:ring-brand-400 dark:focus-visible:ring-offset-gray-900';
    switch (this.variant) {
      case 'primary':
        return `bg-brand-500 text-white hover:bg-brand-700 active:bg-brand-700 disabled:bg-gray-100 disabled:text-gray-500 dark:bg-brand-400 dark:text-gray-950 dark:hover:bg-brand-300 dark:active:bg-brand-300 dark:disabled:bg-gray-800 dark:disabled:text-gray-500 ${focus}`;
      case 'danger':
        return `bg-error-600 text-white hover:bg-error-700 active:bg-error-800 disabled:bg-gray-100 disabled:text-gray-500 dark:bg-error-400 dark:text-gray-950 dark:hover:bg-error-300 dark:disabled:bg-gray-800 dark:disabled:text-gray-500 ${focus}`;
      case 'outline':
      default:
        // Cloudscape normal button: white, 2px accent border, accent label; hover tint and navy.
        return `bg-white text-brand-500 ring-2 ring-inset ring-brand-500 hover:bg-brand-50 hover:text-brand-700 hover:ring-brand-700 active:bg-brand-100 disabled:bg-white disabled:text-gray-500 disabled:ring-gray-200 dark:bg-gray-900 dark:text-brand-400 dark:ring-brand-400 dark:hover:bg-gray-800 dark:hover:text-brand-300 dark:hover:ring-brand-300 dark:disabled:bg-gray-900 dark:disabled:text-gray-500 dark:disabled:ring-gray-700 ${focus}`;
    }
  }

  get disabledClasses(): string {
    return this.disabled ? 'cursor-not-allowed' : '';
  }

  onClick(event: Event) {
    if (!this.disabled) {
      this.btnClick.emit(event);
    }
  }
}
