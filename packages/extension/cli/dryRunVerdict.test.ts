import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dryRunVerdictLines,
  realRunLine,
  realRunWords,
  sayDryRunVerdict,
  wouldWriteLine,
  type DryRunVerdict,
} from './dryRunVerdict.js';
import { commandOf } from './invocation.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

const verdict = (over: Partial<DryRunVerdict> = {}): DryRunVerdict => ({
  target: 'DEV',
  writes: { verb: 'create', objects: [{ objectApiName: 'Contact', count: 30 }] },
  refusals: [],
  realRun: { tool: 'seed', words: ['--target', 'DEV', '--seed', '7'] },
  ...over,
});

describe('the block a dry run ends on', () => {
  it('says nothing was written, what a real run would write, and the line that runs it', () => {
    expect(dryRunVerdictLines(verdict())).toEqual([
      '',
      'Dry run: nothing was written to DEV.',
      'Would create 30 records in 1 object (Contact 30).',
      'A real run would go. To run it:',
      `  ${commandOf('seed')} --target DEV --seed 7`,
    ]);
  });

  it('gives each reason a real run would be refused for under its code, and no line to run', () => {
    const lines = dryRunVerdictLines(
      verdict({
        refusals: [
          { code: 'PRODUCTION_TARGET', message: 'DEV is a production org.' },
          { code: 'EMAILS_EXCEEDED', message: 'Give --accept-emails to send them.' },
        ],
      }),
    );

    expect(lines.slice(-3)).toEqual([
      'A real run would be refused, 2 reasons:',
      '  PRODUCTION_TARGET: DEV is a production org.',
      '  EMAILS_EXCEEDED: Give --accept-emails to send them.',
    ]);
    expect(lines.join('\n')).not.toContain('To run it');
  });

  it('counts the reasons the command says without a code among those that refuse it', () => {
    const lines = dryRunVerdictLines(
      verdict({
        refusals: [{ code: 'AUTOMATION_NOT_ACCEPTED', message: 'A flow runs on Contact.' }],
        alsoRefused: ['Field history of Contact.Email keeps the values: --purge-history.'],
      }),
    );

    expect(lines.slice(-3)).toEqual([
      'A real run would be refused, 2 reasons:',
      '  AUTOMATION_NOT_ACCEPTED: A flow runs on Contact.',
      '  Field history of Contact.Email keeps the values: --purge-history.',
    ]);
  });

  it('names the codes alone of refusals the lines just above end on', () => {
    const lines = dryRunVerdictLines(
      verdict({
        refusals: [{ code: 'RESOURCE_BLOCKED', message: 'A resource is blocked.' }],
        refusalsSaidAbove: true,
      }),
    );

    expect(lines.at(-1)).toBe(
      'A real run would be refused, 1 reason, said above: RESOURCE_BLOCKED.',
    );
  });

  it('gives no line to run when the dry run stopped on an error a real run would meet too', () => {
    const lines = dryRunVerdictLines(verdict({ unfinished: 'Contact could not be read' }));

    expect(lines.at(-1)).toBe(
      'The dry run stopped before its end (Contact could not be read): a real run would stop ' +
        'there too. Run the dry run again once that is fixed.',
    );
    expect(lines.join('\n')).not.toContain('To run it');
  });

  it('gives no line to run when a real run would write nothing and fail on every record', () => {
    const lines = dryRunVerdictLines(
      verdict({
        writes: { verb: 'write', objects: [{ objectApiName: 'Account', count: 0 }], failed: 5 },
      }),
    );

    expect(lines.slice(-2)).toEqual([
      'Would write no record. 5 records would fail, as said above.',
      'A real run would fail too: fix what the lines above name, then run the dry run again.',
    ]);
    expect(lines.join('\n')).not.toContain('To run it');
  });

  it('says the least and the most a run would write where it is not known, and gives its line all the same', () => {
    const unsure = (least: number, failed = 1) =>
      dryRunVerdictLines(
        verdict({
          writes: {
            verb: 'copy',
            objects: [
              { objectApiName: 'Account', count: 0 },
              { objectApiName: 'Contact', count: least },
              { objectApiName: 'Case', count: 0 },
            ],
            failed: 7,
            atBest: {
              objects: [
                { objectApiName: 'Account', count: 0 },
                { objectApiName: 'Contact', count: least },
                { objectApiName: 'Case', count: 6 },
              ],
              failed,
              why: 'the records of Case were not read',
            },
          },
        }),
      ).slice(2);

    expect(unsure(2)).toEqual([
      'Would copy at least 2 records, and at most 8 in 2 objects (Contact 2, Case 0 to 6). ' +
        'At least 1 record would fail, and at most 7, as said above: the records of Case were ' +
        'not read.',
      'A real run would go. To run it:',
      expect.stringContaining('--target DEV'),
    ]);
    // Of a run that may write none, never that it would fail.
    expect(unsure(0)).toEqual([
      'Would copy at most 6 records in 1 object (Case 0 to 6), and maybe none. At least 1 record ' +
        'would fail, and at most 7, as said above: the records of Case were not read.',
      'A real run would go. To run it:',
      expect.stringContaining('--target DEV'),
    ]);
    // Nor that one would fail where none may.
    expect(unsure(2, 0)[0]).toContain(
      '(Contact 2, Case 0 to 6). At most 7 records would fail, as said above: the records of ',
    );
  });

  it('names the JSON, not lines above, when the dry run said why under --json alone', () => {
    const inJson = { tool: 'sync' as const, words: ['--target', 'DEV', '--json'] };
    const objects = [{ objectApiName: 'Account', count: 1 }];

    expect(
      dryRunVerdictLines(
        verdict({ writes: { verb: 'write', objects, failed: 2 }, realRun: inJson }),
      ).join('\n'),
    ).toContain(
      'Would write 1 record in 1 object (Account 1). 2 records would fail, as the JSON says.',
    );
    expect(
      dryRunVerdictLines(
        verdict({ writes: { verb: 'write', objects: [], failed: 2 }, realRun: inJson }),
      ).at(-1),
    ).toBe('A real run would fail too: fix what the JSON names, then run the dry run again.');
  });

  it('says it with the line it was given, unless another command relays the lines', () => {
    const said: string[] = [];
    sayDryRunVerdict(verdict(), (line) => said.push(line));
    expect(said.at(-1)).toBe(`  ${commandOf('seed')} --target DEV --seed 7`);

    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge mcp');
    const relayed: string[] = [];
    sayDryRunVerdict(verdict(), (line) => relayed.push(line));
    expect(relayed).toEqual([]);
  });
});

