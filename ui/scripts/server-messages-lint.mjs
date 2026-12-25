// Fails when the backend can send a message that has no German translation
// (src/app/shared/i18n/server-messages.de.ts). Skipped where the Rust sources
// are not there, as in the UI image build.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ui = fileURLToPath(new URL('..', import.meta.url));
const source = join(ui, '..', 'src');
if (!existsSync(source)) process.exit(0);

const dictionary = readFileSync(join(ui, 'src/app/shared/i18n/server-messages.de.ts'), 'utf8');
const known = new Set(
  [...dictionary.matchAll(/^ {2}\['((?:[^'\\]|\\.)*)',/gm)].map((m) => m[1].replace(/\\(.)/g, '$1')),
);

const rust = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? rust(join(dir, entry.name)) : entry.name.endsWith('.rs') ? [join(dir, entry.name)] : [],
  );

// An error variant built from a literal, or a reason a slot cannot be taken.
const MESSAGE =
  /(?:\b(?:Validation|Conflict|Forbidden|Unavailable|ReasonRequired|Unauthorized)\(|\breasons\.push\()\s*(?:format!\(\s*)?"((?:[^"\\]|\\.)*)"/g;

const missing = new Set();
for (const file of rust(source)) {
  const code = readFileSync(file, 'utf8').split('#[cfg(test)]')[0];
  for (const match of code.matchAll(MESSAGE)) {
    const message = match[1].replace(/\\\n\s*/g, '').replace(/\\"/g, '"');
    if (!known.has(message)) missing.add(message);
  }
}

if (missing.size) {
  console.error('Server messages without a German translation:\n  ' + [...missing].join('\n  '));
  process.exit(1);
}
console.log('server messages: all translated');

// The same for the audit log: every action the backend records needs a name in
// both languages, and so does the item type before the dot.
const ACTION = /(?<![.\w])record(?:_\w+)?\((?:[^;"]|"[^"]*")*?"([a-z_]+\.[a-z_]+)"/g;
const actions = new Set();
for (const file of rust(source)) {
  const code = readFileSync(file, 'utf8').split('#[cfg(test)]')[0];
  for (const match of code.matchAll(ACTION)) actions.add(match[1]);
}
// The item type is the argument after the action.
const types = new Set();
for (const file of rust(source)) {
  const code = readFileSync(file, 'utf8').split('#[cfg(test)]')[0];
  for (const match of code.matchAll(/"[a-z_]+\.[a-z_]+",\s*"([a-z_]+)"/g)) types.add(match[1]);
}
const unnamed = [];
for (const language of ['en', 'de']) {
  const words = readFileSync(join(ui, `src/app/shared/i18n/${language}.ts`), 'utf8');
  for (const action of actions) {
    if (!words.includes(`'auditLog.action.${action}':`)) unnamed.push(`${language}: auditLog.action.${action}`);
  }
  for (const type of types) {
    if (!words.includes(`'auditLog.entity.${type}':`)) unnamed.push(`${language}: auditLog.entity.${type}`);
  }
}
if (unnamed.length) {
  console.error('Audit actions without a name:\n  ' + [...new Set(unnamed)].join('\n  '));
  process.exit(1);
}
console.log(`audit actions: ${actions.size} named`);
