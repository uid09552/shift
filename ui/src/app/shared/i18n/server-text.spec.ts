import { serverText } from './server-text';

describe('serverText', () => {
  it('translates a message with values', () => {
    expect(serverText("'name' has at most 100 characters", 'de')).toBe('„name“ darf höchstens 100 Zeichen haben');
    expect(serverText('solver_time_limit_seconds must be > 0', 'de')).toBe('Das Zeitlimit des Solvers muss größer als 0 sein');
  });

  it('translates the values that are server text themselves', () => {
    expect(serverText('This swap is already approved', 'de')).toBe('Dieser Tausch ist bereits genehmigt');
    expect(serverText('Cannot assign anyone there on 2026-05-04: Already working that day; Lacks ICU', 'de')).toBe(
      'Dort kann am 2026-05-04 niemand eingeteilt werden: An diesem Tag bereits im Dienst; Qualifikation fehlt: ICU',
    );
  });

  it('keeps English, and text it does not know', () => {
    expect(serverText('Not found', 'en')).toBe('Not found');
    expect(serverText('Something new', 'de')).toBe('Something new');
  });
});
