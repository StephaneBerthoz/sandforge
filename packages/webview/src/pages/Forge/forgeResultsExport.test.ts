import { describe, it, expect } from 'vitest';
import type {
  ForgeExecutionError,
  ForgeExecutionResult,
  ForgeGraph,
  MaskingVerification,
} from '@sandforge/shared';
import {
  createdTargets,
  lookupsLeftEmptyOf,
  objectResultsCsv,
  reportCell,
  rootCopyOf,
  rootsCsv,
  runErrorsReportLines,
  runFailureCell,
  runFailuresOf,
  runNotesReportLines,
  sampleReportWords,
  verificationReportLines,
  type ObjectResultRow,
} from './forgeResultsExport';
import { isRunNote } from './runLeft';
import { wholeOrgSampleResult } from './testing/wholeOrg';
import {
  ORPHAN_PARENTS_REPORT,
  RUN_NOTES,
  SECOND_PASS_REPORT,
  SKIPPED_WHOLE,
  TRAP_REFUSALS,
  UNMATCHED_REFERENCE_DATA,
} from './testing/forgeRunReports';

/** A run: two accounts and a contact created, an account linked to, the standard price book mapped. */
const RUN: Pick<
  ForgeExecutionResult,
  'idRemapTable' | 'idRemapExisting' | 'idRemapCreated' | 'idRemapWithTheirRecord'
> = {
  idRemapTable: {
    '001000000000001AAA': '001000000000101AAA',
    '001000000000002AAA': '001000000000102AAA',
    '003000000000001AAA': '003000000000101AAA',
    '001000000000003AAA': '001000000000103AAA',
    '003000000000002AAA': '003000000000102AAA',
    '01s000000000001AAA': '01s000000000101AAA',
  },
  idRemapExisting: ['001000000000003AAA', '003000000000002AAA'],
  idRemapWithTheirRecord: ['003000000000002AAA'],
  idRemapCreated: [
    { objectApiName: 'Account', sourceIds: ['001000000000001AAA', '001000000000002AAA'] },
    { objectApiName: 'Contact', sourceIds: ['003000000000001AAA'] },
  ],
};

describe('the records a run created, by target id', () => {
  it('names the object of each record the run created, and none it linked to or found', () => {
    expect([...createdTargets(RUN)].sort()).toEqual([
      ['001000000000101AAA', 'Account'],
      ['001000000000102AAA', 'Account'],
      ['003000000000101AAA', 'Contact'],
    ]);
  });
});

describe('the copy of the record the run cloned', () => {
  /** The run above, rooted at the accounts. */
  const ROOTED = {
    ...RUN,
    graph: {
      nodes: [
        { objectApiName: 'Contact', level: 1 },
        { objectApiName: 'Account', level: 0 },
      ],
    },
  } as unknown as Parameters<typeof rootCopyOf>[0];

  it('finds the record asked for, typed with 15 characters or 18', () => {
    const copy = { targetId: '001000000000102AAA', objectApiName: 'Account' };
    expect(rootCopyOf(ROOTED, '001000000000002AAA')).toEqual(copy);
    expect(rootCopyOf(ROOTED, '001000000000002')).toEqual(copy);
  });

  it('takes, for a run from a query, the first record it created of the root object', () => {
    expect(rootCopyOf(ROOTED, undefined)).toEqual({
      targetId: '001000000000101AAA',
      objectApiName: 'Account',
    });
  });

  it('gives the copy its object’s label where discovery’s describe gave the node one', () => {
    const labelled = {
      ...ROOTED,
      graph: {
        nodes: [
          { objectApiName: 'Contact', level: 1 },
          { objectApiName: 'Account', level: 0, label: 'Compte' },
        ],
      },
    } as unknown as Parameters<typeof rootCopyOf>[0];

    expect(rootCopyOf(labelled, '001000000000002AAA')).toEqual({
      targetId: '001000000000102AAA',
      objectApiName: 'Account',
      label: 'Compte',
    });
  });

  it('finds none of a record the target held, which the run linked to', () => {
    expect(rootCopyOf(ROOTED, '001000000000003AAA')).toBeUndefined();
    expect(rootCopyOf({ ...ROOTED, idRemapTable: {} }, '001000000000002AAA')).toBeUndefined();
  });
});

/**
 * The second pass refused by a lookup filter of the target: the update that
 * fills the lookup in is refused, with the filter's default message, and the
 * lookup stays empty.
 */
const SECOND_PASS_REFUSED: ForgeExecutionError = {
  objectApiName: '__pass2__',
  stage: 'insert',
  failedCount: 2,
  attemptedCount: 5,
  samples: [
    {
      recordSummary: 'Id=003000000000103AAA AccountId=001000000000104AAA',
      messages: [
        'FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist or does not match filter criteria.',
      ],
    },
  ],
};

