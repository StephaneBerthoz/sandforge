import { describe, expect, it } from 'vitest';
import {
  leftOutOfTheSeed,
  refusalLines,
  seedDryRunVerdict,
  seedLinkedLines,
  seedResultLines,
} from './seedRunLines.js';
import { linkedToAnotherNote } from '../src/modules/seed/seedDirectRelations.js';
import { dryRunVerdictLines } from './dryRunVerdict.js';
import { recordErrorText } from '../src/core/common/existingRecordMatch.js';

describe('the refusals the summary prints', () => {
  it('writes a refusal with its code and the fields it named, as the panel does', () => {
    // The command line kept the first message alone: "Required fields are
    // missing: [LastName]", its code gone.
    expect(
      recordErrorText([
        {
          statusCode: 'REQUIRED_FIELD_MISSING',
          message: 'Required fields are missing: [LastName]',
          fields: ['LastName'],
        },
        {
          statusCode: 'INVALID_EMAIL_ADDRESS',
          message: 'Email: invalid email address',
          fields: ['Email'],
        },
      ]),
    ).toBe(
      'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]; ' +
        'INVALID_EMAIL_ADDRESS: Email: invalid email address [Email]',
    );
  });

  it('groups them by reason, the most frequent first, with how many and one example', () => {
    const errors = [
      ...Array.from(
        { length: 50 },
        () => 'STANDARD_PRICE_NOT_DEFINED: No standard price defined for this product',
      ),
      'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
    ];

    expect(refusalLines(errors)).toEqual([
      '50 × STANDARD_PRICE_NOT_DEFINED',
      '  STANDARD_PRICE_NOT_DEFINED: No standard price defined for this product',
      '1 × REQUIRED_FIELD_MISSING (LastName)',
      '  REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
    ]);
  });

  it('says under the example what to do about a contact of a person account refused', () => {
    const refusal = 'INVALID_CROSS_REFERENCE_KEY: Cannot select a person account';
    const lines = refusalLines([refusal, refusal]);

    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe(`  ${refusal}`);
    expect(lines[2]).toContain('  what to do: the account it names is a person account there');
  });

  it('names a reason with no code by its words, and counts the reasons past five', () => {
    const errors = [
      'A_A: a',
      'B_B: b',
      'C_C: c',
      'D_D: d',
      'E_E: e',
      'F_F: f',
      'Insert failed after retries',
    ];

    const lines = refusalLines(errors);

    expect(lines.at(-1)).toBe('and 2 other reason(s)');
    expect(refusalLines(['Insert failed after retries', 'Insert failed after retries'])).toEqual([
      '2 × Insert failed after retries',
    ]);
  });
});

describe('the lines a seed’s summary ends on', () => {
  const task = (created: number, failed = 0) => ({
    objectApiName: 'Task',
    recordsCreated: created,
    recordsFailed: failed,
    createdIds: [],
    errors: [],
  });

  it('says of a dry run what a real run would create, never that it created it', () => {
    const lines = seedResultLines(
      { status: 'success', totalRecordsCreated: 30, objectResults: [task(30)] },
      true,
    );

    expect(lines).toEqual([
      '\nstatus:  success',
      'would create: 30 (dry run, nothing written)',
      '  Task: 30 would be created',
    ]);
    for (const line of lines) expect(line).not.toMatch(/(?<!would be )\bcreated\b/);
  });

  it('names what a dry run could not plan as what a real run would fail on', () => {
    const lines = seedResultLines(
      { status: 'partial', totalRecordsCreated: 8, objectResults: [task(8, 2)] },
      true,
    );

    expect(lines).toContain('  Task: 8 would be created, 2 would fail');
  });

  it('says of a real run what it created and what failed', () => {
    expect(
      seedResultLines(
        { status: 'partial', totalRecordsCreated: 28, objectResults: [task(28, 2)] },
        false,
      ),
    ).toEqual(['\nstatus:  partial', 'created: 28', '  Task: 28 created, 2 failed']);
  });

  it('counts what a stopped seed created out of all it set out to, the object it cut and those it never reached among it', () => {
    // It read "created: 26" and "Task: 6 created, 0 failed", as a seed of 26 records would.
    expect(
      seedResultLines(
        {
          status: 'partial',
          totalRecordsCreated: 26,
          objectResults: [{ ...task(20), objectApiName: 'Account' }, task(6)],
          notSent: [
            { objectApiName: 'Task', recordCount: 4 },
            { objectApiName: 'Event', recordCount: 5 },
          ],
        },
        false,
      ),
    ).toEqual([
      '\nstatus:  partial',
      'created: 26 of 35, 9 never sent',
      '  Account: 20 created, 0 failed',
      '  Task: 6 created, 0 failed, 4 never sent',
      '  Event: 5 never sent',
    ]);
  });
});

