import { Pipe, PipeTransform, inject } from '@angular/core';
import { serverText } from './server-text';
import { TranslationService } from './translation.service';

/** `{{ reason | serverText }}` — impure, so a language switch applies at once. */
@Pipe({ name: 'serverText', standalone: true, pure: false })
export class ServerTextPipe implements PipeTransform {
  private readonly i18n = inject(TranslationService);

  transform(text: string): string {
    return serverText(text, this.i18n.language());
  }
}
