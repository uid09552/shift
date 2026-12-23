import { AfterViewInit, Directive, ElementRef, HostListener, inject } from '@angular/core';

const GAP = 8;

/**
 * Keeps a drop-down panel on screen: moved left when it would end past the right
 * edge (never under the side navigation, whose width `<main>` starts after), and
 * scrolled inside itself when it would end below the window.
 */
@Directive({ selector: '[appFitViewport]' })
export class FitViewportDirective implements AfterViewInit {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  ngAfterViewInit(): void {
    this.fit();
  }

  @HostListener('window:resize')
  fit(): void {
    const style = this.element.style;
    style.marginLeft = style.maxWidth = style.maxHeight = '';
    const min = (this.element.closest('main')?.getBoundingClientRect().left ?? 0) + GAP;
    const max = document.documentElement.clientWidth - GAP;
    style.maxWidth = `${max - min}px`;
    const box = this.element.getBoundingClientRect();
    const shift = Math.min(box.right - max, box.left - min);
    if (shift > 0) style.marginLeft = `${-shift}px`;
    // Too little room to be usable below the button: leave it to the page to scroll.
    const height = window.innerHeight - box.top - GAP;
    if (height > 200) {
      style.maxHeight = `${height}px`;
      style.overflowY = 'auto';
    }
  }
}
