import { describe, it, expect, vi } from 'vitest';
import type { ExecutionObjectError, FieldInfo, ForgeProgressEvent } from '../ForgeExecutor.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import {
  SimulatedSecondPass,
  type SecondPassRule,
  type SecondPassRules,
} from './SimulatedSecondPass.js';
import type { FoundGap } from './SimulationGaps.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const field = (name: string, type: string): FieldInfo => ({
  name,
  type,
  queryable: true,
  createable: true,
  isReference: type === 'reference',
  defaultedOnCreate: false,
});

const FIELDS = [
  field('Title', 'string'),
  field('ReportsToId', 'reference'),
  field('Backup__c', 'reference'),
];

/** A contact that names no title may not name a manager. */
const TITLE_FIRST: SecondPassRule = {
  name: 'Title_First',
  message: 'Give a title before a manager.',
  field: 'ReportsToId',
  formula: 'AND(ISCHANGED(ReportsToId), ISBLANK(Title))',
};

/** One the evaluation does not take: only the target tells. */
const PATTERN: SecondPassRule = {
  name: 'Pattern',
  message: 'Not that title.',
  formula: 'AND(ISCHANGED(ReportsToId), REGEX(Title, "[a-z]+"))',
};

/** A lookup a contact owes, at the source record `to`. */
const owes = (
  newId: string,
  fieldName: string,
  to: string,
  more: Partial<PendingFkUpdate> = {},
): PendingFkUpdate => ({
  objectApiName: 'Contact',
  newId,
  sourceId: `source of ${newId}`,
  fieldName,
  sourceRefId: to,
  ...more,
});

/** A run none of whose lookups owed names a record outside the clone. */
const everyOne = (owed: readonly PendingFkUpdate[]): PendingFkUpdate[] => [...owed];

/** A pass over the rules of the target, and the run it tells. */
function aPass(read: () => Promise<SecondPassRules>, pendingFkUpdates: PendingFkUpdate[]) {
  const written = new Map([['boss', '003SIM000000000009']]);
  const errors: ExecutionObjectError[] = [];
  const gaps: FoundGap[] = [];
  const said: ForgeProgressEvent[] = [];
  const pass = new SimulatedSecondPass('tgt', { secondPassRules: vi.fn(read) });
  const run = {
    pendingFkUpdates,
    remapper: { get: (id: string) => written.get(id) },
    errors,
    gaps: { add: (gap: FoundGap) => gaps.push(gap) },
  };
  const rows = async (...payloads: Array<[string, Record<string, unknown>]>): Promise<void> => {
    await pass.readFor('Contact', [{ cleaned: [{ nullifiedFks: [1] }] }], FIELDS, undefined);
    for (const [id, payload] of payloads) pass.keep('Contact', id, payload);
  };
  return {
    pass,
    run,
    rows,
    written,
    errors,
    gaps,
    said,
    tell: (e: ForgeProgressEvent) => said.push(e),
  };
}

