import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCHEDULE_NOTICES } from '../modules/sync/scheduleNotices';
import { AUTOPILOT_NOTICES } from './handlers/autopilotNotices';

/*
 * A notification is shown on whichever panel is open, in the language of that
 * panel, by the code or the facts it carries: one sent with its English alone
 * is read in English in every language. So every call that sends one gives it
 * something to be said by, and every code written out is one the panel words.
 */
const SRC = join(__dirname, '..');
const PANEL = readFileSync(join(__dirname, '../../../webview/src/utils/hostNotices.ts'), 'utf8');

/** Every source file of the extension that sends a notification. */
const sources = (readdirSync(SRC, { recursive: true }) as string[])
  .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
  .map((path) => join(SRC, path))
  .filter((path) => statSync(path).isFile())
  .map((path) => ({ path: relative(SRC, path), text: readFileSync(path, 'utf8') }))
  .filter(({ text }) => /(?<!function )\bsendNotification\(/.test(text));

/** The arguments of each call of `sendNotification`, the function's own declaration left out. */
function callsIn(text: string): string[][] {
  const calls: string[][] = [];
  for (const { index } of text.matchAll(/(?<!function )\bsendNotification\(/g)) {
    const args: string[] = [''];
    let depth = 0;
    let quote = '';
    for (let at = index + 'sendNotification('.length; at < text.length; at += 1) {
      const sign = text[at];
      if (quote !== '') {
        if (sign === '\\') {
          args[args.length - 1] += sign;
          at += 1;
        } else if (sign === quote) quote = '';
      } else if (sign === "'" || sign === '"' || sign === '`') quote = sign;
      else if ('([{'.includes(sign)) depth += 1;
      else if (sign === ')' && depth === 0) break;
      else if (')]}'.includes(sign)) depth -= 1;
      else if (sign === ',' && depth === 0) {
        args.push('');
        continue;
      }
      args[args.length - 1] += text[at];
    }
    calls.push(args.map((arg) => arg.trim()).filter((arg) => arg !== ''));
  }
  return calls;
}

describe('the notifications of the extension', () => {
  it.each(sources)('are each sent with what a panel says them by: $path', ({ text }) => {
    const calls = callsIn(text);
    expect(calls.length).toBeGreaterThan(0);
    // deps, level, title, message: a fifth holds the code or the facts.
    // `this.say` answers a text of VS Code's own translations.
    const bare = calls.filter((args) => !args[3]?.startsWith('this.say('));
    expect(bare.filter((args) => args.length < 5)).toEqual([]);
    const silent = bare
      .map((args) => args[4])
      .filter((options) => options.startsWith('{'))
      .filter((options) => !/\b(code|facts|maskingEnded|restoreEnded)\b|\.\.\./.test(options));
    expect(silent).toEqual([]);
  });

  it('carry no code the panel has no words for', () => {
    const written = sources.flatMap(({ text }) =>
      callsIn(text).flatMap((args) =>
        [...(args[4] ?? '').matchAll(/'([A-Z][A-Z_]{4,})'/g)].map(([, code]) => code),
      ),
    );
    const codes = [...new Set([...written, ...AUTOPILOT_NOTICES, ...SCHEDULE_NOTICES])];
    expect(codes.length).toBeGreaterThan(30);
    expect(codes.filter((code) => !PANEL.includes(`  ${code}: {`))).toEqual([]);
  });

  it('reads a call as it is written: a comma in a text or an object starts no argument', () => {
    expect(
      callsIn("sendNotification(deps, 'info', 'A, b', `x ${f(1, 2)}, y`, { a: 1, b: 2 });"),
    ).toEqual([['deps', "'info'", "'A, b'", '`x ${f(1, 2)}, y`', '{ a: 1, b: 2 }']]);
  });
});