describe('the relations and roles a seed links rather than writes', () => {
  /** An object of a run that wrote one record of it, and linked `linked`. */
  const relationsOf = (linked: { records: number; given: number; toAnotherOfTheRun?: number }) => ({
    objectApiName: 'AccountContactRelation',
    recordsCreated: 1,
    recordsFailed: 0,
    createdIds: [],
    errors: [],
    writtenByThePlatform: linked,
    ...(linked.toAnotherOfTheRun !== undefined
      ? { notes: [linkedToAnotherNote(linked.toAnotherOfTheRun)] }
      : {}),
  });

  it('says in one line, and only there, what became of a second relation of one contact and account', () => {
    const entry = relationsOf({ records: 1, given: 0, toAnotherOfTheRun: 1 });
    const second =
      '1 relation(s) generated for a contact and an account another one joins already, linked to ' +
      'that one and not written: an org keeps one relation of the two, and the fields generated ' +
      'for it go nowhere.';

    expect(
      seedResultLines({ status: 'success', totalRecordsCreated: 1, objectResults: [entry] }, false),
    ).toEqual([
      '\nstatus:  success',
      'created: 1',
      '  AccountContactRelation: 1 created, 0 failed',
      `      ${second}`,
    ]);
    // With --json these lines are not printed: this one is, named after its object.
    expect(seedLinkedLines([entry])).toEqual([`  AccountContactRelation: ${second}`]);
  });

  it('says apart those linked to a record the platform wrote, and nothing of an object with none', () => {
    const lines = seedLinkedLines([
      { ...relationsOf({ records: 0, given: 0 }), writtenByThePlatform: undefined },
      relationsOf({ records: 3, given: 1, toAnotherOfTheRun: 2 }),
    ]);

    expect(lines).toEqual([
      expect.stringMatching(
        /^ {2}AccountContactRelation: 1 record\(s\) linked to the relation the org holds .* 1 given/,
      ),
      expect.stringMatching(
        /^ {2}AccountContactRelation: 2 relation\(s\) generated .* generated for them go nowhere\.$/,
      ),
    ]);
  });
});

describe('the verdict of a seed’s dry run', () => {
  const object = (objectApiName: string, recordsCreated: number, errors: string[] = []) => ({
    objectApiName,
    recordsCreated,
    recordsFailed: 0,
    createdIds: [],
    errors,
  });
  const said = (
    status: 'success' | 'partial' | 'failure',
    objectResults: ReturnType<typeof object>[],
  ): string[] =>
    dryRunVerdictLines(
      seedDryRunVerdict({
        target: 'DEV',
        words: ['--target', 'DEV', '--dry-run'],
        seed: 7,
        result: { status, objectResults },
        refusals: [],
      }),
    );

  it('names the object it skipped, beside the counts of the others', () => {
    // It counted the others and gave the line to run, the skip said far above.
    expect(
      said('partial', [
        object('Account', 10),
        object('Case', 0, ['Skipped: this org has no Case object.']),
      ]),
    ).toContain(
      'Would create 10 records in 1 object (Account 10). Left out whole, as said above: Case.',
    );
  });

  it('names none of a run that skipped nothing, nor of one that fails whole', () => {
    expect(said('success', [object('Account', 10), object('Case', 0)])).toContain(
      'Would create 10 records in 1 object (Account 10).',
    );
    const failed = said('failure', [object('Account', 0, ['Data__c: no such field.'])]);
    expect(failed).toContain('Would create no record.');
    expect(failed.at(-1)).toContain('A real run would fail too');
  });
});

describe('what a partial seed says last of the records refused', () => {
  it('gives each object with a refusal its counts and its reasons, and no line to the others', () => {
    const created = { objectApiName: 'Account', recordsCreated: 5, recordsFailed: 0, errors: [] };
    const refused = {
      objectApiName: 'Contact',
      recordsCreated: 1,
      recordsFailed: 2,
      errors: ['REQUIRED_FIELD_MISSING: Email [Email]', 'REQUIRED_FIELD_MISSING: Email [Email]'],
    };
    expect(leftOutOfTheSeed([created, refused])).toEqual([
      { objectApiName: 'Account', count: 0, lines: [] },
      {
        objectApiName: 'Contact',
        count: 2,
        lines: [
          '  Contact: 1 created, 2 failed',
          '      2 × REQUIRED_FIELD_MISSING (Email)',
          expect.stringContaining('REQUIRED_FIELD_MISSING: Email [Email]'),
        ],
      },
    ]);
  });
});
