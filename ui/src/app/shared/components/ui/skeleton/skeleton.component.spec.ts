import { ComponentFixture, TestBed } from '@angular/core/testing';

import { SkeletonComponent } from './skeleton.component';

describe('SkeletonComponent', () => {
  let fixture: ComponentFixture<SkeletonComponent>;
  const el = (): HTMLElement => fixture.nativeElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(SkeletonComponent);
  });

  it('announces loading once, with the bars hidden from assistive technology', () => {
    fixture.detectChanges();
    const status = el().querySelector('[role="status"]')!;
    expect(status.getAttribute('aria-label')).toBe('Loading…');
    expect(el().querySelector('.sr-only')?.textContent).toContain('Loading…');
    expect(el().querySelector('[aria-hidden="true"]')).not.toBeNull();
  });

  it('says what is loading when told', () => {
    fixture.componentRef.setInput('label', 'Loading the roster…');
    fixture.detectChanges();
    expect(el().querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Loading the roster…');
  });

  for (const variant of ['lines', 'table', 'grid', 'cards'] as const) {
    it(`draws the asked number of rows as ${variant}`, () => {
      fixture.componentRef.setInput('variant', variant);
      fixture.componentRef.setInput('rows', 3);
      fixture.detectChanges();
      expect(el().querySelectorAll('[data-testid="skeleton-row"]').length).toBe(3);
      expect(el().querySelector('[data-testid="skeleton"]')?.getAttribute('data-variant')).toBe(variant);
    });
  }

  it('draws a column per day in a grid', () => {
    fixture.componentRef.setInput('variant', 'grid');
    fixture.componentRef.setInput('rows', 1);
    fixture.componentRef.setInput('cols', 7);
    fixture.detectChanges();
    // the label cell, then the days
    expect(el().querySelector('[data-testid="skeleton-row"]')!.children.length).toBe(8);
  });

  it('is flat and stops pulsing for reduced motion', () => {
    fixture.detectChanges();
    const root = el().querySelector('[data-testid="skeleton"]')!;
    expect(root.className).toContain('motion-safe:animate-pulse');
    expect(el().innerHTML).not.toMatch(/shadow-/);
  });
});