describe('the per-object results as a file', () => {
  const rows: ObjectResultRow[] = [
    { objectApiName: 'Account', records: 3, status: 'done', errors: [] },
    {
      objectApiName: 'Contact',
      records: 4,
      status: 'error',
      errors: ['FIELD_INTEGRITY_EXCEPTION: bad, "quoted"', 'second'],
    },
    { objectApiName: 'Case', records: undefined, status: 'skipped', errors: [] },
    { objectApiName: 'Pricebook2', records: 1, status: 'done', errors: [] },
  ];

  it('writes each object with what the run read, its status code, what it created, linked and failed', () => {
    const lines = objectResultsCsv(rows, {
      idRemapByObject: [
        { objectApiName: 'Account', created: 2, linked: 1 },
        { objectApiName: 'Contact', created: 1, linked: 0 },
      ],
      errors: [
        {
          objectApiName: 'Contact',
          stage: 'insert',
          failedCount: 2,
          attemptedCount: 3,
          samples: [],
        },
        {
          objectApiName: 'Contact',
          stage: 'scope',
          failedCount: 1,
          attemptedCount: 0,
          samples: [],
        },
        // Neither written nor failed, whatever it counts.
        {
          objectApiName: 'Pricebook2',
          stage: 'scope',
          failedCount: 1,
          attemptedCount: 0,
          referenceData: true,
          samples: [],
        },
      ],
    }).split('\n');

    expect(lines).toEqual([
      '"Object","Records read","Status","Created","Linked","Failed","Errors"',
      '"Account","3","done","2","1","0",""',
      '"Contact","4","error","1","0","3","FIELD_INTEGRITY_EXCEPTION: bad, ""quoted""; second; 2 failed at insert; 1 failed at scope"',
      '"Case","","skipped","0","0","0",""',
      '"Pricebook2","1","done","0","0","0",""',
    ]);
  });

  it('gives an object the target refused what the run failed of it, as the copied report does', () => {
    // The Errors cell held discovery's words alone: the accounts the target
    // refused every one of read "error" and a failed count, and nothing of why.
    const lines = objectResultsCsv(
      [
        { objectApiName: 'Account', records: 2, status: 'error', errors: [] },
        { objectApiName: 'Contact', records: 1, status: 'error', errors: [] },
        { objectApiName: 'BusinessHours', records: 1, status: 'done', errors: [] },
        { objectApiName: 'Invoice__c', records: undefined, status: 'skipped', errors: [] },
      ],
      {
        idRemapByObject: [],
        errors: [...TRAP_REFUSALS, ...RUN_NOTES, UNMATCHED_REFERENCE_DATA, SKIPPED_WHOLE],
      },
    ).split('\n');

    expect(lines).toEqual([
      '"Object","Records read","Status","Created","Linked","Failed","Errors"',
      '"Account","2","error","0","0","2","2 failed at insert: REQUIRED_FIELD_MISSING"',
      // The contact's note, of the lookups it went in without, is no failure.
      '"Contact","1","error","0","0","1","1 failed at insert: FIELD_CUSTOM_VALIDATION_EXCEPTION"',
      // Nor is reference data the target holds no match for.
      '"BusinessHours","1","done","0","0","0",""',
      '"Invoice__c","","skipped","0","0","0","skipped whole"',
    ]);
  });

  it('gives the lookups the second pass left empty a row of their own, in the copied report’s words', () => {
    // The file had no line for them: those records are in the target without
    // the lookup, which the copied report says and the run counts failed
    // nowhere, so they stay out of the Failed column.
    const lines = objectResultsCsv(
      [
        { objectApiName: 'Account', records: 2, status: 'error', errors: [] },
        { objectApiName: 'Contact', records: 1, status: 'error', errors: [] },
      ],
      { idRemapByObject: [], errors: [...TRAP_REFUSALS, SECOND_PASS_REPORT, ...RUN_NOTES] },
    ).split('\n');

    expect(lines).toEqual([
      '"Object","Records read","Status","Created","Linked","Failed","Errors"',
      '"Account","2","error","0","0","2","2 failed at insert: REQUIRED_FIELD_MISSING"',
      '"Contact","1","error","0","0","1","1 failed at insert: FIELD_CUSTOM_VALIDATION_EXCEPTION"',
      '"Lookups the second pass left empty","","","","","","1 of 4 left empty"',
    ]);
  });

  it('gives the parents Auto-fetch could not copy a row of their own, in the copied report’s words', () => {
    // The file had no line for them, where the copied report counts them: the
    // rows that needed them fail under their own object, and the run counts
    // the parents failed nowhere, so they stay out of the Failed column.
    const lines = objectResultsCsv(
      [
        { objectApiName: 'Account', records: 2, status: 'error', errors: [] },
        { objectApiName: 'Contact', records: 1, status: 'error', errors: [] },
      ],
      {
        idRemapByObject: [],
        errors: [...TRAP_REFUSALS, SECOND_PASS_REPORT, ORPHAN_PARENTS_REPORT, ...RUN_NOTES],
      },
    ).split('\n');

    expect(lines).toEqual([
      '"Object","Records read","Status","Created","Linked","Failed","Errors"',
      '"Account","2","error","0","0","2","2 failed at insert: REQUIRED_FIELD_MISSING"',
      '"Contact","1","error","0","0","1","1 failed at insert: FIELD_CUSTOM_VALIDATION_EXCEPTION"',
      '"Lookups the second pass left empty","","","","","","1 of 4 left empty"',
      '"Parents fetched outside the clone, not copied","","","","","","2 of 2 not copied: REQUIRED_FIELD_MISSING"',
    ]);
  });

  it('gives no row to the parents of a run that copied every one it fetched', () => {
    const lines = objectResultsCsv([], {
      idRemapByObject: [],
      errors: [{ ...ORPHAN_PARENTS_REPORT, failedCount: 0, samples: [] }],
    }).split('\n');

    expect(lines).toEqual([
      '"Object","Records read","Status","Created","Linked","Failed","Errors"',
    ]);
  });

  it('names the codes the second pass was refused with on its row', () => {
    const lines = objectResultsCsv([], {
      idRemapByObject: [],
      errors: [SECOND_PASS_REFUSED],
    }).split('\n');

    expect(lines).toEqual([
      '"Object","Records read","Status","Created","Linked","Failed","Errors"',
      '"Lookups the second pass left empty","","","","","","2 of 5 left empty: FIELD_FILTER_VALIDATION_EXCEPTION"',
    ]);
  });
});

