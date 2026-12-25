import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { CapabilityService, Capability, ImportResult } from '../../../shared/services/capability.service';
import { PageBreadcrumbComponent } from '../../../shared/components/common/page-breadcrumb/page-breadcrumb.component';
import { SavedNoticeComponent } from '../../../shared/components/form/form-page/saved-notice.component';
import { ButtonComponent } from '../../../shared/components/ui/button/button.component';
import { IconButtonComponent } from '../../../shared/components/ui/icon-button/icon-button.component';
import { LoadErrorComponent } from '../../../shared/components/ui/load-error/load-error.component';
import { SkeletonComponent } from '../../../shared/components/ui/skeleton/skeleton.component';
import { EmptyStateComponent } from '../../../shared/components/ui/empty-state/empty-state.component';
import { ImportDialogComponent } from '../../../shared/components/import-dialog/import-dialog.component';
import { ImportConfirmation } from '../../../shared/components/import-dialog/import.models';
import { ErrorNoticeComponent } from '../../../shared/components/ui/error-notice/error-notice.component';
import { apiErrorMessage } from '../../../shared/http/api-error';
import { ConfirmDialogService } from '../../../shared/components/ui/confirm-dialog/confirm-dialog.service';
import { ContextMenuService } from '../../../shared/components/ui/context-menu/context-menu.service';
import { TranslatePipe } from '../../../shared/i18n/translate.pipe';
import { TranslationService } from '../../../shared/i18n/translation.service';

