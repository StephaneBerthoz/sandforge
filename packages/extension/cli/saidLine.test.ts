import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { saidLine, saidLines, saidThrown } from './saidLine.js';

/** What a trigger of the target throws on four lines, one of them a command to a GitHub job. */
const APEX =
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: AccountLines: execution of BeforeInsert\r\n' +
  '\r\n' +
  'caused by: AccountLines.Refused: No VAT number\r\n' +
  '::error::\tcall the back office\u001b[31m';
const APEX_SAID =
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: AccountLines: execution of BeforeInsert caused by: ' +
  'AccountLines.Refused: No VAT number ::error:: call the back office [31m';

describe('saidLine', () => {
  it('puts the lines, tabs and control characters of an org’s words on one line', () => {
    expect(saidLine(`      └ ${APEX}`)).toBe(`      └ ${APEX_SAID}`);
    expect(saidLine('a\u2028b\u2029c\u0085d\u0000e\u007ff')).toBe('a b c d e f');
  });

  it('leaves a line of the command as it is: its indent, its columns, the blank line before it', () => {
    for (const line of ['', '  Contact        470', '\ndone in 12ms', '\n\nexecuting… (REAL)']) {
      expect(saidLine(line)).toBe(line);
    }
  });

  it('starts no line on a command of a job: the runner reads one past the indent, and past a blank line', () => {
    expect(saidLine('::set-env name=PATH::x')).toBe('> ::set-env name=PATH::x');
    expect(saidLine('\n  ::stop-commands::x')).toBe('\n  > ::stop-commands::x');
    // The older form of GitHub, and the one of Azure Pipelines, are read anywhere in a line.
    expect(saidLine('No: ##[error]x, ##vso[task.complete]y')).toBe(
      'No: ## [error]x, ## vso[task.complete]y',
    );
    expect(saidLine('Account::Contact, #1 of ##')).toBe('Account::Contact, #1 of ##');
  });

  it('takes as long as its text is, however many blanks it holds', () => {
    const started = performance.now();
    expect(saidLine(`a${' '.repeat(400_000)}\n${'\t'.repeat(400_000)}b`)).toBe('a b');
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('saidLines', () => {
  it('keeps the lines of a text the command wrote on several, none of them a command of a job', () => {
    expect(saidLines('env.yaml does not validate:\n  name: a\ttab\n::error::x')).toBe(
      'env.yaml does not validate:\n  name: a tab\n> ::error::x',
    );
  });
});

describe('saidThrown', () => {
  it('says an error’s words on one line, and each refusal of a run refused for several on its own', () => {
    expect(saidThrown(new Error(APEX))).toBe(APEX_SAID);
    expect(saidThrown('a\nb')).toBe('a b');
    expect(
      saidThrown(new Error('refused (NO_KEY): No key\nto match on.\nrefused (EMAILS): It emails.')),
    ).toBe('refused (NO_KEY): No key to match on.\nrefused (EMAILS): It emails.');
  });

  it('keeps the frames of a stack, the words above them on one line', () => {
    const err = new Error('first\n::error::second $& third');
    err.stack = `Error: ${err.message}\n    at main (cli.ts:1:1)\n    at run (cli.ts:2:2)`;
    expect(saidThrown(err, { stack: true })).toBe(
      'Error: first ::error::second $& third\n    at main (cli.ts:1:1)\n    at run (cli.ts:2:2)',
    );
    expect(saidThrown('a\nb', { stack: true })).toBe('a b');
  });
});

/** The command line's own files, but its tests and what they lean on. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : sources(join(dir, entry.name));
    return /(?<!\.test)\.ts$/.test(entry.name) ? [join(dir, entry.name)] : [];
  });
}

describe('every command', () => {
  const cli = resolve(__dirname);

  it('says a line it is handed, and the error it ends on, through them', () => {
    // A line handed to a writer may hold an org's words, whoever wrote it.
    const asItCame =
      /(?:\.write\(`\$\{(?:line|text|message|untyped|err(?:or)? instanceof Error[^}]*)\}\\n`\)|console\.(?:log|error)\((?:line|text)\)|console\.error\('FATAL:', )/g;
    const found = sources(cli).flatMap((path) => {
      const text = readFileSync(path, 'utf8');
      return [...text.matchAll(asItCame)].map(
        (match) =>
          `${relative(cli, path)}:${text.slice(0, match.index).split('\n').length} ${match[0]}`,
      );
    });
    expect(found).toEqual([]);
  });
});
