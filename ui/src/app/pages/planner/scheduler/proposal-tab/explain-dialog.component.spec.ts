import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslationService } from '../../../../shared/i18n/translation.service';
import { DayExplanation } from '../../../../shared/services/plan-validation.service';
import { axeFindings, inDarkTheme } from '../../../../shared/testing/axe';
import { ExplainDialogComponent } from './explain-dialog.component';

const ANSWER: DayExplanation = {
  employee_name: 'Anna',
  date: '2026-09-16',
  assignment: {
    shift_name: 'Late',
    workstation_name: 'Ward',
    reasons: [{ code: 'needed_workstation', params: { station: 'Ward', shift: 'Late', staffed: 1, minimum: 2 }, workstation: null }],
    qualification: 'exact',
    breaks: [{ code: 'something_new', params: {}, workstation: null }],
    against: ['preferred_off'],
    colleagues: { could: 1, names: ['Ben'], busy: 6, ruled_out: 3 },
  },
  wishes: [{
    shift_id: 'early',
    shift_name: 'Early',
    outcome: 'blocked',
    reasons: [{ code: 'rest_before', params: { hours: 8 }, workstation: null }],
    more: 0,
  }],
};

describe('ExplainDialogComponent', () => {
  let fixture: ComponentFixture<ExplainDialogComponent>;
  let http: HttpTestingController;
  let element: HTMLElement;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ExplainDialogComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    TestBed.inject(TranslationService).setLanguage('en');
    fixture = TestBed.createComponent(ExplainDialogComponent);
    http = TestBed.inject(HttpTestingController);
    element = fixture.nativeElement;
    document.body.appendChild(element);
    fixture.componentRef.setInput('resultId', 'r1');
    fixture.componentRef.setInput('periodStart', '2026-09-16');
    fixture.componentRef.setInput('periodEnd', '2026-09-30');
    fixture.componentRef.setInput('target', { employeeId: 'anna', employeeName: 'Anna', date: '2026-09-16' });
    fixture.detectChanges();
  });

  afterEach(() => {
    TestBed.inject(TranslationService).setLanguage('en');
    fixture.destroy();
    element.remove();
  });

  const answer = () => {
    http.expectOne('/agent/plan/explain').flush(ANSWER);
    fixture.detectChanges();
  };
  const button = (id: string) => element.querySelector<HTMLButtonElement>(`[data-testid="${id}"] button`)!;

  it('asks for the day and answers both questions', () => {
    const request = http.expectOne('/agent/plan/explain');
    expect(request.request.body).toEqual({ result_id: 'r1', employee_id: 'anna', date: '2026-09-16' });
    request.flush(ANSWER);
    fixture.detectChanges();
    const text = element.textContent!;
    expect(text).toContain('Why does Anna work here?');
    expect(text).toContain('Ward would have 1 of at least 2');
    expect(text).toContain('Why was the wish not fulfilled?');
    expect(text).toContain('Only 8 h rest after an earlier shift.');
    expect(text).toContain('Another rule does not allow it.');
  });

  it('words the answer in German', () => {
    TestBed.inject(TranslationService).setLanguage('de');
    answer();
    expect(element.textContent).toContain('Warum arbeitet Anna hier?');
    expect(element.textContent).toContain('Nur 8 h Ruhezeit');
  });

  it('pages through the period and ignores a late answer', () => {
    const first = http.expectOne('/agent/plan/explain');
    expect(button('explain-prev').disabled).toBeTrue();
    button('explain-next').click();
    expect(first.cancelled).toBeTrue();
    expect(http.expectOne('/agent/plan/explain').request.body.date).toBe('2026-09-17');
  });

  it('offers a retry when it fails', () => {
    http.expectOne('/agent/plan/explain').flush('no', { status: 502, statusText: 'Bad Gateway' });
    fixture.detectChanges();
    button('load-error-retry').click();
    http.expectOne('/agent/plan/explain');
  });

  it('is accessible, contrast included, in both themes', async () => {
    answer();
    const check = () => axeFindings(element.querySelector('[role="dialog"]') as HTMLElement, ['critical', 'serious']);
    expect(await check()).withContext('light').toEqual([]);
    expect(await inDarkTheme(check)).withContext('dark').toEqual([]);
  });
});