describe('a sample of the whole org in the report and the file', () => {
  it('says the share, the seed, the draw, the plan and who drew it, and why the run drew its own', () => {
    expect(sampleReportWords(wholeOrgSampleResult({ drawnBy: 'dryRun' }))).toBe(
      '0.4 % of the roots of each object, seed 1, spread over the org; plan SHA-256 ' +
        '9f86d081884c…, drawn 2026-11-14T14:02:00.000Z; drawn by the simulation, its plan taken up',
    );
    expect(
      sampleReportWords(
        wholeOrgSampleResult({ draw: 'recent', drawnBy: 'run', drawnAgain: 'planGone' }),
      ),
    ).toMatch(
      /the newest first; .*; drawn by this run \(the plan of the run this one retried was gone\)$/,
    );
    // A result kept before it was said names no one.
    expect(sampleReportWords(wholeOrgSampleResult())).toMatch(/drawn 2026-11-14T14:02:00\.000Z$/);
  });

  it('says a draw of the oldest as such, never as spread over the org', () => {
    expect(sampleReportWords(wholeOrgSampleResult({ draw: 'oldest' }))).toMatch(
      /^0\.4 % of the roots of each object, seed 1, the oldest first; plan /,
    );
  });

  it('says how the roots were chosen, its share then of the roots in the draw', () => {
    expect(
      sampleReportWords(
        wholeOrgSampleResult({
          draw: 'oldest',
          roots: {
            window: {
              field: 'CreatedDate',
              from: '2025-01-01T00:00:00Z',
              to: '2025-07-01T00:00:00Z',
            },
            whereObjects: ['Account'],
            strataFields: ['Account.RecordTypeId'],
          },
        }),
      ),
    ).toMatch(
      /^0\.4 % of the roots in the draw of each object, seed 1, the oldest first; roots made from 2025-01-01T00:00:00Z to before 2025-07-01T00:00:00Z \(UTC\), the roots of Account filtered, stratified by Account\.RecordTypeId; plan /,
    );
    expect(
      sampleReportWords(
        wholeOrgSampleResult({
          roots: {
            window: { field: 'LastModifiedDate', lastDays: 30, from: '2026-10-15T10:00:00Z' },
          },
        }),
      ),
    ).toMatch(/roots last modified in the last 30 days \(from 2026-10-15T10:00:00Z, UTC\); plan /);
    // Strata alone keep every root in the draw: the share is of every root.
    expect(
      sampleReportWords(wholeOrgSampleResult({ roots: { strataFields: ['Lead.Status'] } })),
    ).toMatch(/^0\.4 % of the roots of each object, .*; stratified by Lead\.Status; plan /);
  });

  it('gives the sample a row of the results file', () => {
    const lines = objectResultsCsv([], {
      idRemapByObject: [],
      errors: [],
      sample: wholeOrgSampleResult({ drawnBy: 'run' }),
    }).split('\n');

    expect(lines).toEqual([
      '"Object","Records read","Status","Created","Linked","Failed","Errors"',
      '"Sample of the whole org","","","","","","0.4 % of the roots of each object, seed 1, ' +
        'spread over the org; plan SHA-256 9f86d081884c…, drawn 2026-11-14T14:02:00.000Z; drawn by this run"',
    ]);
  });
});

describe('the lookups the second pass left empty', () => {
  it('adds up what each report of the pass left and tried, and names each code once', () => {
    expect(lookupsLeftEmptyOf([...TRAP_REFUSALS, SECOND_PASS_REPORT, SECOND_PASS_REFUSED])).toEqual(
      { leftEmpty: 3, attempted: 9, codes: ['FIELD_FILTER_VALIDATION_EXCEPTION'] },
    );
  });

  it('is nothing for a run whose second pass left none', () => {
    expect(lookupsLeftEmptyOf([...TRAP_REFUSALS, ...RUN_NOTES])).toBeUndefined();
  });
});

/** A report of the run, failing one record at insert unless told otherwise. */
function report(
  objectApiName: string,
  fields: Partial<ForgeExecutionError> = {},
): ForgeExecutionError {
  return {
    objectApiName,
    stage: 'insert',
    failedCount: 1,
    attemptedCount: 1,
    samples: [],
    ...fields,
  };
}

/** The rows of a record-scoped run held back for want of the account they need, as the run says it. */
const HELD_BACK = report('Opportunity', {
  stage: 'scope',
  failedCount: 3,
  attemptedCount: 0,
  samples: [
    {
      recordSummary: 'AccountId → Account (3 records)',
      messages: [
        'Not written: AccountId may not be left empty, and the Account it points at failed in this run.',
      ],
    },
  ],
});

