import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { EmptyStateComponent } from './empty-state.component';

describe('EmptyStateComponent', () => {
  let fixture: ComponentFixture<EmptyStateComponent>;
  const q = (testid: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testid}"]`);

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    fixture = TestBed.createComponent(EmptyStateComponent);
    fixture.componentRef.setInput('title', 'No shifts defined yet');
  });

  it('says what is missing', () => {
    fixture.componentRef.setInput('message', 'Shifts are the periods people work.');
    fixture.detectChanges();
    expect(q('empty-state-title')?.textContent).toContain('No shifts defined yet');
    expect(q('empty-state-message')?.textContent).toContain('Shifts are the periods people work.');
  });

  it('offers no action without a label', () => {
    fixture.detectChanges();
    expect(q('empty-state-action')).toBeNull();
    expect(q('empty-state-message')).toBeNull();
  });

  it('links to the next step', () => {
    fixture.componentRef.setInput('actionLabel', 'Create shift');
    fixture.componentRef.setInput('actionLink', '/shifts/new');
    fixture.detectChanges();
    const action = q('empty-state-action') as HTMLAnchorElement;
    expect(action.tagName).toBe('A');
    expect(action.textContent).toContain('Create shift');
    expect(action.getAttribute('href')).toBe('/shifts/new');
  });

  it('or asks the page to take it', () => {
    let clicks = 0;
    fixture.componentInstance.action.subscribe(() => clicks++);
    fixture.componentRef.setInput('actionLabel', 'Calculate a plan');
    fixture.detectChanges();
    const action = q('empty-state-action') as HTMLButtonElement;
    expect(action.tagName).toBe('BUTTON');
    action.click();
    expect(clicks).toBe(1);
  });

  it('is not a pill and has a 44px target', () => {
    fixture.componentRef.setInput('actionLabel', 'Create shift');
    fixture.detectChanges();
    const cls = q('empty-state-action')!.className;
    expect(cls).toContain('min-h-11');
    expect(cls).not.toContain('rounded-full');
  });
});