@Component({
  selector: 'app-capabilities',
  standalone: true,
  imports: [
    SkeletonComponent,
    EmptyStateComponent,
    CommonModule,
    PageBreadcrumbComponent,
    SavedNoticeComponent,
    ButtonComponent,
    IconButtonComponent,
    LoadErrorComponent,
    ImportDialogComponent,
    ErrorNoticeComponent,
    TranslatePipe,
  ],
  template: `
    <app-page-breadcrumb pageTitle="nav.capabilities" />

    <app-saved-notice />

    <!-- Capabilities Table -->
    <div class="table-card">
      <div class="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <h3 class="text-lg font-semibold text-gray-800 dark:text-white/90">
          {{ 'capabilities.overview' | t }}
        </h3>
        <div class="flex flex-wrap items-center gap-2">
          <app-button size="sm" variant="outline" (btnClick)="downloadTemplate()">
            {{ 'config.downloadTemplate' | t }}
          </app-button>
          <app-button size="sm" variant="outline" (btnClick)="importFileInput.click()" [disabled]="importing">
            {{ (importing ? 'config.importing' : 'config.import') | t }}
          </app-button>
          <input
            #importFileInput
            type="file"
            accept=".xlsx,.xls,.xlsb,.ods"
            data-testid="capabilities-import-file"
            class="hidden"
            (change)="onImportFileSelected($event)"
          />
          <app-button
            size="sm"
            variant="primary"
            [startIcon]="plusIcon"
            (btnClick)="openAddForm()"
          >
            {{ 'capabilities.add' | t }}
          </app-button>
        </div>
      </div>

      <app-error-notice class="mx-5 mb-4" [message]="actionError" (dismiss)="actionError = null" />

      <app-import-dialog [file]="importFile" [preview]="previewImport" (cancel)="importFile = null" (confirmed)="runImport($event)" />

      @if (importResult) {
        <div
          data-testid="import-result"
          [attr.data-created]="importResult.created"
          [attr.data-skipped]="importResult.skipped"
          class="mx-5 mb-4 rounded-lg border px-4 py-3 text-sm transition-colors"
          [class]="importResult.errors.length === 0
            ? 'border-success-200 bg-success-50 text-success-700 dark:border-success-500/30 dark:bg-success-500/10 dark:text-success-400'
            : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400'"
        >
          <div class="flex items-start justify-between gap-3">
            <div>
              <p class="font-medium">
                {{ 'config.importFinished' | t: { created: importResult.created, skipped: importResult.skipped } }}
              </p>
              @if (importResult.errors.length > 0) {
                <ul class="mt-1.5 list-inside list-disc space-y-0.5">
                  @for (err of importResult.errors; track err.row) {
                    <li>{{ 'config.importRowError' | t: { row: err.row, message: err.message } }}</li>
                  }
                </ul>
              }
            </div>
            <button [attr.aria-label]="'common.close' | t" type="button" (click)="importResult = null" class="shrink-0 text-gray-400 transition-colors hover:text-gray-600 dark:hover:text-gray-300">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
          </div>
        </div>
      }

      <div class="table-scroll">
        <table class="table-base">
          <thead class="table-head">
            <tr>
              <th class="table-th">{{ 'common.name' | t }}</th>
              <th class="table-th">{{ 'capabilities.skillGroupLevel' | t }}</th>
              <th class="table-th">{{ 'config.id' | t }}</th>
              <th class="table-th table-actions">{{ 'common.actions' | t }}</th>
            </tr>
          </thead>
          <tbody class="table-striped">
            @if (loading) {
              <tr>
                <td colspan="4" class="p-0"><app-skeleton variant="table" [rows]="5" [cols]="4" [label]="\'capabilities.loading\' | t" /></td>
              </tr>
            } @else if (loadError) {
              <tr>
                <td colspan="4" class="p-0">
                  <app-load-error [message]="'capabilities.loadFailed' | t" (retry)="loadCapabilities()" />
                </td>
              </tr>
            } @else if (capabilities.length === 0) {
              <tr>
                <td colspan="4" class="p-0">
                  <app-empty-state
                    icon="inbox"
                    [title]="'capabilities.emptyTitle' | t"
                    [message]="'capabilities.emptyHint' | t"
                    [actionLabel]="'capabilities.add' | t"
                    (action)="openAddForm()"
                  />
                </td>
              </tr>
            } @else {
              @for (capability of capabilities; track capability.id) {
                <tr
                  class="table-tr"
                  data-testid="capability-row"
                  [attr.data-capability]="capability.name"
                  (dblclick)="openEditForm(capability)"
                  (contextmenu)="onRowContextMenu($event, capability)"
                >
                  <td class="table-td">
                    <span class="block font-medium text-gray-800 text-theme-sm dark:text-white/90">
                      {{ capability.name }}
                    </span>
                  </td>
                  <td class="table-td">
                    @if (capability.skill_group) {
                      <span
                        class="inline-flex items-center rounded-sm bg-brand-50 px-2.5 py-0.5 text-xs font-medium text-brand-700 dark:bg-brand-500/[0.15] dark:text-brand-400"
                      >
                        {{ capability.skill_group }} · L{{ capability.level }}
                      </span>
                    } @else {
                      <span class="text-xs text-gray-400 dark:text-gray-500">—</span>
                    }
                  </td>
                  <td class="table-td">
                    <span
                      class="inline-flex items-center rounded-sm bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-600 dark:bg-white/[0.08] dark:text-gray-300"
                    >
                      {{ capability.id.substring(0, 8) }}…
                    </span>
                  </td>
                  <td class="table-td table-actions">
                    <div class="flex items-center justify-end gap-1">
                      <app-icon-button icon="edit" [label]="'common.edit' | t" (btnClick)="openEditForm(capability)" />
                      <app-icon-button icon="delete" tone="danger" [label]="'common.delete' | t" (btnClick)="deleteCapability(capability)" />
                    </div>
                  </td>
                </tr>
              }
            }
          </tbody>
        </table>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: ``,
})
export class CapabilitiesComponent implements OnInit {
  capabilities: Capability[] = [];
  loading = true;
  /** The list request failed: shown instead of the empty state. */
  loadError = false;
  /** Why the last action failed, until dismissed or the next one succeeds. */
  actionError: string | null = null;
  plusIcon = `<svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" clip-rule="evenodd" d="M12 3.25C12.4142 3.25 12.75 3.58579 12.75 4V11.25H20C20.4142 11.25 20.75 11.5858 20.75 12C20.75 12.4142 20.4142 12.75 20 12.75H12.75V20C12.75 20.4142 12.4142 20.75 12 20.75C11.5858 20.75 11.25 20.4142 11.25 20V12.75H4C3.58579 12.75 3.25 12.4142 3.25 12C3.25 11.5858 3.58579 11.25 4 11.25H11.25V4C11.25 3.58579 11.5858 3.25 12 3.25Z" fill="currentColor"></path></svg>`;

  importing = false;
  importResult: ImportResult | null = null;
  /** The file chosen for import; the import dialog is open while there is one. */
  importFile: File | null = null;

  constructor(
    private capabilityService: CapabilityService,
    private confirmDialog: ConfirmDialogService,
    private contextMenu: ContextMenuService,
    private translations: TranslationService,
    private router: Router,
  ) {}

  ngOnInit(): void {
    this.loadCapabilities();
  }

  loadCapabilities(): void {
    this.loading = true;
    this.loadError = false;
    this.capabilityService.getCapabilities().subscribe({
      next: (capabilities) => {
        this.capabilities = capabilities;
        this.loading = false;
      },
      error: (err) => {
        console.error('Failed to load capabilities', err);
        this.loadError = true;
        this.loading = false;
      },
    });
  }

  openAddForm(): void {
    this.router.navigate(['/capabilities/new']);
  }

  openEditForm(capability: Capability): void {
    this.router.navigate(['/capabilities', capability.id, 'edit']);
  }

  downloadTemplate(): void {
    this.capabilityService.downloadTemplate().subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'capabilities_template.xlsx';
        a.click();
        URL.revokeObjectURL(url);
        this.actionError = null;
      },
      error: (err) => {
        console.error('Failed to download capability template', err);
        this.actionError = apiErrorMessage(err, 'common.downloadFailed', this.translations);
      },
    });
  }

  onImportFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // so the same file can be chosen again
    if (file) this.importFile = file; // opens the import dialog
  }

  /** The import dialog reads the file through this. */
  readonly previewImport = (file: File, sheet?: string) => this.capabilityService.previewImport(file, sheet);

  /** The dialog's answer: the file and the columns the user confirmed. */
  runImport({ file, mapping }: ImportConfirmation): void {
    this.importFile = null;
    this.importing = true;
    this.importResult = null;
    this.capabilityService.importFromFile(file, mapping).subscribe({
      next: (result) => {
        this.importResult = result;
        this.importing = false;
        this.actionError = null;
        this.loadCapabilities();
      },
      error: (err) => {
        console.error('Failed to import capabilities', err);
        this.actionError = apiErrorMessage(err, 'common.importFailed', this.translations);
        this.importing = false;
      },
    });
  }

  onRowContextMenu(event: MouseEvent, capability: Capability): void {
    this.contextMenu.open(event, [
      { label: this.translations.t('common.edit'), action: () => this.openEditForm(capability) },
      { label: this.translations.t('common.delete'), danger: true, action: () => this.deleteCapability(capability) },
    ]);
  }

  async deleteCapability(capability: Capability): Promise<void> {
    const ok = await this.confirmDialog.confirm({
      title: this.translations.t('capabilities.confirmDeleteTitle'),
      message: this.translations.t('capabilities.confirmDeleteMessage', { name: capability.name }),
      confirmLabel: this.translations.t('common.delete'),
      danger: true,
    });
    if (!ok) return;

    this.capabilityService.deleteCapability(capability.id).subscribe({
      next: () => {
        this.actionError = null;
        this.loadCapabilities();
      },
      error: (err) => {
        console.error('Failed to delete capability', err);
        this.actionError = apiErrorMessage(err, 'common.deleteFailed', this.translations);
      },
    });
  }
}
