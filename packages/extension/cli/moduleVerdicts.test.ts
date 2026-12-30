import { describe, expect, it } from 'vitest';
import type { UsersPlanAnswer } from '@sandforge/shared';
import { dryRunVerdictLines, type DryRunVerdict } from './dryRunVerdict.js';
import { commandOf } from './invocation.js';
import {
  cleanupVerdict,
  emptyVerdict,
  frozenLoadVerdict,
  rewindVerdict,
  usersVerdict,
} from './moduleVerdicts.js';
import { parseArgs as checkpointArgs } from './sandforge-checkpoint.js';
import { parseArgs as emptyArgs } from './sandforge-empty.js';
import { parseArgs as frozenArgs } from './sandforge-frozen.js';
import { parseArgs as usersArgs } from './sandforge-users.js';

const REFUSED = { code: 'AUTOMATION_NOT_ACCEPTED', message: 'a flow runs as records go' };

/** The lines a verdict ends on, the blank one before them left out. */
const said = (verdict: DryRunVerdict): string[] => dryRunVerdictLines(verdict).slice(1);

/** The words of the real run's line, as the command reads them. */
const line = (verdict: DryRunVerdict): string[] => ['node', 'script', ...verdict.realRun.words];

describe("what a cleanup's dry run ends on", () => {
  const words = ['--target', 'DEV', '--objects', 'Case,Contact', '--dry-run'];
  const found = [
    { objectApiName: 'Case', found: 2 },
    { objectApiName: 'Contact', found: 1 },
  ];

  it('counts what a real run would delete and gives its line', () => {
    expect(said(cleanupVerdict(words, 'DEV', found, []))).toEqual([
      'Dry run: nothing was written to DEV.',
      'Would delete 3 records in 2 objects (Case 2, Contact 1).',
      'A real run would go. To run it:',
      `  ${commandOf('cleanup')} --target DEV --objects Case,Contact`,
    ]);
  });

  it('gives no line where the org or what it runs refuses it, none of its objects could be read, or nothing was found', () => {
    expect(said(cleanupVerdict(words, 'DEV', found, [REFUSED])).slice(2)).toEqual([
      'A real run would be refused, 1 reason:',
      '  AUTOMATION_NOT_ACCEPTED: a flow runs as records go',
    ]);
    const broken = [{ objectApiName: 'Case', found: 0, error: 'no such column' }];
    expect(said(cleanupVerdict(words, 'DEV', broken, [])).at(-1)).toMatch(
      /^A real run would fail too: /,
    );
    const none = [{ objectApiName: 'Case', found: 0 }];
    expect(said(cleanupVerdict(words, 'DEV', none, []))).toEqual([
      'Dry run: nothing was written to DEV.',
      'Would delete no record.',
      'A real run would delete nothing: none of these records was found.',
    ]);
  });

  it('says how many of the records the org would refuse while others depend on them, and that the run exits 3', () => {
    const held = [found[0], { ...found[1], heldBack: 1 }];
    expect(said(cleanupVerdict(words, 'DEV', held, []))).toContainEqual(
      'DEV would refuse 1 of the Contact records while other records depend on them, as said ' +
        'above: a real run deletes the others and exits 3.',
    );
  });

  it('says how many orders are activated, which the org would refuse, and that the run exits 3', () => {
    const orders = [{ objectApiName: 'Order', found: 3, activated: 2 }];
    expect(said(cleanupVerdict(words, 'DEV', orders, []))).toContainEqual(
      'DEV would refuse 2 of the Order records until their order is back to Draft: a real run ' +
        'deletes the others and exits 3.',
    );
  });

  it('gives the line of a cleanup that deletes what it could read, and says that it exits 1 for the rest', () => {
    const some = [{ objectApiName: 'Case', found: 0, error: 'timed out' }, found[1]];
    expect(said(cleanupVerdict(words, 'DEV', some, []))).toEqual([
      'Dry run: nothing was written to DEV.',
      'Would delete 1 record in 1 object (Contact 1).',
      'A real run would go. To run it:',
      `  ${commandOf('cleanup')} --target DEV --objects Case,Contact`,
      'Case could not be read, as said above, and is not counted. A real run that cannot read ' +
        'it either deletes the others and exits 1.',
    ]);
  });

  it('says what stays past --max under the line', () => {
    const past = [{ objectApiName: 'Case', found: 2, pastMax: true as const }];
    expect(said(cleanupVerdict(words, 'DEV', past, [])).at(-1)).toBe(
      'It leaves what is past --max (Case): run it again, or give a higher --max.',
    );
  });
});