describe('what a real run would write, in one sentence', () => {
  it('names the objects it writes and counts the others past five', () => {
    const objects = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((objectApiName, i) => ({
      objectApiName,
      count: i + 1,
    }));

    expect(
      wouldWriteLine({ verb: 'copy', objects: [...objects, { objectApiName: 'Z', count: 0 }] }),
    ).toBe('Would copy 28 records in 7 objects (A 1, B 2, C 3, D 4, E 5, and 2 more).');
  });

  it('says one record in one object, and none when every object is at 0', () => {
    expect(
      wouldWriteLine({ verb: 'create', objects: [{ objectApiName: 'Contact', count: 1 }] }),
    ).toBe('Would create 1 record in 1 object (Contact 1).');
    expect(
      wouldWriteLine({ verb: 'create', objects: [{ objectApiName: 'Contact', count: 0 }] }),
    ).toBe('Would create no record.');
  });

  it('says the records it would delete on their own, apart from those it would write', () => {
    const deletes = [{ objectApiName: 'Account', count: 2 }];

    expect(
      wouldWriteLine({ verb: 'write', objects: [{ objectApiName: 'Account', count: 0 }], deletes }),
    ).toBe('Would delete 2 records in 1 object (Account 2).');
    expect(
      dryRunVerdictLines(
        verdict({ writes: { verb: 'write', objects: [], deletes, failed: 1 } }),
      ).join('\n'),
    ).toContain('To run it');
  });

  it('names the objects it would leave out whole, a few of them', () => {
    const objects = [{ objectApiName: 'Contact', count: 8 }];
    expect(wouldWriteLine({ verb: 'create', objects, leftOut: ['Case'] })).toBe(
      'Would create 8 records in 1 object (Contact 8). Left out whole, as said above: Case.',
    );
    expect(
      wouldWriteLine({
        verb: 'create',
        objects,
        failed: 1,
        leftOut: ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
      }),
    ).toBe(
      'Would create 8 records in 1 object (Contact 8). 1 record would fail, as said above. ' +
        'Left out whole, as said above: A, B, C, D, E, and 2 more.',
    );
    // Under --json alone, no line above says why.
    expect(wouldWriteLine({ verb: 'create', objects, leftOut: ['Case'] }, true)).toBe(
      'Would create 8 records in 1 object (Contact 8). Left out whole, as the JSON says: Case.',
    );
  });

  it('says how many records would fail', () => {
    expect(
      wouldWriteLine({
        verb: 'create',
        objects: [{ objectApiName: 'Contact', count: 8 }],
        failed: 2,
      }),
    ).toBe('Would create 8 records in 1 object (Contact 8). 2 records would fail, as said above.');
  });
});

describe('the words of a real run’s line', () => {
  it('are the dry run’s, --dry-run left out', () => {
    expect(realRunWords(['--target', 'DEV', '--dry-run', '--json'])).toEqual([
      '--target',
      'DEV',
      '--json',
    ]);
  });

  it('leave out the flags named with their values, and add words last', () => {
    expect(
      realRunWords(['plan', '--org', 'DEV', '--out', 'p.json', '--quick'], {
        drop: ['--quick'],
        dropValues: ['--out'],
        firstWord: 'apply',
        add: ['--yes'],
      }),
    ).toEqual(['apply', '--org', 'DEV', '--yes']);
  });

  it('are typed as the shell reads each back whole', () => {
    expect(realRunLine({ tool: 'seed', words: ['--template-file', "my tasks's.json"] })).toBe(
      process.platform === 'win32'
        ? `${commandOf('seed')} --template-file "my tasks's.json"`
        : `${commandOf('seed')} --template-file 'my tasks'\\''s.json'`,
    );
  });
});
