import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, HostListener, inject } from '@angular/core';
import { TranslatePipe } from '../../../i18n/translate.pipe';
import { UndoService } from '../../../services/undo.service';

/** Typing in a field keeps the field's own Ctrl+Z. */
function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

/**
 * The undo toast ("Shift moved · Undo") and the Ctrl+Z / ⌘Z shortcut, once
 * for the whole app (in the layout). Flat: a white panel with a hairline, no
 * shadow; a polite live region, so a screen reader hears what was done.
 */
@Component({
  selector: 'app-undo-toast',
  standalone: true,
  imports: [AsyncPipe, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="pointer-events-none fixed inset-x-0 bottom-4 z-99999 flex justify-center px-4" aria-live="polite">
      @if (undo.toast$ | async; as toast) {
        <div
          class="pointer-events-auto flex min-h-11 max-w-md items-center gap-4 rounded-lg border border-gray-300 bg-white py-1.5 pr-1.5 pl-4 text-sm text-gray-800 dark:border-gray-700 dark:bg-gray-800 dark:text-white/90"
          role="status"
          data-testid="undo-toast"
        >
          <span class="min-w-0 flex-1 truncate" data-testid="undo-toast-label">
            @switch (toast.state) {
              @case ('running') { {{ 'undo.running' | t }} }
              @case ('undone') { {{ 'undo.done' | t: { label: toast.label } }} }
              @case ('failed') { {{ 'undo.failed' | t: { label: toast.label } }} }
              @default { {{ toast.label }} }
            }
          </span>
          @if (toast.state === 'ready') {
            <button
              type="button"
              class="min-h-9 rounded-lg px-3 font-medium text-brand-500 hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-500/15"
              (click)="undo.undo(toast.entry)"
              [attr.aria-keyshortcuts]="'Control+Z'"
              data-testid="undo-toast-undo"
            >{{ 'undo.action' | t }}</button>
          }
          <button
            type="button"
            class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-white/[0.05]"
            [attr.aria-label]="'common.close' | t"
            (click)="undo.dismiss()"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </div>
      }
    </div>
  `,
})
export class UndoToastComponent {
  readonly undo = inject(UndoService);

  @HostListener('document:keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    if (event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    if (event.defaultPrevented || isEditable(event.target)) return;
    // A dialog open on top: its own business, not the page's edits.
    if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    if (!this.undo.canUndo) return;
    event.preventDefault();
    void this.undo.undoLast();
  }
}