describe("what an emptying's dry run ends on", () => {
  const words = ['--target', 'DEV', '--whole-org', '--dry-run'];
  const total = { records: 1200, objects: 2, uncounted: [] as string[] };

  it('counts it as its lines do, and its line empties with --yes, which stands in for --dry-run', () => {
    const verdict = emptyVerdict(words, 'DEV', { total, deleteMode: 'recycle' }, []);
    expect(said(verdict)).toEqual([
      'Dry run: nothing was written to DEV.',
      'Would delete 1,200 records in 2 objects, to the recycle bin.',
      'A real run would go. To run it:',
      `  ${commandOf('empty')} --target DEV --whole-org --yes`,
    ]);
    expect(emptyArgs(line(verdict))).toMatchObject({ act: 'empty', dryRun: false });
  });

  it('says a count that may count less, and the objects the org would not count', () => {
    const more = { ...total, atLeast: true as const, uncounted: ['Case'] };
    expect(said(emptyVerdict(words, 'DEV', { total: more, deleteMode: 'hard' }, []))[1]).toBe(
      'Would delete at least 1,200 records in 2 objects, and those of Case, not counted, for good.',
    );
    // Not counted is not empty: the line is given.
    const unread = { records: 0, objects: 0, uncounted: ['Case'] };
    expect(
      said(emptyVerdict(words, 'DEV', { total: unread, deleteMode: 'recycle' }, [])).at(-1),
    ).toContain('--yes');
  });

  it('gives no line to empty what holds nothing', () => {
    const none = { records: 0, objects: 0, uncounted: [] };
    expect(said(emptyVerdict(words, 'DEV', { total: none, deleteMode: 'recycle' }, []))).toEqual([
      'Dry run: nothing was written to DEV.',
      'Would delete no record.',
      'A real run would delete nothing: these objects hold no record to delete.',
    ]);
  });
});

describe('what a plan of users ends on', () => {
  const user = (changes: number): UsersPlanAnswer['users'][number] =>
    ({
      username: 'tester@example.com',
      changes: Array.from({ length: changes }, () => ({})),
    }) as unknown as UsersPlanAnswer['users'][number];

  it('gives the line of the apply, for a plan and for the dry run of an apply', () => {
    const answer = { users: [user(2), user(0)], emailsToPeople: 1 };
    const plan = usersVerdict(['plan', '--org', 'uat', '--config', 'u.json'], 'uat', answer);
    expect(said(plan)).toEqual([
      'Plan: nothing was written to uat.',
      'Would set up 1 user, Salesforce emailing 1 person.',
      'A real run would go. It asks before it writes: in CI, add --yes.',
      'To run it:',
      `  ${commandOf('users')} apply --org uat --config u.json`,
    ]);
    const dry = ['apply', '--org', 'uat', '--config', 'u.json', '--dry-run'];
    const verdict = usersVerdict(dry, 'uat', answer);
    expect(said(verdict)[0]).toBe('Dry run: nothing was written to uat.');
    expect(verdict.realRun.words).toEqual(plan.realRun.words);
    expect(usersArgs(verdict.realRun.words)).toMatchObject({ verb: 'apply', dryRun: false });
  });

  it('says a refused plan by its codes, and one that changes nobody', () => {
    const words = ['plan', '--org', 'uat', '--config', 'u.json'];
    const refused = { users: [user(1)], emailsToPeople: 0, refusals: [REFUSED] };
    expect(said(usersVerdict(words, 'uat', refused))).toEqual([
      'Plan: nothing was written to uat.',
      'A real run would be refused, 1 reason, said above: AUTOMATION_NOT_ACCEPTED.',
    ]);
    expect(said(usersVerdict(words, 'uat', { users: [user(0)], emailsToPeople: 0 }))).toEqual([
      'Plan: nothing was written to uat.',
      'An apply would change nothing: each user is as the lines above say.',
    ]);
  });
});

