import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';

import { PageBreadcrumbComponent } from '../../../shared/components/common/page-breadcrumb/page-breadcrumb.component';
import { ButtonComponent } from '../../../shared/components/ui/button/button.component';
import { SkeletonComponent } from '../../../shared/components/ui/skeleton/skeleton.component';
import { TranslatePipe } from '../../../shared/i18n/translate.pipe';
import { FEATURE_CATALOGUE } from '../../../shared/services/feature-catalogue';
import { FeatureService } from '../../../shared/services/feature.service';

/** Configuration → Features: switch optional modules off to keep the menu to what is needed. */
@Component({
  selector: 'app-features',
  standalone: true,
  imports: [CommonModule, PageBreadcrumbComponent, ButtonComponent, SkeletonComponent, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <app-page-breadcrumb pageTitle="nav.features" />

    <p class="mb-6 max-w-2xl text-sm text-gray-700 dark:text-gray-300">{{ 'features.intro' | t }}</p>

    @if (loading) {
      <div class="rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-white/[0.03]">
        <app-skeleton variant="lines" [rows]="6" [label]="'features.loading' | t" />
      </div>
    } @else {
      @if (message) {
        <div
          role="status"
          class="mb-4 rounded-xl border px-4 py-3 text-sm"
          [class]="failed
            ? 'border-error-200 bg-error-50 text-error-700 dark:border-error-500/30 dark:bg-error-500/10 dark:text-error-400'
            : 'border-success-200 bg-success-50 text-success-700 dark:border-success-500/30 dark:bg-success-500/10 dark:text-success-400'"
        >{{ message | t }}</div>
      }

      <div class="overflow-hidden rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
        <div class="px-5 py-4 sm:px-6">
          <h3 class="type-container-title text-gray-900 dark:text-white/90">{{ 'features.section' | t }}</h3>
          <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">{{ 'features.sectionSub' | t }}</p>
        </div>
        <ul class="divide-y divide-gray-200 border-t border-gray-200 dark:divide-gray-800 dark:border-gray-800">
          @for (feature of catalogue; track feature.key) {
            <li class="flex items-center justify-between gap-4 px-5 py-3 sm:px-6">
              <div class="min-w-0">
                <span [id]="'feature-' + feature.key" class="block text-sm font-bold text-gray-900 dark:text-white/90">{{ feature.label | t }}</span>
                <span class="block text-xs text-gray-500 dark:text-gray-400">{{ feature.hint | t }}</span>
              </div>
              <button
                type="button"
                role="switch"
                [attr.aria-checked]="isOn(feature.key)"
                [attr.aria-labelledby]="'feature-' + feature.key"
                [attr.data-testid]="'feature-' + feature.key"
                (click)="toggle(feature.key)"
                class="relative h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
                [class]="isOn(feature.key) ? 'bg-brand-500' : 'bg-gray-300 dark:bg-gray-600'"
              >
                <span
                  class="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white transition-transform"
                  [class.translate-x-5]="isOn(feature.key)"
                ></span>
              </button>
            </li>
          }
        </ul>
      </div>

      <div class="mt-4 flex items-center gap-3">
        <app-button data-testid="features-save" [disabled]="saving || !dirty" (click)="save()">{{ 'common.save' | t }}</app-button>
        <app-button variant="outline" [disabled]="saving || !dirty" (click)="reset()">{{ 'common.cancel' | t }}</app-button>
      </div>
    }
  `,
})
export class FeaturesComponent implements OnInit {
  readonly catalogue = FEATURE_CATALOGUE;
  loading = true;
  saving = false;
  failed = false;
  message: string | null = null;

  private saved = new Set<string>();
  private off = new Set<string>();

  constructor(private features: FeatureService, private cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.features.get().subscribe({
      next: (flags) => {
        this.saved = new Set(flags.disabled);
        this.off = new Set(flags.disabled);
        this.loading = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.loading = false;
        this.failed = true;
        this.message = 'features.loadFailed';
        this.cdr.markForCheck();
      },
    });
  }

  isOn(key: string): boolean {
    return !this.off.has(key);
  }

  get dirty(): boolean {
    return this.off.size !== this.saved.size || [...this.off].some((k) => !this.saved.has(k));
  }

  toggle(key: string): void {
    this.message = null;
    if (this.off.has(key)) this.off.delete(key);
    else this.off.add(key);
  }

  reset(): void {
    this.off = new Set(this.saved);
    this.message = null;
  }

  save(): void {
    this.saving = true;
    this.message = null;
    this.features.save([...this.off]).subscribe({
      next: (flags) => {
        this.saved = new Set(flags.disabled);
        this.off = new Set(flags.disabled);
        this.saving = false;
        this.failed = false;
        this.message = 'features.saved';
        this.cdr.markForCheck();
      },
      error: () => {
        this.saving = false;
        this.failed = true;
        this.message = 'features.saveFailed';
        this.cdr.markForCheck();
      },
    });
  }
}