describe('a cell of the copied report', () => {
  it('runs spaces and line breaks into one space, so a message over lines keeps its row', () => {
    expect(reportCell('  execution of BeforeInsert\n\ncaused by:\tSystem.LimitException  ')).toBe(
      'execution of BeforeInsert caused by: System.LimitException',
    );
  });

  it('escapes a pipe, which would otherwise open a column', () => {
    expect(reportCell('Status must be Open | Closed')).toBe('Status must be Open \\| Closed');
  });

  it('escapes a backslash too, so a message’s own \\| keeps its pipe in the cell', () => {
    expect(reportCell('Path C:\\temp | other')).toBe('Path C:\\\\temp \\| other');
    expect(reportCell('Open \\| Closed')).toBe('Open \\\\\\| Closed');
  });

  it('cuts a long message at 300 characters with an ellipsis', () => {
    const cell = reportCell('x'.repeat(400));
    expect(cell).toHaveLength(300);
    expect(cell.endsWith('…')).toBe(true);
    expect(reportCell('x'.repeat(300))).toBe('x'.repeat(300));
  });
});

describe('what the run failed of an object, in parts the results page words', () => {
  it('gives each report its stage, its count, whether it skipped the object, and its codes', () => {
    expect(
      runFailuresOf('Account', [
        ...TRAP_REFUSALS,
        report('Account', { stage: 'query', failedCount: 0, attemptedCount: 0 }),
      ]),
    ).toEqual([
      {
        stage: 'insert',
        failed: 2,
        skipped: false,
        drafts: false,
        codes: ['REQUIRED_FIELD_MISSING'],
      },
      { stage: 'query', failed: 0, skipped: false, drafts: false, codes: [] },
    ]);
    expect(runFailuresOf('Invoice__c', [SKIPPED_WHOLE])).toEqual([
      { stage: 'scope', failed: 0, skipped: true, drafts: false, codes: [] },
    ]);
  });

  it('leaves out notes, reference data, the second pass and other objects', () => {
    const reports = [...RUN_NOTES, UNMATCHED_REFERENCE_DATA, SECOND_PASS_REPORT, ...TRAP_REFUSALS];
    expect(runFailuresOf('FeedItem', reports)).toEqual([]);
    expect(runFailuresOf('BusinessHours', reports)).toEqual([]);
    expect(runFailuresOf('Contact', reports)).toEqual([
      {
        stage: 'insert',
        failed: 1,
        skipped: false,
        drafts: false,
        codes: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'],
      },
    ]);
  });
});

describe('what the run failed of an object, for its Errors cell', () => {
  it('says how many failed at which stage, with the code each refusal opens with', () => {
    expect(runFailureCell('Account', TRAP_REFUSALS)).toBe(
      '2 failed at insert: REQUIRED_FIELD_MISSING',
    );
    expect(runFailureCell('Contact', TRAP_REFUSALS)).toBe(
      '1 failed at insert: FIELD_CUSTOM_VALIDATION_EXCEPTION',
    );
  });

  it('names each code its samples open with once, and none from what the run says after it', () => {
    // A row refused again once sent without the field the first refusal
    // named: the line that says so quotes that refusal, and is no code.
    expect(
      runFailureCell('Contact', [
        report('Contact', {
          failedCount: 2,
          attemptedCount: 3,
          samples: [
            {
              recordSummary: 'LastName=Contact 0007 FirstName=Trap',
              messages: [
                'FIELD_CUSTOM_VALIDATION_EXCEPTION: Email is required. [Email]',
                'Sent again without Phone after the first refusal: INVALID_EMAIL_ADDRESS: Email: invalid email address [Email]',
              ],
            },
            {
              recordSummary: 'LastName=Contact 0008 FirstName=Trap',
              messages: [
                'FIELD_CUSTOM_VALIDATION_EXCEPTION: Email is required. [Email]',
                'DUPLICATES_DETECTED: Use one of these records?',
              ],
            },
          ],
        }),
      ]),
    ).toBe('2 failed at insert: FIELD_CUSTOM_VALIDATION_EXCEPTION, DUPLICATES_DETECTED');
  });

  it('tells the records no call carried to the target from those it refused', () => {
    const unsent = report('OrderItem', { failedCount: 3, attemptedCount: 3, notSent: 3 });
    expect(runFailuresOf('OrderItem', [unsent])).toEqual([
      { stage: 'insert', failed: 3, skipped: false, drafts: false, notSent: 3, codes: [] },
    ]);
    expect(runFailureCell('OrderItem', [unsent])).toBe('3 failed at insert, 3 of them never sent');
  });

  it('says an object skipped whole, the rows held back, and joins its reports with semicolons', () => {
    expect(runFailureCell('Invoice__c', [SKIPPED_WHOLE])).toBe('skipped whole');
    expect(
      runFailureCell('Order', [
        {
          objectApiName: 'Order',
          stage: 'insert',
          failedCount: 4,
          attemptedCount: 4,
          samples: [],
          leftDraft: true,
        },
      ]),
    ).toBe('4 left as drafts');
    const drafts = (perhapsDraft: number) =>
      report('Order', { failedCount: 4, leftDraft: true, perhapsDraft });
    expect(runFailureCell('Order', [drafts(1)])).toBe('3 left as drafts, 1 perhaps still drafts');
    expect(runFailureCell('Order', [drafts(4)])).toBe('4 perhaps still drafts');
    // The copied report counts them apart too, and names each row by what is known of it.
    const mixed = runErrorsReportLines([drafts(1)]).join('\n');
    expect(mixed).toContain('- Records written, and left as drafts: 3');
    expect(mixed).toContain(
      '- Records written, perhaps still drafts: the target org did not say: 1',
    );
    expect(mixed).toContain('| Order | left as drafts |');
    const unknown = runErrorsReportLines([drafts(4)]).join('\n');
    expect(unknown).not.toContain('left as drafts');
    expect(unknown).toContain('| Order | perhaps still drafts |');
    expect(
      runFailureCell('Invoice__c', [
        report('Invoice__c', { stage: 'scope', failedCount: 5, skipped: true }),
      ]),
    ).toBe('5 failed at scope (skipped whole)');
    expect(runFailureCell('Opportunity', [HELD_BACK, ...TRAP_REFUSALS])).toBe('3 failed at scope');
    expect(
      runFailureCell('Account', [
        ...TRAP_REFUSALS,
        report('Account', { stage: 'query', failedCount: 0, attemptedCount: 0 }),
      ]),
    ).toBe('2 failed at insert: REQUIRED_FIELD_MISSING; 0 failed at query');
  });

  it('is empty for an object with notes only, reference data, or nothing at all', () => {
    const reports = [...RUN_NOTES, UNMATCHED_REFERENCE_DATA];
    expect(runFailureCell('Contact', reports)).toBe('');
    expect(runFailureCell('FeedItem', reports)).toBe('');
    expect(runFailureCell('BusinessHours', reports)).toBe('');
    expect(runFailureCell('Account', reports)).toBe('');
  });
});

