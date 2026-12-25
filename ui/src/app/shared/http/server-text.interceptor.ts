import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { serverText } from '../i18n/server-text';
import { TranslationService } from '../i18n/translation.service';

/** Puts a server's error message into the UI's language, for every page at once. */
export const serverTextInterceptor: HttpInterceptorFn = (req, next) => {
  const i18n = inject(TranslationService);
  return next(req).pipe(
    catchError((error: unknown) => {
      if (error instanceof HttpErrorResponse && typeof error.error?.error === 'string') {
        const body = { ...error.error, error: serverText(error.error.error, i18n.language()) };
        return throwError(
          () =>
            new HttpErrorResponse({
              error: body,
              headers: error.headers,
              status: error.status,
              statusText: error.statusText,
              url: error.url ?? undefined,
            }),
        );
      }
      return throwError(() => error);
    }),
  );
};
