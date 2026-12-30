import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { SliceWords } from './slices/sliceWords.js';

/*
 * What the DataOps handlers tell the panel beside an answer goes with a code,
 * or with what ended the run, for the panel to say it in its own language: a
 * notification with neither stood in English over a page in French.
 */

const SRC = path.join(__dirname, '../..');
const WEBVIEW = path.join(SRC, '../../webview/src');
const read = (...at: string[]): string => readFileSync(path.join(...at), 'utf8');

const HANDLERS = readdirSync(path.join(SRC, 'bridge/handlers')).filter((f) =>
  /^(?:DataOps|piiScan|backupExport|guardedRemoval)\w*\.ts$/.test(f),
);
const MODULES = readdirSync(path.join(SRC, 'modules/dataops'), {
  recursive: true,
  encoding: 'utf8',
}).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

/** The modules that write notices, whose codes the page words. */
const NOTICES = [
  'comesAlong.ts',
  'leftAsHeld.ts',
  'maskingDuplicates.ts',
  'restoreBin.ts',
  'restoredRuns.ts',
  path.join('slices', 'backupStopped.ts'),
  path.join('empty', 'emptyNotices.ts'),
];

/** The arguments of each call of `name` in a source, its texts emptied. */
function callsOf(name: string, source: string): string[][] {
  const text = source
    .replace(/^\s*(?:\/\/|\/?\*).*$/gm, '')
    .replace(/\$\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g, '')
    .replace(/'(?:\\.|[^'\\\n])*'|`[^`]*`/g, "''");
  return [...text.matchAll(new RegExp(`\\b${name}\\(`, 'g'))].map(({ index }) => {
    const args = [''];
    let depth = 0;
    for (const char of text.slice(index + name.length + 1)) {
      if (depth === 0 && char === ')') break;
      if (/[([{]/.test(char)) depth++;
      if (/[)\]}]/.test(char)) depth--;
      if (depth === 0 && char === ',') args.push('');
      else args[args.length - 1] += char;
    }
    return args.map((arg) => arg.trim()).filter((arg) => arg !== '');
  });
}

describe('what the DataOps handlers notify', () => {
  it('goes with a code or with what ended the run, never with English alone', () => {
    const calls = HANDLERS.flatMap((f) =>
      callsOf('sendNotification', read(SRC, 'bridge/handlers', f)).map((args) => ({ f, args })),
    );
    // Read from the sources: the count falls if they send it another way.
    expect(calls.length).toBeGreaterThan(4);
    expect(calls.filter(({ args }) => args.length < 5)).toEqual([]);
    expect(
      HANDLERS.filter((f) => read(SRC, 'bridge/handlers', f).includes("type: 'notification'")),
    ).toEqual([]);
  });

  it('has words on the page for the code of every notice, and of every stop between two slices', () => {
    const codes = new Set([
      ...NOTICES.flatMap((f) => [
        ...read(SRC, 'modules/dataops', f).matchAll(/'([A-Z]+(?:_[A-Z]+)+)'/g),
      ]).map(([, code]) => code),
      // A notice of another module, with what its words hold beside its code.
      ...MODULES.flatMap((f) => [
        ...read(SRC, 'modules/dataops', f).matchAll(/code: '([A-Z_]+)',\s*params[,:]/g),
      ]).map(([, code]) => code),
    ]);
    const words = new SliceWords({ onCommandLine: false, orgNameOf: () => 'UAT' });
    const failed = new Error('QUERY_TIMEOUT');
    const stops = [
      words.noDisk(2, 1),
      words.grown('Contact', 100),
      words.stoppedAt('Contact', { failed, code: 'SLICE_READ_TOO_HEAVY' }),
      words.stoppedAt('Contact', { failed, code: 'SNAPSHOT_NOT_TAKEN' }),
    ].map(({ code }) => code);

    const notices =
      read(WEBVIEW, 'utils/hostNotices.ts') + read(WEBVIEW, 'pages/DataOps/empty/emptyNotes.ts');
    const stopWords = read(WEBVIEW, 'pages/DataOps/sliceStop.ts');
    expect(codes.size).toBeGreaterThan(20);
    expect([...codes].filter((code) => !notices.includes(`  ${code}: `))).toEqual([]);
    expect(stops.filter((code) => !stopWords.includes(`  ${String(code)}: '`))).toEqual([]);
  });
});