describe("the copied report's Run Errors section", () => {
  it('says nothing of a run that failed nothing, its notes and reference data included', () => {
    expect(runErrorsReportLines([])).toEqual([]);
    expect(runErrorsReportLines([...RUN_NOTES, UNMATCHED_REFERENCE_DATA])).toEqual([]);
  });

  it('counts the failed records across distinct objects, then a row per report', () => {
    const lines = runErrorsReportLines([
      ...TRAP_REFUSALS,
      SKIPPED_WHOLE,
      SECOND_PASS_REPORT,
      // Neither failures nor counted.
      ...RUN_NOTES,
      UNMATCHED_REFERENCE_DATA,
    ]);

    expect(lines).toEqual([
      '',
      '## Run Errors',
      '',
      '- Failed records: 3 across 3 objects',
      // Those contacts are in the target, without the lookup.
      '- Lookups the second pass left empty: 1',
      '',
      '| Object | Stage | Failed | Attempted | Codes seen in samples | Sample message |',
      '|--------|-------|--------|-----------|-----------------------|----------------|',
      // The no-break space Salesforce puts before a colon in French runs into a space.
      "| Account | insert | 2 | 2 | REQUIRED_FIELD_MISSING (2 of 2 samples) | REQUIRED_FIELD_MISSING: Des champs obligatoires n'ont pas été remplis : [Trap_Target_Only__c] |",
      '| Contact | insert | 1 | 1 | FIELD_CUSTOM_VALIDATION_EXCEPTION (1 of 1 sample) | FIELD_CUSTOM_VALIDATION_EXCEPTION: Email is required. [Email] |',
      '| Invoice__c | skipped whole | 0 | 0 | (no code) | Object is not in the target org, or the user the run writes as cannot see it: none of its records can be written there |',
      "| Lookups set once every record is in | insert | 1 | 4 | (no code) | Cycle FK 'ReportsToId' could not be resolved — referenced parent (source 003000000000009AAA) was not cloned |",
    ]);
    const text = lines.join('\n');
    expect(text).not.toContain('BusinessHours');
    expect(text).not.toContain('FeedItem');
    expect(text).not.toContain('Written without');
  });

  it('counts the second pass apart from the failed records, and as no object', () => {
    expect(runErrorsReportLines([SECOND_PASS_REPORT]).slice(0, 5)).toEqual([
      '',
      '## Run Errors',
      '',
      '- Lookups the second pass left empty: 1',
      '',
    ]);
  });

  it('counts the parents fetched outside the clone apart from the failed records, and as no object', () => {
    // Counted as an object, with its parents among the failed records, the
    // fetched parents' report read "5 failed records across 3 objects" of a
    // run that failed 3 rows of 2 objects, the rows that needed those parents
    // among them.
    const lines = runErrorsReportLines([...TRAP_REFUSALS, ORPHAN_PARENTS_REPORT]);

    expect(lines.slice(0, 6)).toEqual([
      '',
      '## Run Errors',
      '',
      '- Failed records: 3 across 2 objects',
      '- Parents fetched outside the clone, not copied: 2',
      '',
    ]);
    // Its row stays, as the errors panel lists it.
    expect(lines.at(-1)).toMatch(
      /^\| Account, brought along as missing parents \| insert \| 2 \| 2 \| /,
    );
  });

  it('says only the parents not copied of a run that failed nothing else', () => {
    expect(runErrorsReportLines([ORPHAN_PARENTS_REPORT]).slice(0, 5)).toEqual([
      '',
      '## Run Errors',
      '',
      '- Parents fetched outside the clone, not copied: 2',
      '',
    ]);
  });

  it('counts each code by the samples it was seen in, and keeps a message over lines on its row', () => {
    const lines = runErrorsReportLines([
      report('Contact', {
        failedCount: 3,
        attemptedCount: 3,
        samples: [
          {
            recordSummary: 'LastName=Contact 0001',
            messages: [
              'FIELD_CUSTOM_VALIDATION_EXCEPTION: Status must be Open | Closed\n\nSee the rule',
            ],
          },
          {
            recordSummary: 'LastName=Contact 0002',
            messages: [
              'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id',
              'FIELD_CUSTOM_VALIDATION_EXCEPTION: Status must be Open | Closed',
            ],
          },
          {
            recordSummary: 'LastName=Contact 0003',
            messages: ['INVALID_CROSS_REFERENCE_KEY: invalid cross reference id'],
          },
        ],
      }),
    ]);

    expect(lines[3]).toBe('- Failed records: 3 across 1 object');
    expect(lines[7]).toBe(
      '| Contact | insert | 3 | 3 | FIELD_CUSTOM_VALIDATION_EXCEPTION (2 of 3 samples), INVALID_CROSS_REFERENCE_KEY (2 of 3 samples) | FIELD_CUSTOM_VALIDATION_EXCEPTION: Status must be Open \\| Closed See the rule |',
    );
  });
});