describe("what a Frozen load's dry run ends on", () => {
  const words = ['load', '--config', 'f.json', '--target', 'TGT', '--dry-run'];
  const plan = (toInsert: number) =>
    ({ perObject: [{ objectApiName: 'Account', toInsert }] }) as unknown as Parameters<
      typeof frozenLoadVerdict
    >[2];

  it('counts what it would create, says that it asks, and gives its line', () => {
    const verdict = frozenLoadVerdict(words, 'TGT', plan(3), [], false);
    expect(said(verdict)).toEqual([
      'Dry run: nothing was written to TGT.',
      'Would create 3 records in 1 object (Account 3).',
      'A real run would go. It asks before it writes: in CI, add --yes.',
      'To run it:',
      `  ${commandOf('frozen')} load --config f.json --target TGT`,
    ]);
    expect(frozenArgs(line(verdict))).toMatchObject({ step: 'load', dryRun: false });
    const asked = frozenLoadVerdict([...words, '--yes'], 'TGT', plan(3), [], false);
    expect(said(asked)[2]).toBe('A real run would go. To run it:');
  });

  it('gives no line when it is refused, stopped on an error, or would create nothing', () => {
    expect(said(frozenLoadVerdict(words, 'TGT', plan(3), [REFUSED], false)).at(-1)).toMatch(
      /^A real run would be refused, 1 reason, said above: AUTOMATION_NOT_ACCEPTED\.$/,
    );
    expect(said(frozenLoadVerdict(words, 'TGT', undefined, [], true))).toEqual([
      'Dry run: nothing was written to TGT.',
      'A real run would fail too: fix what the lines above name, then run the dry run again.',
    ]);
    expect(said(frozenLoadVerdict(words, 'TGT', plan(0), [], false))).toEqual([
      'Dry run: nothing was written to TGT.',
      'Would create no record.',
      'A load would create nothing, as the lines above say.',
    ]);
  });

  it('says that a reload deletes first, one that creates nothing included', () => {
    const lines = said(frozenLoadVerdict([...words, '--reload'], 'TGT', plan(0), [], false));
    expect(lines.at(-2)).toContain('--reload');
    expect(lines.at(-1)).toBe(
      '--reload deletes what the loads before it created, then loads again.',
    );
  });

  it('says of a pilot reload no deletion, since a pilot purges nothing', () => {
    const pilot = [...words, '--pilot', '--reload'];
    const lines = said(frozenLoadVerdict(pilot, 'TGT', plan(3), [], false));
    expect(lines.at(-1)).toMatch(/ load --config f\.json --target TGT --pilot --reload$/);
    expect(said(frozenLoadVerdict(pilot, 'TGT', plan(0), [], false)).at(-1)).toBe(
      'A load would create nothing, as the lines above say.',
    );
  });
});

describe("what a rewind's dry run ends on", () => {
  const words = ['rewind', '--org', 'DEV', '--checkpoint', 'Before UAT', '--dry-run'];
  const none = { toDelete: 0, toGiveBack: 0, toBringBack: 0, toRecreate: 0 };
  const checkpoint = { name: 'Before UAT' };

  it('says what it would do, the alias it asks for, and its line, the name of the checkpoint one word', () => {
    const totals = { toDelete: 2, toGiveBack: 1, toBringBack: 0, toRecreate: 1 };
    const verdict = rewindVerdict(words, 'DEV', checkpoint, totals, true, [], []);
    expect(said(verdict)).toEqual([
      'Dry run: nothing was written to DEV.',
      'Would delete 2 records, give 1 record their values back, make 1 record again, with new Ids.',
      'A real run would go. It asks you to type DEV before it writes: in CI, add --yes.',
      'To run it:',
      expect.stringMatching(/ rewind --org DEV --checkpoint (['"])Before UAT\1$/),
    ]);
    expect(checkpointArgs(line(verdict))).toMatchObject({ command: 'rewind', dryRun: false });
  });

  it('says of the records to make again those Salesforce refuses, which stay deleted', () => {
    const totals = { ...none, toRecreate: 3 };
    expect(said(rewindVerdict(words, 'DEV', checkpoint, totals, true, [], [], 1))[1]).toBe(
      'Would make 2 records again, with new Ids, leave deleted 1 record Salesforce refuses, as ' +
        'said above.',
    );
    expect(said(rewindVerdict(words, 'DEV', checkpoint, totals, true, [], [], 3))[1]).toBe(
      'Would leave deleted 3 records Salesforce refuses, as said above.',
    );
  });

  it('gives no line when it is refused, or would change nothing', () => {
    expect(said(rewindVerdict(words, 'DEV', checkpoint, none, true, [], [REFUSED])).at(-1)).toMatch(
      /said above: AUTOMATION_NOT_ACCEPTED\.$/,
    );
    expect(said(rewindVerdict(words, 'DEV', checkpoint, none, false, [], []))).toEqual([
      'Dry run: nothing was written to DEV.',
      "A rewind to 'Before UAT' would change nothing, as the lines above say.",
    ]);
    // Links between files and records alone: no total counts them, and it writes.
    expect(said(rewindVerdict(words, 'DEV', checkpoint, none, true, [], [])).at(-1)).toContain(
      ' rewind --org DEV',
    );
  });

  it('never says that a rewind changes nothing, nor counts it whole, where an object could not be read', () => {
    expect(said(rewindVerdict(words, 'DEV', checkpoint, none, false, ['Case'], []))).toEqual([
      'Dry run: nothing was written to DEV.',
      "What a rewind to 'Before UAT' would do is not known: Case could not be read, as said " +
        'above. Nothing else would change. Run the dry run again once it can be read.',
    ]);
    const totals = { ...none, toDelete: 2 };
    const many = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    expect(said(rewindVerdict(words, 'DEV', checkpoint, totals, true, many, []))).toEqual([
      'Dry run: nothing was written to DEV.',
      'Would delete 2 records.',
      'A real run would go. It asks you to type DEV before it writes: in CI, add --yes.',
      'To run it:',
      expect.stringContaining(' rewind --org DEV'),
      'A, B, C, D, E and 2 more could not be read, and are not counted: a rewind that reads ' +
        'them may write there too. Run the dry run again once they can be read.',
    ]);
  });
});
