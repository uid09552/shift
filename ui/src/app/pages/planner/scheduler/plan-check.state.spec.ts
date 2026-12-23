import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';

import { PlanCheckState } from './plan-check.state';
import { PlanValidationReport, PlanValidationService, ValidationFinding } from '../../../shared/services/plan-validation.service';

const finding = (rule: string, severity: 'error' | 'warning', cells: [string, string][], statute?: string): ValidationFinding => ({
  rule, severity, title: rule, detail: '', count: cells.length, examples: [], statute,
  cells: cells.map(([employee_id, date]) => ({ employee_id, date })),
});

function report(findings: ValidationFinding[], legal: ValidationFinding[] = []): PlanValidationReport {
  return {
    result_id: 'r1', verdict: 'invalid', error_count: findings.length, warning_count: 0, findings,
    legal: { profile: 'arbzg_de', compliant: false, error_count: legal.length, findings: legal },
  } as unknown as PlanValidationReport;
}

describe('PlanCheckState.cellFindings', () => {
  let state: PlanCheckState;
  let current: PlanValidationReport;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [PlanCheckState, { provide: PlanValidationService, useValue: { validatePlan: () => of(current) } }],
    });
    state = TestBed.inject(PlanCheckState);
  });

  function check(r: PlanValidationReport): void {
    current = r;
    state.verify('r1');
  }

  it('is empty before a check, and for another result', () => {
    expect(state.cellFindings('r1').size).toBe(0);
    check(report([finding('min_rest', 'error', [['anna', '2026-09-07']])]));
    expect(state.cellFindings('r2').size).toBe(0);
  });

  it('collects the findings of each employee-day, the law\'s with the ward\'s', () => {
    check(report(
      [finding('min_rest', 'error', [['anna', '2026-09-07'], ['anna', '2026-09-08']])],
      [finding('legal_day_hours', 'error', [['anna', '2026-09-07']], 'ArbZG §3')],
    ));
    const cells = state.cellFindings('r1');
    expect(cells.get('anna|2026-09-07')?.map((f) => f.rule)).toEqual(['min_rest', 'legal_day_hours']);
    expect(cells.get('anna|2026-09-08')?.map((f) => f.rule)).toEqual(['min_rest']);
    expect(cells.get('anna|2026-09-09')).toBeUndefined();
  });

  it('puts errors before warnings', () => {
    check(report([
      finding('preferred_off_violated', 'warning', [['anna', '2026-09-07']]),
      finding('employee_unavailable', 'error', [['anna', '2026-09-07']]),
    ]));
    expect(state.cellFindings('r1').get('anna|2026-09-07')?.map((f) => f.severity)).toEqual(['error', 'warning']);
  });

  it('ignores findings about a slot or a period (no cells)', () => {
    check(report([{ rule: 'shift_under_min', severity: 'warning', title: '', detail: '', count: 1, examples: [] }]));
    expect(state.cellFindings('r1').size).toBe(0);
  });
});