describe("the copied report's Run Notes section", () => {
  it('says nothing of a run that took no note', () => {
    expect(runNotesReportLines([])).toEqual([]);
  });

  it('gives each sample of a note a row: what it is about, then what it says', () => {
    // A note of the lookups an object went in without names each in a sample
    // of its own: kept to its first, the report named one lookup of two.
    const notes = [
      ...TRAP_REFUSALS,
      ...RUN_NOTES,
      UNMATCHED_REFERENCE_DATA,
      report('Lead', { stage: 'scope', failedCount: 0, attemptedCount: 0 }),
    ].filter(isRunNote);

    expect(runNotesReportLines(notes)).toEqual([
      '',
      '## Run Notes',
      '',
      '| Object | Note |',
      '|--------|------|',
      '| Contact | ReportsToId → Contact (2 records) — Written without ReportsToId: the target holds no record of these ids, outside the run. |',
      '| Contact | Trap_Preferred_Account__c → Account (1 record) — Written without Trap_Preferred_Account__c: the target holds no record of these ids, outside the run. |',
      '| FeedItem | Type=TrackedChange (1 record) — Not written: the platform writes each tracked change itself, and refuses one a copy sends. |',
      '| BusinessHours | Id=01m000000000001AAA matchValue=Office hours — Reference-data row not found on target org |',
      '| Lead | - |',
    ]);
  });
});

