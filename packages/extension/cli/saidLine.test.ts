import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../src/test/cpuTime.js';
import { saidLine, saidLines, saidList, saidThrown } from './saidLine.js';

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
    const worked = cpuTimer();
    expect(saidLine(`a${' '.repeat(400_000)}\n${'\t'.repeat(400_000)}b`)).toBe('a b');
    expect(worked()).toBeLessThan(2_000);
  });
});

describe('saidLines', () => {
  it('keeps the lines of a text the command wrote on several, none of them a command of a job', () => {
    expect(saidLines('env.yaml does not validate:\n  name: a\ttab\n::error::x')).toBe(
      'env.yaml does not validate:\n  name: a tab\n> ::error::x',
    );
  });
});

describe('saidList', () => {
  it('keeps each thing of a list the command wrote on its line, and an org’s words on one', () => {
    expect(saidList('Declare them all:\n- Account.Name: a\tvalue\n- ::error::x [CODE]')).toBe(
      'Declare them all:\n- Account.Name: a value\n- ::error::x [CODE]',
    );
    expect(saidList(`Placeholder refused: ${APEX}`)).toBe(`Placeholder refused: ${APEX_SAID}`);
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

  it('says what an error without words of its own holds, or is, never a blank line', () => {
    const refused = (address: string): Error => new Error(`connect ECONNREFUSED ${address}`);
    expect(saidThrown(new AggregateError([refused('::1'), refused('127.0.0.1')]))).toBe(
      'connect ECONNREFUSED ::1; connect ECONNREFUSED 127.0.0.1',
    );
    expect(saidThrown(Object.assign(new Error(''), { code: 'ECONNRESET' }))).toBe('ECONNRESET');
    expect(saidThrown(new TypeError())).toBe('TypeError');
  });

  it('says none of the frames of a stack', () => {
    const err = new Error('first\n::error::second $& third');
    err.stack = `Error: ${err.message}\n    at main (cli.ts:1:1)\n    at run (cli.ts:2:2)`;
    expect(saidThrown(err)).toBe('first ::error::second $& third');
  });
});

/** The command line's own files, but its tests and what they lean on. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : sources(join(dir, entry.name));
    return /(?<!\.test)\.ts$/.test(entry.name) ? [join(dir, entry.name)] : [];
  });
}

/** Where the bracket `close` ends what starts at `from`, past the strings, comments and brackets in it. */
function endOf(text: string, from: number, close: string): number {
  const open: string[] = [];
  for (let at = from; at < text.length; at++) {
    const char = text[at];
    if (open.at(-1) === '`') {
      if (char === '\\') at++;
      else if (char === '`') open.pop();
      else if (text.startsWith('${', at)) open.push(text[++at]);
    } else if (char === "'" || char === '"') {
      for (at++; text[at] !== char; at++) if (text[at] === '\\') at++;
    } else if (text.startsWith('//', at)) at = text.indexOf('\n', at);
    else if (open.length === 0 && char === close) return at;
    else if ('([{`'.includes(char)) open.push(char);
    else if (')]}'.includes(char)) open.pop();
  }
  throw new Error(`No ${close} ends what starts at ${from}.`);
}

/** The expressions a printed `argument` puts between its own words, or itself when it has none. */
function expressionsOf(argument: string): string[] {
  const inserted: string[] = [];
  let template = false;
  for (let at = 0; at < argument.length; at++) {
    const char = argument[at];
    if (char === '\\') at++;
    else if (char === '`') template = !template;
    else if (template && argument.startsWith('${', at)) {
      const end = endOf(argument, at + 2, '}');
      inserted.push(argument.slice(at + 2, end));
      at = end;
    } else if (!template && (char === "'" || char === '"')) at = argument.indexOf(char, at + 1);
  }
  return /^\s*['"`]/.test(argument) || inserted.length > 0 ? inserted : [argument];
}

/** What writes a line, or a whole output, on stdout or stderr. */
const PRINTS =
  /(?:\bprocess\.std(?:err|out)\)?|\bprocess\[[^\]]*\]|\boutput)\.write\(|\bconsole\.(?:log|error|warn|info)\)?\(/g;

/** What a line goes through before it is printed, and what `--json` prints, which keeps every line. */
const THROUGH =
  /\b(?:saidLines?|saidList|saidThrown|refusedLines?|wouldBeRefusedLine|stopLine|JSON\.stringify)\(|\.map\((?:saidLine|refusedLine)\)/;

/** A name, or a call, that stands for words written elsewhere: a refusal, a reason, an error's. */
const WORDS =
  /(?:refusal|refused|refusals|reason|why|notes?|warnings?|unavailable|words|lines?|text|said|failure|kept|message|issues|instead|wayOut)(?:\((?!s\))|(?![\w.(]))|\bString\(err|\berr(?:or)?\b(?![\w.])(?! instanceof)/i;

/** What is printed as it is, each with why no org's words are in it. */
const AS_IT_IS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:askedHelp|helpText|agentsGuide|shortHelp|missingWords|versionOf)\(/, 'the help'],
  [/(?:Summary|Json|withSettledJobs)\(/, 'what --json prints, whose messages keep their lines'],
  [/^text$/, 'an output another file wrote, or a script this one runs, said line by line there'],
  [/^question$|^instead$/, 'a question to a person, of counts and names'],
  [/^(?:secondStopWords|ownOptionWords|envWords)\(/, 'the name of a signal, or of a flag'],
];

/** `expression` without the words written in it, nor the test that chooses between two such texts. */
function withoutItsWords(expression: string): string {
  return expression
    .replace(/'[^']*'/g, "''")
    .replace(/`[^`]*`/g, (template) => (template.match(/\$\{[^}]*\}/g) ?? ["''"]).join(' '))
    .replace(/^[^?]*\? '' : ''$/, "''");
}

/** What `text` prints that may hold an org's words and goes through nothing: its line, and the words. */
function printedRaw(text: string): string[] {
  return [...text.matchAll(PRINTS)].flatMap((match) => {
    const from = match.index + match[0].length;
    const argument = text.slice(from, endOf(text, from, ')')).trim();
    // The line a person typed, refused before any org is reached.
    if (/Run with --help(?: for usage)?\.\\n[`']/.test(argument)) return [];
    const whole =
      /^`(?:\\n)?\$\{(?:(?!\$\{)[\s\S])*\}\\n`$/.test(argument) || !/['"`]/.test(argument);
    return expressionsOf(argument)
      .map((expression) => expression.trim().replace(/\s+/g, ' '))
      .filter((expression) => {
        if (THROUGH.test(expression) || /^[A-Z_]+$/.test(expression)) return false;
        if (AS_IT_IS.some(([shape]) => shape.test(expression))) return false;
        return whole || WORDS.test(withoutItsWords(expression));
      })
      .map((expression) => `${text.slice(0, match.index).split('\n').length} ${expression}`);
  });
}

describe('every command', () => {
  const cli = resolve(__dirname);

  it('says what it did not write itself through them: a line it is handed, a reason, an error', () => {
    const found = sources(cli).flatMap((path) =>
      printedRaw(readFileSync(path, 'utf8')).map((raw) => `${relative(cli, path)}:${raw}`),
    );
    expect(found).toEqual([]);
  });

  it.each([
    ['a line it is handed, whatever its name', 'process.stderr.write(`${whatever}\\n`);'],
    ['a note', 'for (const note of notes) process.stderr.write(`${note}\\n`);'],
    ['a warning, on the console', 'console.error(`${read.warning}\\n`);'],
    ['a text handed whole', 'console.log(line);'],
    ['a refusal after its flag', 'process.stderr.write(`--remove ${path} ${read.refusal}\\n`);'],
    [
      'a reason in the middle of a sentence',
      'process.stderr.write(\n  `--values reads ${it}, and ${run.source.unavailable}: ` +\n    "none.\\n",\n);',
    ],
    ['an error', 'process.stderr.write(`Not kept (${extractErrorMessage(err)}).\\n`);'],
    ['an error’s message', 'process.stderr.write(`Not kept (${err.message}).\\n`);'],
    ['a writer chosen on the spot', "process[json ? 'stderr' : 'stdout'].write(`${line}\\n`);"],
    ['the same on the console', '(json ? console.error : console.log)(line);'],
  ])('would be found printing %s', (_what, source) => {
    expect(printedRaw(source)).toHaveLength(1);
  });

  it('is left to print its own words, counts, names and flags, and what went through them', () => {
    for (const source of [
      "process.stderr.write('Nothing was written.\\n');",
      'process.stderr.write(`Not a number of days: "${value}"\\n`);',
      'process.stderr.write(`${why} Run with --help.\\n`);',
      'process.stderr.write(`${saidLine(note)}\\n`);',
      'process.stderr.write(`Not kept (${saidLine(extractErrorMessage(err))}).\\n`);',
      'process.stdout.write(`${JSON.stringify(answer, null, 2)}\\n`);',
      'process.stdout.write(HELP);',
      "process.stderr.write(`Not read.${refused ? ' This user may not.' : ''}\\n`);",
      "console.log(`done${failed > 0 ? `, ${failed} refused` : ''} in ${ms}ms`);",
      "process.stderr.write(`${[err, ...also].map(refusedLine).join('\\n')}\\n`);",
    ]) {
      expect(printedRaw(source)).toEqual([]);
    }
  });
});
