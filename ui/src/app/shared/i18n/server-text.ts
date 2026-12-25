import { Language } from './translation.service';
import { SERVER_MESSAGES_DE } from './server-messages.de';

interface Rule {
  pattern: RegExp;
  german: string;
  literal: number;
}

const PLACEHOLDER = /\{[^{}]*\}/g;

const RULES: Rule[] = SERVER_MESSAGES_DE.map(([english, german]) => {
  const parts = english.split(PLACEHOLDER);
  const source = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.*?)');
  return { pattern: new RegExp(`^${source}$`, 's'), german, literal: parts.join('').length };
  // The most specific template first: "No such shift: {x}" before "No such {kind}".
}).sort((a, b) => b.literal - a.literal);

function translate(text: string, depth: number): string {
  for (const rule of RULES) {
    const match = rule.pattern.exec(text);
    if (!match) continue;
    // A value may itself be server text: a status word, or a list of reasons.
    return rule.german.replace(/\{(\d+)\}/g, (_, n: string) => {
      const value = match[Number(n)] ?? '';
      return depth < 2 ? value.split('; ').map((v) => translate(v, depth + 1)).join('; ') : value;
    });
  }
  return text;
}

/** Server text in the given language; what has no translation stays as sent. */
export function serverText(text: string, language: Language): string {
  return language === 'de' ? translate(text, 0) : text;
}
