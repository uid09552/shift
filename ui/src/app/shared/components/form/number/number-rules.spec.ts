import { numberError, typedNumber } from './number-rules';

describe('number rules', () => {
  it('keeps what was typed and tells apart an empty field from 0', () => {
    expect(typedNumber('', null)).toBeNull();
    expect(typedNumber('', 1)).toBe(1);
    expect(typedNumber('0', 1)).toBe(0);
    expect(typedNumber('-3', 1)).toBe(-3);
  });

  it('refuses negative, fractional and out-of-range values instead of correcting them', () => {
    expect(numberError(-3, { min: 0 })?.key).toBe('form.wholeNumberMin');
    expect(numberError(2.5, { min: 0 })?.key).toBe('form.wholeNumberMin');
    expect(numberError(6, { min: 0, max: 5 })?.key).toBe('form.wholeNumberRange');
    expect(numberError(-5, { min: 0, max: 168, decimal: true })?.key).toBe('form.numberRange');
    expect(numberError(NaN, { min: 0 })).not.toBeNull();
  });

  it('accepts 0, a fraction where allowed, and "not set"', () => {
    expect(numberError(0, { min: 0 })).toBeNull();
    expect(numberError(38.5, { min: 0, max: 168, decimal: true })).toBeNull();
    expect(numberError(null, { min: 0 })).toBeNull();
  });
});
