import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { NotificationDropdownComponent } from './notification-dropdown.component';

describe('NotificationDropdownComponent', () => {
  function open(role: string) {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(NotificationDropdownComponent);
    const http = TestBed.inject(HttpTestingController);
    http.match('/api/v1/self').forEach((r) => r.flush({ roles: [role] }));
    fixture.componentInstance.toggleDropdown();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const auditRequests = http.match((r) => r.url === '/api/v1/audit-logs').length;
    const link = page.querySelector('[data-testid="notifications-view-all"]');
    const none = page.querySelector('[data-testid="notifications-none"]');
    fixture.destroy();
    return { auditRequests, link, none };
  }

  it('offers the audit log to a planner', () => {
    const { auditRequests, link, none } = open('shift-planner');
    expect(auditRequests).toBe(1);
    expect(link).not.toBeNull();
    expect(none).toBeNull();
  });

  it('neither asks for nor links to the audit log for a viewer', () => {
    const { auditRequests, link, none } = open('shift-viewer');
    expect(auditRequests).toBe(0);
    expect(link).toBeNull();
    expect(none).not.toBeNull();
  });
});