describe('the roots of a clone from records with their copies, as a CSV file', () => {
  const roots: NonNullable<ForgeExecutionResult['roots']> = {
    objectApiName: 'Account',
    from: 'plan',
    cap: 200,
    asked: 4,
    read: 3,
    gone: ['001000000000004AAA'],
    written: 1,
    linked: 1,
    failed: [
      { id: '001000000000003AAA', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION, no "rule" here' },
    ],
    sha256: 'a'.repeat(64),
    readAt: '2026-11-14T14:02:00.000Z',
    ids: [
      { source: '001000000000001AAA', target: '001000000000101AAA' },
      { source: '001000000000002AAA', target: '001000000000102AAA' },
      { source: '001000000000003AAA' },
      { source: '001000000000004AAA' },
    ],
  };

  it('gives each root its copy in the target and what became of it, quoting what needs it', () => {
    expect(rootsCsv({ roots, idRemapExisting: ['001000000000002AAA'] })?.split('\n')).toEqual([
      '"Object","Source Id","Target Id","Outcome","Reason"',
      '"Account","001000000000001AAA","001000000000101AAA","written",""',
      '"Account","001000000000002AAA","001000000000102AAA","linked to existing",""',
      '"Account","001000000000003AAA","","refused","FIELD_CUSTOM_VALIDATION_EXCEPTION, no ""rule"" here"',
      '"Account","001000000000004AAA","","gone from the source",""',
    ]);
  });

  it('says which roots no run writes, and what each is', () => {
    const ofEvents: typeof roots = {
      ...roots,
      objectApiName: 'Event',
      asked: 2,
      read: 2,
      gone: [],
      written: 0,
      linked: 0,
      failed: [],
      notCloned: [
        { id: '00U000000000001AAA', why: 'copy' },
        { id: '00U000000000002AAA', why: 'series' },
        { id: '00U000000000003AAA', why: 'platform' },
      ],
      ids: [1, 2, 3].map((n) => ({ source: `00U00000000000${n}AAA` })),
    };
    expect(rootsCsv({ roots: ofEvents })?.split('\n').slice(1)).toEqual([
      '"Event","00U000000000001AAA","","not cloned","a copy in an invitee\'s calendar"',
      '"Event","00U000000000002AAA","","not cloned","the row of a whole series"',
      '"Event","00U000000000003AAA","","not cloned","a record Salesforce writes itself"',
    ]);
  });

  it('names the copies an earlier part of the run wrote or it linked to, as the run says it, and what it never reached as not written', () => {
    const taken: typeof roots = {
      ...roots,
      asked: 4,
      read: 4,
      gone: [],
      written: 2,
      writtenEarlier: 1,
      linked: 1,
      failed: [{ id: '001000000000004AAA', reason: 'not written', unanswered: true }],
      ids: [
        { source: '001000000000001AAA', target: '001000000000101AAA', how: 'earlierPart' },
        { source: '001000000000002AAA', target: '001000000000102AAA' },
        { source: '001000000000003AAA', target: '001000000000103AAA', how: 'linked' },
        { source: '001000000000004AAA' },
      ],
    };
    // The run's ids are in its journal: its result lists none it linked to.
    // Of a run taken up it lists those its earlier part wrote among them.
    for (const idRemapExisting of [undefined, ['001000000000001AAA', '001000000000003AAA']]) {
      expect(rootsCsv({ roots: taken, idRemapExisting })?.split('\n').slice(1)).toEqual([
        '"Account","001000000000001AAA","001000000000101AAA","written by an earlier part of the run",""',
        '"Account","001000000000002AAA","001000000000102AAA","written",""',
        '"Account","001000000000003AAA","001000000000103AAA","linked to existing",""',
        '"Account","001000000000004AAA","","not written",""',
      ]);
    }
  });

  it('says how many roots the result leaves out, and gives no file of a result that names none', () => {
    expect(
      rootsCsv({ roots: { ...roots, idsLeftOut: 12 } })
        ?.split('\n')
        .at(-1),
    ).toBe('"Account","","","12 more not named",""');
    expect(rootsCsv({ roots: { ...roots, ids: undefined } })).toBeUndefined();
    expect(rootsCsv({})).toBeUndefined();
  });
});

describe('what the run anonymized and its verifications, in the copied report', () => {
  const graph = {
    nodes: [
      {
        objectApiName: 'Contact',
        fieldCount: 12,
        piiFields: [],
        anonymizeFields: ['Email', 'LastName'],
      },
      { objectApiName: 'Account', fieldCount: 20, piiFields: [], anonymizeFields: [] },
    ],
  } as unknown as ForgeGraph;
  const values = {
    verdict: 'left',
    totals: {
      kept: 5,
      verified: 5,
      valuesLeft: 0,
      foundElsewhere: 5,
      gone: 0,
      notRead: 0,
      notKept: 0,
      historyLeft: 0,
      reachable: 0,
      sourceGone: 0,
      changedInSource: 0,
    },
    objects: [
      {
        objectApiName: 'Contact',
        elsewhere: [
          { fieldApiName: 'Description', as: 'email', records: 5, ids: ['003000000000101AAA'] },
        ],
        fields: [],
      },
    ],
  } as unknown as MaskingVerification;

  it('names the fields the run anonymized per object, its mode, and both verdicts with their counts', () => {
    const lines = verificationReportLines({
      graph,
      config: {
        anonymizePII: true,
        anonymizationMode: 'standard',
      } as ForgeExecutionResult['config'],
      verification: {
        verdict: 'verified',
        verifiedAt: '2026-12-02T10:00:00.000Z',
        attempts: 2,
        objects: [],
      },
      maskingVerification: values,
    });

    expect(lines).toEqual([
      '',
      '## Anonymization',
      '',
      'Anonymized: yes, mode standard (the personal fields its selection named).',
      '',
      '| Object | Fields anonymized |',
      '|--------|-------------------|',
      '| Contact | Email, LastName |',
      '',
      '## Verification',
      '',
      '- Records: VERIFIED (2 readings, 2026-12-02T10:00:00.000Z)',
      '- Values: LEFT — copied 5, verified 5, values left 0, found elsewhere 5, reaching someone 0, gone from the source 0, changed in the source 0, not read 0',
      '  - This verification cannot see, in a text, a first or a last name alone, nor the name of someone the run did not copy, nor that of a company, which this mode copies as it is',
      '  - Contact.Description holds an email address of the source on 5 record(s)',
    ]);
    expect(lines.join('\n')).not.toContain('003000000000101AAA');
  });

  it('names the personal fields the part it took up copied as the source holds them', () => {
    const report = (copiedAsReadBefore: ForgeExecutionResult['copiedAsReadBefore']): string[] =>
      verificationReportLines({
        graph,
        config: { anonymizePII: true } as ForgeExecutionResult['config'],
        ...(copiedAsReadBefore ? { copiedAsReadBefore } : {}),
      });
    const objects = [
      { objectApiName: 'Account', fields: ['Phone', 'Website'] },
      { objectApiName: 'Lead', fields: [] },
    ];

    expect(report({ objects }).join('\n')).toContain(
      'The records written before this part of the run hold these personal fields as the source does:\n\n' +
        '- Account: Phone, Website\n- Lead: its fields could not be read\n\n## Verification',
    );
    expect(report({ objects, notRead: ['Account', 'Lead'] })).toEqual(
      expect.arrayContaining([
        '- Account: Phone, Website; its other fields could not be read',
        '- Lead: its fields could not be read',
      ]),
    );
    expect(report({ objects, unsure: true, mayBeUnticked: true }).join('\n')).toMatch(
      /may hold these personal fields[\s\S]*unticked for that part/,
    );
    expect(report(undefined).join('\n')).not.toContain('before this part');
  });

  it('says the numbers already fictional in the source, copied as they are', () => {
    const lines = verificationReportLines({
      graph,
      config: { anonymizePII: true } as ForgeExecutionResult['config'],
      maskingVerification: {
        ...values,
        verdict: 'clean',
        objects: [
          {
            objectApiName: 'Contact',
            fields: [
              {
                fieldApiName: 'Phone',
                compared: 3,
                left: 0,
                asItsRuleWrites: 3,
                alreadyFictional: 2,
              },
            ],
            elsewhere: [],
          },
        ],
      } as unknown as MaskingVerification,
    });

    expect(lines).toContain(
      '  - Contact.Phone already held a number of the range kept for fiction in the source on ' +
        '2 record(s), copied as it is',
    );
  });

  it('names the texts to read again apart from what the verdict counts, and no record of them', () => {
    const COPY = '500000000000101AAA';
    const lines = verificationReportLines({
      graph,
      config: {
        anonymizePII: true,
        anonymizationMode: 'everything',
      } as ForgeExecutionResult['config'],
      maskingVerification: {
        ...values,
        anonymizationMode: 'everything',
        verdict: 'clean',
        totals: { ...values.totals, foundElsewhere: 0, toReadAgain: 4 },
        objects: [
          {
            objectApiName: 'Case',
            fields: [],
            elsewhere: [],
            toReadAgain: [
              { fieldApiName: 'Subject', as: 'sender', records: 2, ids: [COPY] },
              { fieldApiName: 'Description', as: 'words', records: 1, ids: [COPY] },
              { fieldApiName: 'Comments', as: 'number', records: 1, ids: [COPY] },
            ],
          },
        ],
      } as unknown as MaskingVerification,
    });

    expect(lines.find((line) => line.startsWith('- Values: '))).toMatch(
      /^- Values: CLEAN — .*, not read 0, to read again 4$/,
    );
    expect(lines).toContain(
      '  - This verification cannot see, in a text, a first or a last name alone of someone the ' +
        'record is not about (but for a last name after a title), nor the name of someone the run ' +
        'did not copy and no record it copied points at, nor that of a company the record is not ' +
        'tied to',
    );
    expect(lines).toContain(
      "  - Case.Subject, to read again: holds a name given on a web form or by an email's sender " +
        'on 2 record(s), not counted in the verdict',
    );
    expect(lines).toContain(
      '  - Case.Description, to read again: holds words that may be the name of someone ' +
        'anonymized on 1 record(s), not counted in the verdict',
    );
    expect(lines).toContain(
      "  - Case.Comments, to read again: holds a number that may be someone's, a phone, an " +
        'identity or an account number on 1 record(s), not counted in the verdict',
    );
    expect(lines.join('\n')).not.toContain(COPY);
  });

  it('names the people its values were verified without, by how many and on which objects', () => {
    const lines = verificationReportLines({
      graph,
      config: {
        anonymizePII: true,
        anonymizationMode: 'everything',
      } as ForgeExecutionResult['config'],
      maskingVerification: {
        ...values,
        verdict: 'incomplete',
        peopleNotRead: [
          { objectApiName: 'Lead', code: 'RECORD_NOT_VISIBLE', people: 1, from: ['Case'] },
        ],
      },
    });

    expect(lines).toContainEqual(
      expect.stringMatching(
        /^ {2}- Not looked for: the name of 1 Lead record the Case records point at, which could not be read \(RECORD_NOT_VISIBLE\)\./,
      ),
    );
  });

  it('says a run that did not anonymize, and verifications not run yet', () => {
    expect(
      verificationReportLines({
        graph,
        config: { anonymizePII: false } as ForgeExecutionResult['config'],
      }),
    ).toEqual([
      '',
      '## Anonymization',
      '',
      "Anonymized: no. The records hold the source's values, emails and phone numbers neutralized unless the run kept them.",
      '',
      '## Verification',
      '',
      '- Records: not verified',
    ]);
    expect(
      verificationReportLines({
        graph,
        config: { anonymizePII: true } as ForgeExecutionResult['config'],
      }).at(-1),
    ).toBe('- Values: not verified');
  });

  it('names the fields the rows it wrote carried anonymized, where the run says them', () => {
    // Its graph names those the page selected: neither those of a parent read
    // from outside it, nor the texts redacted where they stand.
    const lines = verificationReportLines({
      graph,
      config: { anonymizePII: true } as ForgeExecutionResult['config'],
      anonymizedAsWritten: [
        { objectApiName: 'Contact', fields: ['Email', 'LastName', 'Description'] },
        { objectApiName: 'Account', fields: [] },
      ],
    });
    expect(lines).toContain('| Contact | Email, LastName, Description |');
    expect(lines.some((line) => line.startsWith('| Account'))).toBe(false);
  });

  it('says nothing of a verification for a simulation, which wrote nothing', () => {
    const lines = verificationReportLines({
      graph,
      dryRun: true,
      config: { anonymizePII: true } as ForgeExecutionResult['config'],
    });
    expect(lines).not.toContain('## Verification');
  });
});
