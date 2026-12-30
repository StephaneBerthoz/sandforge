import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  nearestFlag,
  refuseUnreadArguments,
  twoValuesRefusal,
  unreadArgument,
  type CommandFlags,
} from './commandLine.js';
import { failureAnswer } from './jsonFailure.js';

const FLAGS: CommandFlags = {
  switches: ['--dry-run', '--json'],
  values: ['--target', '--object'],
};

describe('the words a command line reads', () => {
  it('reads its switches, its flags with their values, and --help', () => {
    expect(
      unreadArgument(
        ['--target', 'TGT', '--object', 'Account', '--object', 'Contact', '--dry-run', '--json'],
        FLAGS,
      ),
    ).toBeUndefined();
    expect(unreadArgument(['-h'], FLAGS)).toBeUndefined();
  });

  it('refuses a switch given a value after "=", the way a pipeline writes --dry-run=$DRY_RUN', () => {
    expect(unreadArgument(['--target', 'TGT', '--dry-run=true'], FLAGS)).toBe(
      '"--dry-run=true" is not read: --dry-run takes no value, it is on when given and off ' +
        'when left out. Nothing was run.',
    );
    expect(unreadArgument(['--dry-run=false'], FLAGS)).toContain('"--dry-run=false" is not read');
  });

  it('refuses a flag given its value after "=", and says how to give it', () => {
    expect(unreadArgument(['--target=TGT'], FLAGS)).toBe(
      '"--target=TGT" is not read: give its value after a space, as --target TGT. Nothing was run.',
    );
  });

  it('names no one a filter names, refusing the flag it was given under', () => {
    const flags = { ...FLAGS, values: [...FLAGS.values, '--where'] };
    expect(unreadArgument(["--where=LastName = 'Quorvath'"], flags)).toBe(
      `"--where=LastName = '…'" is not read: give its value after a space, as --where LastName = '…'. ` +
        'Nothing was run.',
    );
    expect(unreadArgument(["--were=LastName = 'Quorvath'"], flags)).toBe(
      `"--were=LastName = '…'" is not a flag this command reads; did you mean --where? Nothing was run.`,
    );
  });

  it('refuses a flag it does not know, a misspelt switch among them, and names the flag it is near', () => {
    expect(unreadArgument(['--target', 'TGT', '--dryrun'], FLAGS)).toBe(
      '"--dryrun" is not a flag this command reads; did you mean --dry-run? Nothing was run.',
    );
    expect(unreadArgument(['--targt', 'TGT'], FLAGS)).toBe(
      '"--targt" is not a flag this command reads; did you mean --target? Nothing was run.',
    );
    expect(unreadArgument(['--frobnicate'], FLAGS)).toBe(
      '"--frobnicate" is not a flag this command reads. Nothing was run.',
    );
    expect(unreadArgument(['-n'], FLAGS)).toContain('"-n" is not a flag');
  });

  it('refuses a second value of the org, the run or the bound of a line, and reads the same one given twice', () => {
    const values = new Set(['--remove', '--target', '--object']);

    expect(
      twoValuesRefusal(['--remove', 'a.json', '--remove', 'b.json', '--target', 'TGT'], values),
    ).toBe('--remove is given twice, with two values: give it once. Nothing was run.');
    expect(unreadArgument(['--target', 'TGT', '--json', '--target', 'OTHER'], FLAGS)).toContain(
      '--target is given twice',
    );
    expect(twoValuesRefusal(['--target', 'TGT', '--target', 'TGT'], values)).toBeUndefined();
    for (const flag of [
      '--org',
      '--restore',
      '--config',
      '--template',
      '--sweep-user',
      '--audit',
    ]) {
      expect(unreadArgument([flag, 'a', flag, 'b'], { switches: [], values: [flag] })).toContain(
        `${flag} is given twice, with two values`,
      );
    }
    // A flag's value is never read as a flag, and an object may come again.
    expect(
      twoValuesRefusal(['--object', 'Account', '--object', 'Contact'], values),
    ).toBeUndefined();
  });

  it('reads every value of a flag the command takes several of, whatever another command reads once', () => {
    const monitor = { switches: [], values: ['--org', '--store'], repeated: ['--org'] };

    expect(unreadArgument(['--org', 'SRC', '--org', 'TGT'], monitor)).toBeUndefined();
    expect(
      unreadArgument(['--org', 'SRC', '--store', 'a', '--org', 'TGT', '--store', 'b'], monitor),
    ).toContain('--store is given twice');
  });

  it('refuses a word that follows no flag, which it dropped', () => {
    expect(unreadArgument(['--object', 'Account', 'Contact'], FLAGS)).toBe(
      '"Contact" is not read: a value goes after the flag it is for. Nothing was run.',
    );
  });

  it('reads the words a command takes before its flags', () => {
    expect(unreadArgument(['load', '--target', 'TGT'], { ...FLAGS, words: 1 })).toBeUndefined();
    expect(unreadArgument(['load', 'now', '--target', 'TGT'], { ...FLAGS, words: 1 })).toContain(
      '"now" is not read',
    );
  });

  it('refuses a flag followed by another flag, or by nothing, which wants a value', () => {
    // The command took the next word for its value: `--target --dry-run`
    // logged in to an org named "--dry-run", and wrote nothing as a dry run.
    expect(unreadArgument(['--target', '--dry-run'], FLAGS)).toBe(
      '--target wants a value. Nothing was run.',
    );
    expect(unreadArgument(['--object', '--dryrun'], FLAGS)).toBe(
      '--object wants a value. Nothing was run.',
    );
    // Last on the line, it was taken as left out, and its default ran.
    expect(unreadArgument(['--target', 'TGT', '--object'], FLAGS)).toBe(
      '--object wants a value. Nothing was run.',
    );
    // A value may start with one dash.
    expect(unreadArgument(['--target', '-TGT'], FLAGS)).toBeUndefined();
  });
});

