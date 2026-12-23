import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { FitViewportDirective } from './fit-viewport.directive';

@Component({
  imports: [FitViewportDirective],
  template: `<div appFitViewport style="position: fixed; top: 40px; right: -200px; width: 300px; height: 4000px"></div>`,
})
class HostComponent {}

describe('FitViewportDirective', () => {
  it('pulls a panel back inside the window and lets it scroll', () => {
    const fixture = TestBed.createComponent(HostComponent);
    document.body.appendChild(fixture.nativeElement);
    const panel = fixture.nativeElement.querySelector('div') as HTMLElement;
    panel.style.right = 'auto';
    panel.style.left = `${document.documentElement.clientWidth - 100}px`;
    fixture.detectChanges();

    const box = panel.getBoundingClientRect();
    expect(box.right).toBeLessThanOrEqual(document.documentElement.clientWidth);
    expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(panel.style.overflowY).toBe('auto');
    fixture.nativeElement.remove();
  });
});