describe('the second pass of a dry run', () => {
  it('counts the lookup a rule of the target refuses, as a real run counts it, and names the rule', async () => {
    const owed = [owes('c1', 'ReportsToId', 'boss'), owes('c2', 'ReportsToId', 'boss')];
    const { pass, run, rows, errors, gaps, said, tell } = aPass(
      async () => ({ rules: [TITLE_FIRST] }),
      owed,
    );
    await rows(['c1', { LastName: 'A' }], ['c2', { LastName: 'B', Title: 'Buyer' }]);

    await pass.end(run, tell, everyOne);

    expect(errors).toEqual([
      expect.objectContaining({
        objectApiName: '__pass2__',
        failedCount: 1,
        attemptedCount: 2,
        samples: [
          expect.objectContaining({
            messages: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Give a title before a manager.'],
          }),
        ],
      }),
    ]);
    expect(gaps).toEqual([
      expect.objectContaining({
        kind: 'validation_rule',
        severity: 'warning',
        objectApiName: 'Contact',
        field: 'ReportsToId',
        value: 'Title_First',
        rows: 1,
        detail: {
          rule: 'Title_First',
          message: 'Give a title before a manager.',
          secondPassLookups: ['ReportsToId'],
          secondPassRefused: 1,
        },
      }),
    ]);
    expect(said.map((e) => e.message)).toEqual([
      '[dry-run] second pass: 1 lookup would stay empty once every record is written: see errors',
    ]);
    // The run's own list is read, never taken: other stages of the simulation read it.
    expect(owed).toHaveLength(2);
  });

  it('fills in the other lookups of an update a rule refuses on one of them, as the run sends it again', async () => {
    const { pass, run, rows, errors, tell } = aPass(
      async () => ({ rules: [TITLE_FIRST] }),
      [owes('c1', 'ReportsToId', 'boss'), owes('c1', 'Backup__c', 'boss')],
    );
    await rows(['c1', {}]);

    await pass.end(run, tell, everyOne);

    expect(errors).toEqual([expect.objectContaining({ failedCount: 1, attemptedCount: 2 })]);
    expect(pass.leavesEmpty('c1', 'ReportsToId')).toBe(true);
    expect(pass.leavesEmpty('c1', 'Backup__c')).toBe(false);
  });

  it('names a rule it cannot evaluate with the updates it may refuse, and counts none refused', async () => {
    const { pass, run, rows, errors, gaps, tell } = aPass(
      async () => ({ rules: [PATTERN, { name: 'Unread', message: 'No.' }] }),
      [owes('c1', 'ReportsToId', 'boss')],
    );
    await rows(['c1', { Title: 'Buyer' }]);

    await pass.end(run, tell, everyOne);

    expect(errors).toEqual([]);
    expect(gaps.map(({ value, detail }) => [value, detail?.['secondPassUnknown']])).toEqual([
      ['Pattern', 1],
      ['Unread', 1],
    ]);
    expect(gaps[0].detail).not.toHaveProperty('secondPassRefused');
  });

  it('says a lookup only an insert sets stays empty once its record is written after it', async () => {
    const { pass, run, rows, written, errors, tell } = aPass(
      async () => ({ rules: [] }),
      [owes('c1', 'ReportsToId', 'late', { insertOnly: true })],
    );
    await rows(['c1', {}]);

    await pass.settle(run);
    expect(pass.leavesEmpty('c1', 'ReportsToId')).toBe(false);
    written.set('late', '003SIM000000000010');
    await pass.end(run, tell, everyOne);

    expect(pass.leavesEmpty('c1', 'ReportsToId')).toBe(true);
    expect(errors).toEqual([expect.objectContaining({ failedCount: 1 })]);
    expect(errors[0].samples[0].messages[0]).toMatch(/left empty: only an insert sets it/);
  });

  it('judges each lookup once, those of a record not written yet when it is', async () => {
    const owed = [owes('c1', 'ReportsToId', 'late')];
    const { pass, run, rows, written, errors, gaps, tell } = aPass(
      async () => ({ rules: [TITLE_FIRST] }),
      owed,
    );
    await rows(['c1', {}], ['c2', {}]);
    await pass.settle(run);
    expect(pass.leavesEmpty('c1', 'ReportsToId')).toBe(false);

    written.set('late', '003SIM000000000010');
    owed.push(owes('c2', 'ReportsToId', 'boss'));
    await pass.settle(run);
    expect(pass.leavesEmpty('c1', 'ReportsToId')).toBe(true);
    await pass.end(run, tell, everyOne);

    expect(errors).toEqual([expect.objectContaining({ failedCount: 2, attemptedCount: 2 })]);
    expect(gaps).toEqual([expect.objectContaining({ rows: 2 })]);
  });

  it('counts at its end the lookups whose record is not written, of those the run owes', async () => {
    const { pass, run, rows, errors, said, tell } = aPass(
      async () => ({ rules: [] }),
      [
        owes('c1', 'ReportsToId', 'boss'),
        owes('c1', 'Backup__c', 'refused'),
        owes('c2', 'ReportsToId', 'refused'),
        owes('c2', 'Backup__c', 'elsewhere'),
      ],
    );
    await rows(['c1', {}], ['c2', {}]);
    await pass.settle(run);

    await pass.end(run, tell, (owed) => owed.filter((lookup) => lookup.sourceRefId === 'refused'));

    expect(errors).toEqual([
      expect.objectContaining({ objectApiName: '__pass2__', failedCount: 2, attemptedCount: 3 }),
    ]);
    expect(errors[0].samples[0].messages[0]).toMatch(/referenced parent .* was not cloned/);
    expect(said.map((e) => e.message)).toEqual([
      '[dry-run] second pass: 2 lookups would stay empty once every record is written: see errors',
    ]);
  });

  it('names the records it made ids up for by the source, and those of the target by theirs', async () => {
    const madeUp = new Set(['003SIM000000000001', '003SIM000000000009']);
    const pass = new SimulatedSecondPass(
      'tgt',
      { secondPassRules: async () => ({ rules: [TITLE_FIRST] }) },
      false,
      madeUp,
    );
    const errors: ExecutionObjectError[] = [];
    await pass.readFor('Contact', [{ cleaned: [{ nullifiedFks: [1] }] }], FIELDS, undefined);
    pass.keep('Contact', '003SIM000000000001', {});
    await pass.end(
      {
        pendingFkUpdates: [
          owes('003SIM000000000001', 'ReportsToId', '003SRC000000000009AAA', {
            sourceId: '003SRC000000000001AAA',
          }),
          owes('003TGT000000000002', 'Backup__c', '003SRC000000000009AAA', { insertOnly: true }),
        ],
        remapper: { get: () => '003SIM000000000009' },
        errors,
        gaps: null,
      },
      () => undefined,
      everyOne,
    );

    expect(errors[0].samples.map(({ recordSummary }) => recordSummary)).toEqual([
      expect.stringContaining('<source 003SRC000000000001AAA>'),
      expect.stringContaining('target=003TGT000000000002'),
    ]);
    expect(JSON.stringify(errors)).not.toContain('SIM');
  });

  it('says the rules could not be read, and refuses nothing', async () => {
    const { pass, run, rows, errors, gaps, said, tell } = aPass(
      async () => Promise.reject(new Error('INSUFFICIENT_ACCESS: no Tooling API')),
      [owes('c1', 'ReportsToId', 'boss')],
    );
    await rows(['c1', {}]);

    await pass.end(run, tell, everyOne);

    expect(errors).toEqual([]);
    expect(gaps).toEqual([]);
    expect(said.map((e) => e.message)).toEqual([
      '[dry-run] second pass: the validation rules of Contact could not be read (INSUFFICIENT_ACCESS: ' +
        'no Tooling API): whether one refuses the update that fills in its lookups is not known',
    ]);
  });

  it('asks the target nothing of an object none of whose rows owes a lookup, and once of one that does', async () => {
    const secondPassRules = vi.fn(async () => ({ rules: [] }));
    const pass = new SimulatedSecondPass('tgt', { secondPassRules });
    const none = [{ cleaned: [{ nullifiedFks: [] }] }];
    const some = [{ cleaned: [{ nullifiedFks: [1] }] }];

    await pass.readFor('Account', none, FIELDS, undefined);
    expect(secondPassRules).not.toHaveBeenCalled();
    await pass.readFor('Contact', some, FIELDS, undefined);
    await pass.readFor('Contact', some, FIELDS, undefined);

    expect(secondPassRules.mock.calls).toEqual([['tgt', 'Contact']]);
  });

  it("reads the record type a row goes in with, but a package's, and a bypass a mute may lend", async () => {
    const recordTypes = [
      {
        recordTypeId: '012000000000001AAA',
        developerName: 'Partner',
        name: 'Partner',
        available: true,
        active: true,
        master: false,
        defaultRecordTypeMapping: false,
      },
    ];
    const rule = (condition: string): SecondPassRule => ({
      name: condition,
      message: 'No.',
      formula: `AND(ISCHANGED(ReportsToId), ${condition})`,
    });
    const verdicts = async (mutes: boolean): Promise<unknown> => {
      const gaps: FoundGap[] = [];
      const pass = new SimulatedSecondPass(
        'tgt',
        {
          secondPassRules: async () => ({
            rules: [
              rule('RecordType.DeveloperName = "Partner"'),
              rule('NOT($Permission.Data_Load)'),
            ],
            permissions: new Set<string>(),
          }),
        },
        mutes,
      );
      await pass.readFor('Contact', [{ cleaned: [{ nullifiedFks: [1] }] }], FIELDS, {
        recordTypes,
      });
      pass.keep('Contact', 'c1', { RecordTypeId: '012000000000001' });
      await pass.end(
        {
          pendingFkUpdates: [owes('c1', 'ReportsToId', 'boss')],
          remapper: { get: () => '003SIM000000000009' },
          errors: [],
          gaps: { add: (gap) => gaps.push(gap) },
        },
        () => undefined,
        everyOne,
      );
      return gaps.map(({ detail }) => detail?.['secondPassRefused'] ?? 'unknown');
    };
    expect(await verdicts(false)).toEqual([1, 1]);
    expect(await verdicts(true)).toEqual([1, 'unknown']);
  });
});
