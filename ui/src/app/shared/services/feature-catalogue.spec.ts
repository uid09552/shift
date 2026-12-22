import { FEATURE_CATALOGUE, firstSegment, isPathDisabled } from './feature-catalogue';

describe('feature catalogue', () => {
  const off = (...keys: string[]) => new Set(keys);

  it('takes the first path segment, ignoring query and fragment', () => {
    expect(firstSegment('/leave/x?y=1#z')).toBe('/leave');
    expect(firstSegment('/')).toBe('/');
    expect(firstSegment('')).toBe('/');
  });

  it('closes the pages of a switched-off module, forms included', () => {
    expect(isPathDisabled('/leave', off('leave'))).toBeTrue();
    expect(isPathDisabled('/leave?tab=queue', off('leave'))).toBeTrue();
    expect(isPathDisabled('/open-shifts', off('leave'))).toBeFalse();
  });

  it('closes every route of a module (the Ontology page has an old name)', () => {
    expect(isPathDisabled('/ontology', off('ontology'))).toBeTrue();
    expect(isPathDisabled('/relationships', off('ontology'))).toBeTrue();
  });

  it('never closes base pages, whatever is switched off', () => {
    const all = new Set(FEATURE_CATALOGUE.map((f) => f.key as string));
    for (const base of ['/', '/kalender', '/shifts', '/workstations', '/capabilities', '/user-profiles', '/scheduler', '/planner-settings', '/users', '/features', '/my-shifts']) {
      expect(isPathDisabled(base, all)).withContext(base).toBeFalse();
    }
  });

  it('has no path claimed by two modules', () => {
    const paths = FEATURE_CATALOGUE.flatMap((f) => f.paths);
    expect(new Set(paths).size).toBe(paths.length);
  });
});
