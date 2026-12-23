import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { WorkstationFormComponent } from './workstation-form.component';

describe('WorkstationFormComponent', () => {
  it('shows a negative minimum at the field and does not save it as 0', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(WorkstationFormComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const min = element.querySelector('[data-testid="workstation-min"]') as HTMLInputElement;
    min.value = '-3';
    min.dispatchEvent(new Event('input'));
    fixture.componentInstance.onNameChange('Ward 1');
    fixture.componentInstance.save();
    fixture.detectChanges();

    expect(min.value).toBe('-3');
    expect(min.getAttribute('aria-invalid')).toBe('true');
    expect(element.querySelector('[data-testid="number-error"]')?.textContent).toContain('0 or more');
    http.expectNone((r) => r.method === 'POST');
  });
});
