import { inject } from '@angular/core';
import { CanActivateChildFn, Router } from '@angular/router';
import { map } from 'rxjs';

import { isPathDisabled } from '../services/feature-catalogue';
import { FeatureService } from '../services/feature.service';

/** A page of a module an admin switched off sends the visitor to the overview. */
export const featureGuard: CanActivateChildFn = (_route, state) => {
  const router = inject(Router);
  return inject(FeatureService)
    .ready()
    .pipe(map((disabled) => !isPathDisabled(state.url, disabled) || router.parseUrl('/')));
};
