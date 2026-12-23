import { CommonModule } from '@angular/common';
import { AfterViewChecked, Component, ElementRef, HostListener, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { TranslatePipe } from '../../../i18n/translate.pipe';
import { ContextMenuItem, ContextMenuService, ContextMenuState } from './context-menu.service';

@Component({
  selector: 'app-context-menu',
  standalone: true,
  imports: [CommonModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './context-menu.component.html',
})
export class ContextMenuComponent implements AfterViewChecked {
  state: ContextMenuState | null = null;
  /** The item whose sub menu is showing; null is the top level. */
  submenu: ContextMenuItem | null = null;
  private focusFirst = false;

  @ViewChild('menuRef') menuRef?: ElementRef<HTMLDivElement>;

  constructor(private contextMenuService: ContextMenuService) {
    this.contextMenuService.state$.subscribe((s) => {
      this.state = s;
      this.submenu = null;
    });
  }

  /** Opened near the right or bottom edge, the menu moves back inside the window. */
  ngAfterViewChecked(): void {
    if (this.focusFirst) {
      this.focusFirst = false;
      this.menuRef?.nativeElement.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
    }
    const menu = this.menuRef?.nativeElement;
    if (!menu || !this.state) return;
    const inside = (at: number, size: number, window: number) => `${Math.max(8, Math.min(at, window - size - 8))}px`;
    menu.style.left = inside(this.state.x, menu.offsetWidth, document.documentElement.clientWidth);
    menu.style.top = inside(this.state.y, menu.offsetHeight, window.innerHeight);
  }

  get items(): ContextMenuItem[] {
    return this.submenu?.children ?? this.state?.items ?? [];
  }

  choose(item: ContextMenuItem): void {
    if (item.children) {
      this.show(item);
      return;
    }
    this.contextMenuService.close();
    item.action?.();
  }

  /** Into a sub menu, or (null) back out; the keyboard follows. */
  show(submenu: ContextMenuItem | null): void {
    this.submenu = submenu;
    this.focusFirst = true;
  }

  @HostListener('document:mousedown', ['$event'])
  onDocumentMouseDown(event: MouseEvent): void {
    if (!this.state) return;
    if (!this.menuRef?.nativeElement.contains(event.target as Node)) {
      this.contextMenuService.close();
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.submenu) this.show(null);
    else this.contextMenuService.close();
  }

  @HostListener('window:blur')
  onWindowBlur(): void {
    this.contextMenuService.close();
  }
}
