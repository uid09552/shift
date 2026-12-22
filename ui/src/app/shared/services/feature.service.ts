import { Injectable, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, catchError, map, of, shareReplay, tap } from 'rxjs';

import { isPathDisabled } from './feature-catalogue';

export interface FeatureFlags {
  available: string[];
  disabled: string[];
}

/**
 * Which optional modules the tenant switched off. Read by the menu, the command
 * palette and the route guard; an unreachable answer counts as "all on", so a
 * hiccup never hides a page.
 */
@Injectable({ providedIn: 'root' })
export class FeatureService {
  /** The switched-off keys, once loaded. */
  readonly disabled = signal<ReadonlySet<string>>(new Set());

  private load$?: Observable<ReadonlySet<string>>;

  constructor(private http: HttpClient) {}

  /** Loads once; later calls share the answer. */
  ready(): Observable<ReadonlySet<string>> {
    this.load$ ??= this.http.get<FeatureFlags>('/api/v1/feature-flags').pipe(
      map((flags) => new Set(flags.disabled) as ReadonlySet<string>),
      catchError(() => of(new Set<string>() as ReadonlySet<string>)),
      tap((set) => this.disabled.set(set)),
      shareReplay(1),
    );
    return this.load$;
  }

  get(): Observable<FeatureFlags> {
    return this.http.get<FeatureFlags>('/api/v1/feature-flags');
  }

  save(disabled: string[]): Observable<FeatureFlags> {
    return this.http.put<FeatureFlags>('/api/v1/feature-flags', { disabled }).pipe(
      tap((flags) => {
        const set = new Set(flags.disabled) as ReadonlySet<string>;
        this.disabled.set(set);
        this.load$ = of(set);
      }),
    );
  }

  isPathDisabled(url: string): boolean {
    return isPathDisabled(url, this.disabled());
  }
}
