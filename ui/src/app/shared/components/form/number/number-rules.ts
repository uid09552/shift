/**
 * What a number field accepts. The forms keep what was typed, say what is wrong
 * at the field and do not save it — never a silent correction, since 0 has a
 * meaning of its own in several of them (no minimum, no nights, no target).
 */
export interface NumberRule {
  min: number;
  max?: number;
  /** Fractions are fine (hours); by default only whole numbers. */
  decimal?: boolean;
}

export interface NumberError {
  key: 'form.wholeNumberMin' | 'form.wholeNumberRange' | 'form.numberRange';
  params: { min: number; max?: number };
}

/** `null` means "not set", which is always allowed. */
export function numberError(value: number | null | undefined, rule: NumberRule): NumberError | null {
  if (value === null || value === undefined) return null;
  const { min, max, decimal } = rule;
  const fits =
    Number.isFinite(value) && value >= min && (max === undefined || value <= max) && (decimal || Number.isInteger(value));
  if (fits) return null;
  if (decimal) return { key: 'form.numberRange', params: { min, max } };
  return max === undefined
    ? { key: 'form.wholeNumberMin', params: { min } }
    : { key: 'form.wholeNumberRange', params: { min, max } };
}

/** The value of a number input: an empty field is `empty`, anything else is kept as typed. */
export function typedNumber<T>(value: string | number | null | undefined, empty: T): number | T {
  return value === '' || value === null || value === undefined ? empty : Number(value);
}
