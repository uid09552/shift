import { CommonModule } from '@angular/common';
import { Component, ChangeDetectionStrategy } from '@angular/core';
import { RouterModule } from '@angular/router';
import { DropdownComponent } from '../../ui/dropdown/dropdown.component';
import { DropdownItemComponent } from '../../ui/dropdown/dropdown-item/dropdown-item.component';
import { ModalComponent } from '../../ui/modal/modal.component';
import { AuditLog, AuditLogService } from '../../../services/audit-log.service';
import { TranslatePipe } from '../../../i18n/translate.pipe';
import { TranslationService } from '../../../i18n/translation.service';
import { SwapNotificationService } from '../../../services/swap-notification.service';
import { RosterNoticeNotificationService } from '../../../services/roster-notice-notification.service';
import { UserService } from '../../../services/user.service';
import { Observable, combineLatest, map } from 'rxjs';

const MAX_NOTIFICATIONS = 10;

@Component({
  selector: 'app-notification-dropdown',
  templateUrl: './notification-dropdown.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [CommonModule, RouterModule, DropdownComponent, DropdownItemComponent, ModalComponent, TranslatePipe],
})
export class NotificationDropdownComponent {
  isOpen = false;

  /** What the badge counts: swaps to decide plus unseen changes to one's own shifts. */
  readonly attention$: Observable<number>;

  /** Only planners and admins may read the audit log; others see their own notices. */
  canReadAudit = false;
  logs: AuditLog[] = [];
  loading = false;
  loaded = false;

  showDetail = false;
  selectedLog: AuditLog | null = null;

  constructor(
    private auditLogService: AuditLogService,
    private translations: TranslationService,
    readonly swaps: SwapNotificationService,
    readonly changes: RosterNoticeNotificationService,
    users: UserService,
  ) {
    users.canPlan().subscribe((ok) => (this.canReadAudit = ok));
    // Two things are polled, so they show without opening the dropdown: shift
    // swaps awaiting a decision (planners only, a no-op for everyone else) and
    // changes to the caller's own published shifts they have not seen yet.
    swaps.start();
    changes.start();
    this.attention$ = combineLatest([swaps.pending$, changes.unread$]).pipe(
      map(([pending, unread]) => pending + unread),
    );
  }

  /** Notifications are only fetched once the user opens the dropdown — no background polling. */
  toggleDropdown(): void {
    this.isOpen = !this.isOpen;
    if (this.isOpen) {
      if (this.canReadAudit) this.loadLogs();
      this.swaps.refresh();
      this.changes.refresh();
    }
  }

  private loadLogs(): void {
    this.loading = true;
    this.auditLogService.listAuditLogs({ limit: MAX_NOTIFICATIONS }).subscribe({
      next: (r) => {
        this.logs = r.data.slice(0, MAX_NOTIFICATIONS);
        this.loading = false;
        this.loaded = true;
      },
      error: (e) => {
        console.error('Failed to load audit log notifications:', e);
        this.loading = false;
      },
    });
  }

  closeDropdown(): void {
    this.isOpen = false;
  }

  openDetail(log: AuditLog): void {
    this.selectedLog = log;
    this.showDetail = true;
    this.closeDropdown();
  }

  closeDetail(): void {
    this.showDetail = false;
    this.selectedLog = null;
  }

  /** "employee.create" -> "Employee created" */
  actionLabel(action: string): string {
    const [entity, verb] = action.split('.');
    const verbLabel: Record<string, string> = {
      create: this.translations.t('notifications.verb.create'),
      update: this.translations.t('notifications.verb.update'),
      delete: this.translations.t('notifications.verb.delete'),
      optimize: this.translations.t('notifications.verb.optimize'),
    };
    const entityLabel = entity ? entity.charAt(0).toUpperCase() + entity.slice(1).replace(/_/g, ' ') : action;
    return `${entityLabel} ${verbLabel[verb] ?? verb ?? ''}`.trim();
  }

  relativeTime(isoDate: string): string {
    const date = new Date(isoDate.endsWith('Z') ? isoDate : isoDate + 'Z');
    const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
    if (seconds < 60) return 'just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} hr ago`;
    const days = Math.floor(hours / 24);
    return `${days} day${days > 1 ? 's' : ''} ago`;
  }

  /** Pretty-prints `changes` as JSON when possible, otherwise returns it as-is. */
  formatChanges(changes: string | null): string {
    if (!changes) return '—';
    try {
      return JSON.stringify(JSON.parse(changes), null, 2);
    } catch {
      return changes;
    }
  }
}
