import { Injectable, inject } from '@angular/core';
import { Observable, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { Marked } from 'marked';
import {
  ValidationFinding,
  PlanFixReport,
  PlanValidationReport,
  PlanValidationService,
} from '../../../shared/services/plan-validation.service';
import { TranslationService } from '../../../shared/i18n/translation.service';

// The assistant answers in markdown; its own instance rather than the `marked`
// singleton so these options stay local to this screen.
const markdown = new Marked({ gfm: true, breaks: true });

function renderMarkdown(text: string | null | undefined): string {
  return text ? (markdown.parse(text, { async: false }) as string) : '';
}

/**
 * The assistant's check and repair of one proposal. Shared by the Check & fix
 * tab, the tab badge and Take as Plan (which reuses a check of the same result),
 * so it outlives switching tabs. Provided by the scheduler page.
 */
@Injectable()
export class PlanCheckState {
  private readonly validation = inject(PlanValidationService);
  private readonly translations = inject(TranslationService);

  validating = false;
  /** The result the report below belongs to — a report never outlives a switch of result. */
  validatedResultId: string | null = null;
  validationReport: PlanValidationReport | null = null;
  /** The assistant's markdown review, rendered for [innerHTML]. */
  validationSummaryHtml = '';
  validationError: string | null = null;

  // What the planner wants taken into account, in their own words. Optional:
  // the fix knows the rules, this is for what only they know ("Anna is off
  // sick Thursday", "leave the night team alone").
  fixInstruction = '';
  /** `repair` moves people around locally; `resolve` re-runs the optimizer. */
  fixStrategy: 'repair' | 'resolve' = 'repair';
  fixing = false;
  fixReport: PlanFixReport | null = null;
  /** The assistant's markdown report of the repair, rendered for [innerHTML]. */
  fixSummaryHtml = '';
  fixError: string | null = null;
  /** Collapsed by default — the change list can run to hundreds of lines. */
  showFixChanges = false;

  /** A different result is on screen: what was said about the last one no longer applies. */
  resultChanged(resultId: string): void {
    if (this.validatedResultId === resultId) return;
    this.validationReport = null;
    this.validationError = null;
    this.validationSummaryHtml = '';
    this.fixReport = null;
    this.fixError = null;
    this.validatedResultId = null;
  }

  /**
   * What the check found, per employee-day (`employeeId|date`): errors first,
   * the ward's own rules before the law's. Only for the result the report covers.
   */
  cellFindings(resultId: string): Map<string, ValidationFinding[]> {
    const report = this.reportFor(resultId);
    const map = new Map<string, ValidationFinding[]>();
    if (!report) return map;
    const all = [...report.findings, ...(report.legal?.findings ?? [])];
    all.sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'));
    for (const finding of all) {
      for (const cell of finding.cells ?? []) {
        const key = `${cell.employee_id}|${cell.date}`;
        const list = map.get(key);
        if (list) list.push(finding);
        else map.set(key, [finding]);
      }
    }
    return map;
  }

  /** The current report, if it covers `resultId`. */
  reportFor(resultId: string): PlanValidationReport | null {
    return this.validatedResultId === resultId ? this.validationReport : null;
  }

  /** Open issues for the tab badge: null before a check, 0 when clean. */
  get openIssues(): number | null {
    const r = this.validationReport;
    return r ? r.error_count + r.warning_count + (r.legal?.error_count ?? 0) : null;
  }

  /** Translation key for the verdict badge. */
  get verdictKey(): string {
    return `scheduler.verdict.${this.validationReport?.verdict ?? 'valid'}`;
  }

  /**
   * Has the assistant check a plan against the ward's rules.
   *
   * Runs against whatever is stored for this result — edits are persisted as
   * they are made, so the check always covers what is on screen rather than
   * the solver's original answer.
   */
  verify(resultId: string): void {
    if (this.validating) return;
    this.validating = true;
    this.validationError = null;
    this.validationReport = null;
    this.validationSummaryHtml = '';
    this.fixReport = null;
    this.fixError = null;
    this.fixSummaryHtml = '';
    this.validatedResultId = resultId;

    this.validation.validatePlan(resultId).subscribe({
      next: (report) => {
        this.validating = false;
        this.validationReport = report;
        this.validationSummaryHtml = renderMarkdown(report.summary);
      },
      error: (err: { error?: { error?: string } }) => {
        this.validating = false;
        // The agent explains what it could not reach in words worth passing on.
        this.validationError = err?.error?.error ?? this.translations.t('scheduler.verifyFailed');
      },
    });
  }

  /**
   * The check Take as Plan needs: this result's report if there is one, else a
   * fresh check (kept here, so Check & fix shows it). Null when it failed.
   */
  ensureReport(resultId: string): Observable<PlanValidationReport | null> {
    const current = this.reportFor(resultId);
    if (current) return of(current);
    return this.validation.validatePlan(resultId).pipe(
      map((report) => {
        this.validatedResultId = resultId;
        this.validationReport = report;
        this.validationSummaryHtml = renderMarkdown(report.summary);
        return report;
      }),
      catchError(() => of(null)),
    );
  }

  /**
   * Has the assistant fix what the check found. The repair is saved
   * server-side, so `reload` fetches the stored result rather than patching it
   * here — which guarantees the grid shows exactly what was stored.
   *
   * The report carries a fresh check of the repaired plan, so the verdict is
   * replaced with that instead of re-running the check.
   */
  fix(resultId: string, reload: () => void): void {
    if (this.fixing || this.validating) return;
    this.fixing = true;
    this.fixError = null;
    this.fixReport = null;
    this.fixSummaryHtml = '';
    this.showFixChanges = false;

    this.validation.fixPlan(resultId, this.fixInstruction.trim(), this.fixStrategy).subscribe({
      next: (report) => {
        this.fixing = false;
        this.fixReport = report;
        this.fixSummaryHtml = renderMarkdown(report.summary);
        // Its written review is dropped: the repair's own is below it.
        this.validatedResultId = resultId;
        this.validationReport = { ...report.after, summary: '' };
        this.validationSummaryHtml = '';
        this.fixInstruction = '';
        reload();
      },
      error: (err: { error?: { error?: string } }) => {
        this.fixing = false;
        this.fixError = err?.error?.error ?? this.translations.t('scheduler.fixFailed');
      },
    });
  }
}
