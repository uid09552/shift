/**
 * Optional modules an admin may switch off (Configuration → Features). Mirrors
 * `FEATURES` in the backend (`services/features.rs`). Anything not listed here —
 * overview, schedule, shifts, workstations, capabilities, employees, scheduler,
 * planner settings, users — is base functionality and always on.
 */
export type FeatureKey =
  | 'changes' | 'leave' | 'open_shifts' | 'employee_calendar' | 'rotations' | 'scenarios'
  | 'fairness' | 'ontology' | 'analytics' | 'forecast' | 'staffing_rules' | 'wish_settings'
  | 'notifications' | 'audit_log';

export interface FeatureInfo {
  key: FeatureKey;
  /** Translation keys, `features.<key>` and `features.<key>.hint`. */
  label: string;
  hint: string;
  /** Routes that go away with it (first path segment is what counts). */
  paths: string[];
}

const f = (key: FeatureKey, ...paths: string[]): FeatureInfo => ({
  key,
  label: `features.${key}`,
  hint: `features.${key}.hint`,
  paths,
});

export const FEATURE_CATALOGUE: readonly FeatureInfo[] = [
  f('changes', '/changes'),
  f('leave', '/leave'),
  f('open_shifts', '/open-shifts'),
  f('employee_calendar', '/employee-calendar'),
  f('rotations', '/rotations'),
  f('scenarios', '/scenarios'),
  f('fairness', '/fairness'),
  f('ontology', '/ontology', '/relationships'),
  f('analytics', '/analytics'),
  f('forecast', '/forecast'),
  f('staffing_rules', '/staffing-rules'),
  f('wish_settings', '/wish-settings'),
  f('notifications', '/notifications'),
  f('audit_log', '/audit-log'),
];

/** The first path segment of a URL: `/leave/x?y=1` → `/leave`. */
export function firstSegment(url: string): string {
  const path = url.split(/[?#]/)[0];
  return '/' + (path.split('/').filter(Boolean)[0] ?? '');
}

/** Whether `url` belongs to a module that is switched off. */
export function isPathDisabled(url: string, disabled: ReadonlySet<string>): boolean {
  if (disabled.size === 0) return false;
  const seg = firstSegment(url);
  return FEATURE_CATALOGUE.some((feature) => disabled.has(feature.key) && feature.paths.includes(seg));
}
