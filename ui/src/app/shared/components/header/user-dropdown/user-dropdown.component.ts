import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { DropdownComponent } from '../../ui/dropdown/dropdown.component';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { UserService, UserInfo } from '../../../services/user.service';
import { forgetChatSession } from '../../../services/chat.service';
import { TranslatePipe } from '../../../i18n/translate.pipe';
import { clearSelection } from '../../../../pages/planner/employee-calendar/remembered-selection';

@Component({
  selector: 'app-user-dropdown',
  templateUrl: './user-dropdown.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [CommonModule, RouterModule, DropdownComponent, TranslatePipe],
})
export class UserDropdownComponent implements OnInit {
  isOpen = false;
  userInfo: UserInfo = {};
  /** Admins reopen the first-run setup guide from here. */
  isAdmin = false;

  constructor(private userService: UserService) {}

  ngOnInit() {
    this.userService.getSelf().subscribe({
      next: (info) => (this.userInfo = info),
      error: () => {},
    });
    this.userService.isAdmin().subscribe((isAdmin) => (this.isAdmin = isAdmin));
  }

  get displayName(): string {
    return this.userInfo.name ?? this.userInfo.preferred_username ?? '';
  }

  get displayEmail(): string {
    return this.userInfo.email ?? '';
  }

  toggleDropdown() {
    this.isOpen = !this.isOpen;
  }

  closeDropdown() {
    this.isOpen = false;
  }

  signOut() {
    // The next login opens the employee calendar on the user's own employee.
    clearSelection();
    // …and with an assistant chat of their own.
    forgetChatSession();
    // Offline copies of this person's shifts must not outlive the session.
    navigator.serviceWorker?.controller?.postMessage('clear-data');
    this.leaveTo('/logout');
  }

  /** A full-page navigation: the gateway ends the session there. */
  leaveTo(url: string) {
    window.location.href = url;
  }
}