describe('the refusal of a word the command does not read', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stops the command with exit 2 and says why on stderr', () => {
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    expect(() => refuseUnreadArguments(['--dry-run=true'], FLAGS)).toThrow('exit 2');
    expect(stderr).toBe(
      '"--dry-run=true" is not read: --dry-run takes no value, it is on when given and off ' +
        'when left out. Nothing was run. Run with --help.\n',
    );

    exit.mockClear();
    refuseUnreadArguments(['--dry-run'], FLAGS);
    expect(exit).not.toHaveBeenCalled();
  });

  it('is answered under USAGE with --json, in its words without the advice to read --help', () => {
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    expect(() => refuseUnreadArguments(['--target', 'TGT', '--dryrun', '--json'], FLAGS)).toThrow(
      'exit 2',
    );

    expect(failureAnswer({ tool: 'sandforge-seed', exitCode: 2, stderr })).toEqual({
      tool: 'sandforge-seed',
      exitCode: 2,
      refused: {
        code: 'USAGE',
        message:
          '"--dryrun" is not a flag this command reads; did you mean --dry-run? Nothing was run.',
      },
    });
  });
});

describe('the flag a misspelt one names', () => {
  const SEED = [
    '--target',
    '--template',
    '--template-file',
    '--object',
    '--dry-run',
    '--json',
    '--seed',
  ];

  it.each([
    ['--targt', '--target'],
    ['--taget', '--target'],
    ['--traget', '--target'],
    ['--dryrun', '--dry-run'],
    ['--dry_run', '--dry-run'],
    ['--jsn', '--json'],
    ['--objct', '--object'],
    ['--templte-file', '--template-file'],
  ])('names %s as %s', (word, flag) => {
    expect(nearestFlag(word, SEED)).toBe(flag);
  });

  it.each([['--frobnicate'], ['--x'], ['-h'], ['--verbose'], ['--remove']])(
    'names nothing for %s, no flag being near it',
    (word) => {
      expect(nearestFlag(word, SEED)).toBeUndefined();
    },
  );

  it('names nothing when two flags are as near', () => {
    expect(nearestFlag('--sed', ['--seed', '--sed2'])).toBeUndefined();
  });
});
