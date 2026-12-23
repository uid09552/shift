import { CommonModule } from '@angular/common';
import { AfterViewChecked, Component, ElementRef, HostListener, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { ContextMenuService, ContextMenuState } from './context-menu.service';

@Component({
  selector: 'app-context-menu',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './context-menu.component.html',
})
export class ContextMenuComponent implements AfterViewChecked {
  state: ContextMenuState | null = null;

  @ViewChild('menuRef') menuRef?: ElementRef<HTMLDivElement>;

  constructor(private contextMenuService: ContextMenuService) {
    this.contextMenuService.state$.subscribe((s) => (this.state = s));
  }

  /** Opened near the right or bottom edge, the menu moves back inside the window. */
  ngAfterViewChecked(): void {
    const menu = this.menuRef?.nativeElement;
    if (!menu || !this.state) return;
    const inside = (at: number, size: number, window: number) => `${Math.max(8, Math.min(at, window - size - 8))}px`;
    menu.style.left = inside(this.state.x, menu.offsetWidth, document.documentElement.clientWidth);
    menu.style.top = inside(this.state.y, menu.offsetHeight, window.innerHeight);
  }

  runAction(action?: () => void): void {
    this.contextMenuService.close();
    action?.();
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
    this.contextMenuService.close();
  }

  @HostListener('window:blur')
  onWindowBlur(): void {
    this.contextMenuService.close();
  }
}
