import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// No line of this file reaches an org: a command that asks for one is a failure.
const reached = vi.hoisted(() => vi.fn());
vi.mock('./sfSession.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sfSession.js')>()),
  loadOrg: reached,
  askSf: reached,
}));

import { ANONYMIZATION_ENV } from '@sandforge/shared';
import { anonymizationSettingRefusal, lineRunMode } from './anonymizationSetting.js';

/** Thrown in place of `process.exit`, with the code it was given. */
class Exited extends Error {
  constructor(readonly code: unknown) {
    super(`exit ${String(code)}`);
  }
}

let said: string;
let answered: string;
let folder: string;

beforeEach(() => {
  said = '';
  answered = '';
  folder = mkdtempSync(join(tmpdir(), 'sandforge-setting-'));
  reached.mockReset().mockRejectedValue(new Error('an org was reached'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', folder);
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    said += String(chunk);
    return true;
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    answered += String(chunk);
    return true;
  });
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Exited(code);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

/** Runs a command, and gives the code it ended on, or the error that stopped it. */
async function endOf(run: () => Promise<void>): Promise<unknown> {
  try {
    await run();
    return 'ran';
  } catch (err: unknown) {
    return err instanceof Exited ? err.code : err;
  }
}

const RECORD = '001000000000001AAA';
const ORGS = ['--source', 'SRC', '--target', 'TGT'];
const REPLAY = ['replay', '--checkpoint', 'ck-20261110-091400-a1b2', '--target', 'TGT'];

/** Each command that reads the variable, and lines of it that copy or mask records. */
const COMMANDS: ReadonlyArray<[string, () => Promise<{ main: Main }>, string[][]]> = [
  [
    'sandforge-clone',
    () => import('./sandforge-clone.js'),
    [
      ['--record', RECORD, ...ORGS],
      ['--record', RECORD, ...ORGS, '--dry-run', '--json'],
      // What the line says itself does not make the value one it takes.
      ['--record', RECORD, ...ORGS, '--no-anonymize'],
      ['--record', RECORD, ...ORGS, '--anonymize-everything'],
      ['--depth', 'all', ...ORGS, '--anonymize'],
    ],
  ],
  [
    'sandforge-sync',
    () => import('./sandforge-sync.js'),
    [
      [...ORGS, '--object', 'Account'],
      [...ORGS, '--object', 'Account', '--dry-run'],
      [...ORGS, '--config-file', 'accounts.sync.json', '--store', 'kept'],
    ],
  ],
  [
    'sandforge-autopilot',
    () => import('./sandforge-autopilot.js'),
    [
      [...ORGS, '--object', 'Account'],
      [...ORGS, '--object', 'Account', '--compliance', 'gdpr'],
    ],
  ],
  [
    'sandforge-dataops',
    () => import('./sandforge-dataops.js'),
    [
      ['anonymize', '--org', 'TGT', '--dry-run'],
      ['anonymize', '--org', 'TGT', '--template', 'tpl-gdpr-standard'],
    ],
  ],
  [
    'sandforge-checkpoint',
    () => import('./sandforge-checkpoint.js'),
    [REPLAY, [...REPLAY, '--dry-run'], [...REPLAY, '--mask']],
  ],
];
type Main = (argv?: string[]) => Promise<void>;

describe('SANDFORGE_ANONYMIZATION, in every command that reads it', () => {
  it.each(COMMANDS)(
    '%s refuses a value it does not take, exit 2, before any org is reached, naming the two it takes',
    async (script, load, lines) => {
      const { main } = await load();
      for (const line of lines) {
        for (const value of ['all', 'true', '1']) {
          vi.stubEnv(ANONYMIZATION_ENV, value);
          said = '';
          answered = '';
          expect(await endOf(() => main(['node', `${script}.ts`, ...line])), line.join(' ')).toBe(
            2,
          );
          expect(said).toBe(
            `SANDFORGE_ANONYMIZATION is "${value}": everything has the run go as with ` +
              '--anonymize-everything, standard or leaving it out has it go as its line says. ' +
              'Nothing was run.\n',
          );
          expect(answered).toBe('');
          expect(reached).not.toHaveBeenCalled();
        }
      }
    },
  );

  it.each(COMMANDS)(
    '%s goes on, to its orgs, with each value the refusal names, and with none',
    async (script, load, lines) => {
      const { main } = await load();
      for (const value of [undefined, '', 'standard', 'everything', ' Everything ']) {
        vi.stubEnv(ANONYMIZATION_ENV, value);
        said = '';
        await endOf(() => main(['node', `${script}.ts`, ...lines[0]]));
        expect(said).not.toContain('SANDFORGE_ANONYMIZATION');
      }
    },
  );

  it('does not stop sandforge dataops anonymize --abandon, with a set named or not, which masks nothing', async () => {
    const { main } = await import('./sandforge-dataops.js');
    const abandon = ['anonymize', '--org', 'TGT', '--abandon'];
    for (const line of [
      [...abandon, 'set-20261224-101500-k3m9'],
      [...abandon, '--template', 'tpl-gdpr-standard'],
    ]) {
      for (const value of ['all', 'true', 'everything', '']) {
        vi.stubEnv(ANONYMIZATION_ENV, value);
        said = '';
        reached.mockClear();
        await endOf(() => main(['node', 'sandforge-dataops.ts', ...line]));
        expect(said, `${line.join(' ')} under "${value}"`).not.toContain(ANONYMIZATION_ENV);
        expect(reached, `${line.join(' ')} under "${value}"`).toHaveBeenCalled();
      }
    }
    // With no template named, the refusal is of the line, not of the variable.
    vi.stubEnv(ANONYMIZATION_ENV, 'all');
    said = '';
    expect(await endOf(() => main(['node', 'sandforge-dataops.ts', ...abandon]))).toBe(2);
    expect(said).toContain('Give one of --template or --rules');
    expect(said).not.toContain(ANONYMIZATION_ENV);
  });

  it('is read by its value nowhere else: a second reader could take what this one refuses', () => {
    const readers = readdirSync(__dirname, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) =>
        /\[ANONYMIZATION_ENV\]|(?:env|inherited)\.SANDFORGE_ANONYMIZATION/.test(
          readFileSync(join(__dirname, file), 'utf8'),
        ),
      )
      .map((file) => file.replaceAll('\\', '/'))
      .sort();
    // The runner leaves it out of what a script is handed; the probe repeats it to its test.
    expect(readers).toEqual(['anonymizationSetting.ts', 'scriptRunner.ts', 'testing/stopProbe.ts']);
  });
});

describe('the mode a run goes in', () => {
  const refuse = (line: string): never => {
    throw new Error(line);
  };

  it('is everything when the line or the variable asks for it, whatever its case, and standard otherwise', () => {
    expect(lineRunMode(true, {}, refuse)).toBe('everything');
    expect(lineRunMode(true, { [ANONYMIZATION_ENV]: 'standard' }, refuse)).toBe('everything');
    expect(lineRunMode(false, { [ANONYMIZATION_ENV]: 'everything' }, refuse)).toBe('everything');
    expect(lineRunMode(false, { [ANONYMIZATION_ENV]: ' EVERYTHING ' }, refuse)).toBe('everything');
    for (const value of [undefined, '', ' ', 'standard', 'Standard']) {
      expect(lineRunMode(false, { [ANONYMIZATION_ENV]: value }, refuse)).toBe('standard');
    }
  });

  it('is none of a value the variable does not take, which stops a run asked for everything too', () => {
    for (const asked of [true, false]) {
      expect(() => lineRunMode(asked, { [ANONYMIZATION_ENV]: 'yes' }, refuse)).toThrow(
        'SANDFORGE_ANONYMIZATION is "yes": everything has the run go as with ',
      );
    }
  });

  it('is refused in the words of whoever reads it', () => {
    expect(
      anonymizationSettingRefusal(
        { [ANONYMIZATION_ENV]: 'on' },
        { everything: 'A', standard: 'B', end: 'C.' },
      ),
    ).toBe(
      'SANDFORGE_ANONYMIZATION is "on": everything has A, standard or leaving it out has B. C.',
    );
  });
});
