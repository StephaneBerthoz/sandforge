import { describe, it, expect, vi } from 'vitest';
import { forgeWriteHeaders, recordWriteHeaders, type ForgeGraphNode } from '@sandforge/shared';
import { BatchWriter, emptyBatchWriteResult, type WriteNodeInput } from './BatchWriter.js';
import { IdRemapper } from '../IdRemapper.js';
import {
  RELAYED_DUPLICATE_NOTE,
  canonicalRecordId,
  toSaveOutcomes,
} from '../../../core/common/existingRecordMatch.js';
import { limitSplitting } from '../../../core/common/governorLimit.js';
import { insertAlone } from '../../../core/common/insertAlone.js';
import { notLinkedNote } from '../uniquePersonalFields.js';
import { matchedOnTheRunsOwnNote, uncheckedRuleMatchNote } from '../duplicateRuleMatch.js';
import { fictionalNumberNote } from '../fictionalNumberLink.js';
import { notSentAloneNote, ROWS_SENT_ALONE } from '../../../core/common/rowsSentAlone.js';
import { allowanceAnswerOf } from '../ruledRows.js';
import { apiBudgetCheckOf } from '../ForgeRunGate.js';
import { rehearse } from '../rehearsal/rehearse.js';
import { MATCHING_RULE, duplicateRuleOrg, type SentRow } from '../../../test/duplicateRuleOrg.js';
import type { CleanedRecord } from './RecordCleaner.js';
import type { FieldInfo, ForgeExecutorDeps, ForgeProgressEvent } from '../ForgeExecutor.js';

/*
 * A contact the target's blocking duplicate rule matches to the copy of
 * another person, a clone before having written it. The writer linked every
 * row such a rule refused naming one record: matched on its anonymized last
 * name, or on the number the contact point stage drew — which it does by
 * default —, the row went under that person's record, its children with it.
 */

const SOURCE_ID = canonicalRecordId('003Fk00000QrStU') ?? '';
const ANOTHERS = canonicalRecordId('003Fk00000AbCdE') ?? '';

function contactNode(): ForgeGraphNode {
  return {
    objectApiName: 'Contact',
    recordCount: 1,
    fieldCount: 3,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 2,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'rest',
  };
}

/**
 * The contact as the writer is handed it: `sent` as the run sends it, `read`
 * as read and cleaned, its contact points drawn.
 */
function contact(
  sent: Record<string, unknown>,
  read: Record<string, unknown>,
  more: Partial<WriteNodeInput> & { drawn?: string[]; alsoRead?: Record<string, unknown> } = {},
): WriteNodeInput {
  const { drawn, alsoRead, ...overrides } = more;
  const built: CleanedRecord = {
    source: { Id: SOURCE_ID, ...read, ...alsoRead },
    cleaned: { ...read },
    nullifiedFks: [],
    ...(drawn ? { contactPointsDrawn: drawn } : {}),
  };
  return {
    node: contactNode(),
    records: [{ ...sent }],
    cleanedRecords: [built],
    fieldInfos: [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'LastName', queryable: true, createable: true, isReference: false },
      { name: 'Phone', queryable: true, createable: true, isReference: false, type: 'phone' },
    ],
    creatableFields: new Set(['LastName', 'Phone']),
    upsertMode: 'off',
    targetOrgId: 'tgt',
    targetKeyPrefix: '003',
    remapper: new IdRemapper(),
    waitIfPaused: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    onProgress: vi.fn<(e: ForgeProgressEvent) => void>(),
    ...overrides,
  };
}

/**
 * The writer's deps on the org, writing as Forge does (`forgeWriteHeaders`),
 * or with another module's headers, which ask the rule for no field.
 */
function writingTo(
  org: ReturnType<typeof duplicateRuleOrg>,
  more: {
    headers?: Record<string, string>;
    queryRecords?: ForgeExecutorDeps['queryRecords'];
  } = {},
): Pick<ForgeExecutorDeps, 'insertRecords' | 'upsertRecords' | 'queryRecords' | 'insertAlone'> {
  const headers = more.headers ?? forgeWriteHeaders({ applyAssignmentRules: false });
  return {
    insertRecords: async (_org, object, rows) =>
      toSaveOutcomes(await org.connection.sobject(object).create(rows, { headers }), object),
    insertAlone: (_org, object, row) =>
      insertAlone(
        {
          sobject: (name) => ({
            create: (sent) => org.connection.sobject(name).create(sent, { headers }),
          }),
        },
        object,
        row,
        { applyAssignmentRules: false },
      ),
    queryRecords: more.queryRecords ?? (async () => []),
  };
}

const ANONYMIZED = { LastName: 'Twin Lane' };
const AS_READ = { LastName: 'Twin Martinez' };

/** The target's describe of a contact: its last name required, its phone not. */
const TARGET_FIELDS: FieldInfo[] = [
  { name: 'Id', queryable: true, createable: false, isReference: false, nillable: false },
  { name: 'LastName', queryable: true, createable: true, isReference: false, nillable: false },
  { name: 'Phone', queryable: true, createable: true, isReference: false, nillable: true },
];

/** The writer's deps on the org, the target describing its contacts. */
function describedBy(org: ReturnType<typeof duplicateRuleOrg>) {
  return { ...writingTo(org), describeFields: async () => TARGET_FIELDS };
}

describe('BatchWriter — a row a blocking duplicate rule matched to the record of another', () => {
  it('never links a row the rule matched on a value the run anonymized', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const input = contact(ANONYMIZED, AS_READ, { writtenByTheRun: new Set(['LastName']) });

    const result = await new BatchWriter(writingTo(org)).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
    expect(result).toMatchObject({ linkedExistingCount: 0, failureCount: 1 });
    expect(result.errorSamples[0]?.messages).toContain(
      matchedOnTheRunsOwnNote('Contact', ['LastName']),
    );
  });

  it('links a row the rule matched on values written as read', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const input = contact(AS_READ, AS_READ);

    const result = await new BatchWriter(writingTo(org)).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBe(ANOTHERS);
    expect(result).toMatchObject({ linkedExistingCount: 1, failureCount: 0 });
  });

  it('never links a row the rule matched on a phone neither record holds, and says it holds none', async () => {
    // A rule set to match blank fields names whoever has no phone either.
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS, compares: ['Phone'] });
    const input = contact(AS_READ, AS_READ, { alsoRead: { Phone: null } });

    const result = await new BatchWriter(describedBy(org)).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
    expect(result).toMatchObject({ linkedExistingCount: 0, failureCount: 1 });
    const said = result.errorSamples[0]?.messages.join(' ') ?? '';
    expect(said).toContain('matched the row on Phone, which it holds no value in');
    // Left out, the phone would be as empty: not a way out.
    expect(said).not.toContain('--exclude');
  });

  it('links a row matched on its name and on a phone neither record holds', async () => {
    const org = duplicateRuleOrg({
      blocks: true,
      twinOf: ANOTHERS,
      compares: ['LastName', 'Phone'],
    });
    const input = contact(AS_READ, AS_READ, { alsoRead: { Phone: null } });

    const result = await new BatchWriter(describedBy(org)).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBe(ANOTHERS);
    expect(result).toMatchObject({ linkedExistingCount: 1, failureCount: 0 });
  });

  it('links a row whose phone the run drew when the rule compared its name alone', async () => {
    // Refused for any field the run wrote, a second clone into a sandbox with
    // a blocking rule lost every contact that had a phone.
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const drew = { ...AS_READ, Phone: '0639981234' };
    const input = contact(drew, drew, { drawn: ['Phone'] });

    const result = await new BatchWriter(writingTo(org)).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBe(ANOTHERS);
    expect(result.linkedExistingCount).toBe(1);
  });

  it('never links one the rule matched on the phone the run drew, and names the way out', async () => {
    const org = duplicateRuleOrg({
      blocks: true,
      twinOf: ANOTHERS,
      compares: ['LastName', 'Phone'],
    });
    const drew = { ...AS_READ, Phone: '0639981234' };
    const input = contact(drew, drew, { drawn: ['Phone'] });

    const result = await new BatchWriter(writingTo(org)).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
    const note = matchedOnTheRunsOwnNote('Contact', ['Phone'], new Set(['Phone']));
    expect(result.errorSamples[0]?.messages).toContain(note);
    expect(note).toContain('--keep-contact-points');
  });

  it('links a row whose drawn phone the rule compared and found different, matched on the name as read', async () => {
    // Counted as the run's own, every row with a phone was refused, children
    // and all, under a rule that compares the name and the phone.
    const org = duplicateRuleOrg({
      blocks: true,
      twinOf: ANOTHERS,
      compares: ['LastName', 'Phone'],
      differs: ['Phone'],
    });
    const drew = { ...AS_READ, Phone: '0639981234' };
    const input = contact(drew, drew, { drawn: ['Phone'] });

    const result = await new BatchWriter(writingTo(org)).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBe(ANOTHERS);
    expect(result).toMatchObject({ linkedExistingCount: 1, failureCount: 0 });
  });

  it("weighs a drawn phone the rule's items name by the other fields they name", async () => {
    // The items do not say whether the rule needs them all or one: a name
    // written as read is what it may have matched instead.
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const itemsAre = (...fields: string[]) =>
      writingTo(org, {
        headers: recordWriteHeaders(),
        queryRecords: async () =>
          fields.map((Field) => ({ MatchingRule: { DeveloperName: MATCHING_RULE }, Field })),
      });
    const drew = { ...AS_READ, Phone: '0639981234' };
    const byNameAndPhone = contact(drew, drew, { drawn: ['Phone'] });
    const byPhone = contact(drew, drew, { drawn: ['Phone'] });

    const linked = await new BatchWriter(itemsAre('LastName', 'Phone')).writeNode(byNameAndPhone);
    const refused = await new BatchWriter(itemsAre('Phone')).writeNode(byPhone);

    expect(byNameAndPhone.remapper.get(SOURCE_ID)).toBe(ANOTHERS);
    expect(linked.linkedExistingCount).toBe(1);
    expect(byPhone.remapper.get(SOURCE_ID)).toBeUndefined();
    expect(refused.errorSamples[0]?.messages).toContain(
      matchedOnTheRunsOwnNote('Contact', ['Phone'], new Set(['Phone'])),
    );
  });

  it('never links a row the rule matched on a name the row holds no field of, the run having anonymized it', async () => {
    // Passed for a field written as read, empty in the row sent and read,
    // and the pseudonym led to the record of another person.
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS, compares: ['Name'] });
    const input = contact(ANONYMIZED, AS_READ, { writtenByTheRun: new Set(['LastName']) });

    const result = await new BatchWriter(writingTo(org)).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
    expect(result).toMatchObject({ linkedExistingCount: 0, failureCount: 1 });
    expect(result.errorSamples[0]?.messages).toContain(
      uncheckedRuleMatchNote('Contact', ['LastName']),
    );
  });

  it('reads a compound name the source holds and the row goes without as a match it cannot check', async () => {
    // A person account goes by its first and last names, its Name made of them.
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS, compares: ['Name'] });
    const describedWithName = {
      fieldInfos: [
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Name', queryable: true, createable: false, isReference: false },
        { name: 'LastName', queryable: true, createable: true, isReference: false },
      ],
    };
    const anonymized = contact(ANONYMIZED, AS_READ, {
      ...describedWithName,
      alsoRead: { Name: 'Twin Martinez' },
      writtenByTheRun: new Set(['LastName']),
    });
    const asRead = contact(AS_READ, AS_READ, {
      ...describedWithName,
      alsoRead: { Name: 'Twin Martinez' },
    });

    const refused = await new BatchWriter(writingTo(org)).writeNode(anonymized);
    const linked = await new BatchWriter(writingTo(org)).writeNode(asRead);

    expect(anonymized.remapper.get(SOURCE_ID)).toBeUndefined();
    expect(refused.errorSamples[0]?.messages).toContain(
      uncheckedRuleMatchNote('Contact', ['LastName']),
    );
    expect(asRead.remapper.get(SOURCE_ID)).toBe(ANOTHERS);
    expect(linked.linkedExistingCount).toBe(1);
  });

  it('offers to leave out a field the target lets a row go without, and the row sent without it is linked', async () => {
    const org = duplicateRuleOrg({
      blocks: true,
      twinOf: ANOTHERS,
      compares: ['LastName', 'Phone'],
    });
    const drew = { ...AS_READ, Phone: '0639981234' };
    const first = contact(drew, drew, { drawn: ['Phone'] });

    const refused = await new BatchWriter(describedBy(org)).writeNode(first);
    // The way out it names, played: the phone excluded is neither read nor sent.
    const second = contact(AS_READ, AS_READ);
    const linked = await new BatchWriter(describedBy(org)).writeNode(second);

    expect(refused.errorSamples[0]?.messages.join(' ')).toContain('(--exclude Contact.Phone)');
    expect(second.remapper.get(SOURCE_ID)).toBe(ANOTHERS);
    expect(linked).toMatchObject({ linkedExistingCount: 1, failureCount: 0 });
  });

  it('names a renamed field to leave out by its source name, and the source’s own of the target’s name', async () => {
    // The mapped field alone left out, the contact's own phone went in its place, refused again.
    const org = duplicateRuleOrg({
      blocks: true,
      twinOf: ANOTHERS,
      compares: ['LastName', 'Phone'],
    });
    const drew = { ...AS_READ, Phone: '0639981234' };
    const input = contact(drew, drew, { drawn: ['Phone'], renamed: { Mobile__c: 'Phone' } });

    const refused = await new BatchWriter(describedBy(org)).writeNode(input);

    expect(refused.errorSamples[0]?.messages.join(' ')).toContain(
      '(--exclude Contact.Mobile__c --exclude Contact.Phone)',
    );
  });

  it('never offers to leave out a last name the target requires, and the row is written once the rule is off', async () => {
    // Left out, the last name had the row refused for want of it: never linked.
    const input = contact(ANONYMIZED, AS_READ, { writtenByTheRun: new Set(['LastName']) });
    const blocking = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });

    const refused = await new BatchWriter(describedBy(blocking)).writeNode(input);
    const note = refused.errorSamples[0]?.messages.join(' ') ?? '';
    // The way out it names, played: the target's rule no longer blocks the row.
    const again = contact(ANONYMIZED, AS_READ, { writtenByTheRun: new Set(['LastName']) });
    const written = await new BatchWriter(
      describedBy(duplicateRuleOrg({ twinOf: ANOTHERS })),
    ).writeNode(again);

    expect(note).not.toContain('--exclude');
    expect(note).toContain(
      'The target requires LastName, which a row cannot go without. To have it written as a ' +
        "new record, turn the target's duplicate rule off while the run writes.",
    );
    expect(written).toMatchObject({ successCount: 1, failureCount: 0, linkedExistingCount: 0 });
    expect(again.remapper.get(SOURCE_ID)).toEqual(expect.any(String));
    expect(again.remapper.get(SOURCE_ID)).not.toBe(ANOTHERS);
  });

  it('reads the fields of the matching rule the refusal names when it lists none', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const queryRecords = vi.fn(async () => [
      { MatchingRule: { DeveloperName: MATCHING_RULE }, Field: 'LastName' },
    ]);
    const input = contact(ANONYMIZED, AS_READ, { writtenByTheRun: new Set(['LastName']) });

    const result = await new BatchWriter(
      writingTo(org, { headers: recordWriteHeaders(), queryRecords }),
    ).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
    expect(result.errorSamples[0]?.messages).toContain(
      matchedOnTheRunsOwnNote('Contact', ['LastName']),
    );
    expect(queryRecords).toHaveBeenCalledWith(
      'tgt',
      expect.stringContaining('FROM MatchingRuleItem'),
    );
  });

  it("refuses, when nothing says the rule's fields, a row the run anonymized, and says the match went unchecked", async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const failing = writingTo(org, {
      headers: recordWriteHeaders(),
      queryRecords: async () => {
        throw new Error('INVALID_TYPE: sObject type MatchingRuleItem is not supported');
      },
    });
    const anonymized = contact(ANONYMIZED, AS_READ, { writtenByTheRun: new Set(['LastName']) });
    const drew = { ...AS_READ, Phone: '0639981234' };
    const drawnAlone = contact(drew, drew, { drawn: ['Phone'] });

    const refused = await new BatchWriter(failing).writeNode(anonymized);
    const linked = await new BatchWriter(failing).writeNode(drawnAlone);

    expect(anonymized.remapper.get(SOURCE_ID)).toBeUndefined();
    expect(refused.errorSamples[0]?.messages).toContain(
      uncheckedRuleMatchNote('Contact', ['LastName']),
    );
    // A drawn number alone is no reason: the rule most likely matched the name.
    expect(drawnAlone.remapper.get(SOURCE_ID)).toBe(ANOTHERS);
    expect(linked.linkedExistingCount).toBe(1);
  });

  it('never links a row a unique index refused on the fictional phone the run drew', async () => {
    const deps = {
      insertRecords: async () => [
        {
          id: '',
          success: false,
          errors: [
            `DUPLICATE_VALUE: duplicate value found: Phone duplicates value on record with id: ${ANOTHERS}`,
          ],
        },
      ],
    };
    const drew = { LastName: 'Martinez', Phone: '0639981234' };
    const input = contact(drew, drew, { drawn: ['Phone'] });

    const result = await new BatchWriter(deps).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
    expect(result).toMatchObject({
      linkedExistingCount: 0,
      failureCount: 1,
      alreadyExistsCount: 0,
    });
    expect(result.errorSamples[0]?.messages).toContain(notLinkedNote('Phone', 'contact-point'));
  });
});

describe('BatchWriter — a phone number kept for fiction the source held already', () => {
  const NUMBER = '06 39 98 12 34';
  const JANE = { FirstName: 'Jane', LastName: 'Roe', Phone: NUMBER };

  /** A target that holds the number unique, on a contact named `name`, and counts what it is asked. */
  const holding = (name: Record<string, unknown>) => {
    const asked: string[] = [];
    return {
      asked,
      deps: {
        describeFields: async () => TARGET_FIELDS,
        queryRecords: async (_org: string, soql: string) => {
          asked.push(soql);
          return [{ Id: ANOTHERS, ...name }];
        },
        insertRecords: async (_org: string, object: string, rows: Record<string, unknown>[]) =>
          toSaveOutcomes(
            rows.map(() => ({
              success: false,
              errors: [
                {
                  statusCode: 'DUPLICATE_VALUE',
                  message: `duplicate value found: Phone duplicates value on record with id: ${ANOTHERS}`,
                  fields: [],
                },
              ],
            })),
            object,
          ),
      },
    };
  };

  it('is never what links a row to the record of another person', async () => {
    // A sandbox a run before filled holds its fictional numbers, another run
    // gave the same to someone else, and Jane went under that person.
    const { deps } = holding({ FirstName: 'John', LastName: 'Doe' });
    const input = contact(JANE, JANE);

    const result = await new BatchWriter(deps).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
    expect(result).toMatchObject({
      linkedExistingCount: 0,
      failureCount: 1,
      alreadyExistsCount: 0,
    });
    const said = result.errorSamples[0]?.messages.join(' ') ?? '';
    expect(said).toContain(fictionalNumberNote(['Phone'], 'other'));
    expect(said).toContain(
      'To have it written as a new record, give it another number in the source, or leave Phone ' +
        "out of Contact's fields (--exclude Contact.Phone).",
    );
    expect(said).not.toContain('John');
    expect(said).not.toContain('--upsert');
  });

  it('links the row to its own copy, on a second clone, for one request', async () => {
    const { deps, asked } = holding({ FirstName: 'Jane', LastName: 'Roe' });
    const input = contact(JANE, JANE);

    const result = await new BatchWriter(deps).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBe(ANOTHERS);
    expect(result).toMatchObject({ linkedExistingCount: 1, failureCount: 0 });
    expect(asked).toEqual([
      `SELECT Id, FirstName, LastName FROM Contact WHERE Id IN ('${ANOTHERS}')`,
    ]);
  });

  it('says of a second clone that anonymizes the name that nothing tells the copy of the first, and what has the row written', async () => {
    // The first clone gave Jane a name of its own; this one draws her another.
    const { deps } = holding({ FirstName: 'Mackenzie', LastName: 'Larkford' });
    const written = { ...JANE, FirstName: 'Emory', LastName: 'Brookford' };
    const input = contact(written, JANE, {
      writtenByTheRun: new Set(['FirstName', 'LastName']),
    });

    const result = await new BatchWriter(deps).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
    const said = result.errorSamples[0]?.messages.join(' ') ?? '';
    expect(said).toContain(fictionalNumberNote(['Phone'], 'replaced'));
    expect(said).toContain('To have it written as a new record, give it another number');
  });

  describe('of a run that anonymizes its field, which keeps such a number as read', () => {
    /** The fields of a contact a run that anonymizes names, its phone among them. */
    const EVERY = new Set(['FirstName', 'LastName', 'Phone']);
    const renamed = { ...JANE, FirstName: 'Emory', LastName: 'Brookford' };

    it('says that the run replaces the name, and what has the row written, never that it wrote the number', async () => {
      const { deps } = holding({ FirstName: 'Mackenzie', LastName: 'Larkford' });
      const input = contact(renamed, JANE, { writtenByTheRun: EVERY });

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
      expect(result).toMatchObject({ linkedExistingCount: 0, failureCount: 1 });
      const said = result.errorSamples[0]?.messages.join(' ') ?? '';
      expect(said).toContain(fictionalNumberNote(['Phone'], 'replaced'));
      expect(said).toContain(
        'To have it written as a new record, give it another number in the source, or leave ' +
          "Phone out of Contact's fields (--exclude Contact.Phone). If that record is the copy " +
          'an earlier clone made of it, delete what that clone created first, or match the ' +
          'records by an External ID (--upsert).',
      );
      expect(said).not.toContain('anonymizes or cuts');
    });

    it('links the row to the copy a first clone made with the name as read', async () => {
      const { deps } = holding({ FirstName: 'Jane', LastName: 'Roe' });
      const input = contact(renamed, JANE, { writtenByTheRun: EVERY });

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBe(ANOTHERS);
      expect(result).toMatchObject({ linkedExistingCount: 1, failureCount: 0 });
    });

    it('says it too when a duplicate rule matched the row on the number alone', async () => {
      const read = { LastName: 'Twin Martinez', Phone: NUMBER };
      const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS, compares: ['Phone'] });
      const deps = {
        ...describedBy(org),
        queryRecords: async () => [{ Id: ANOTHERS, FirstName: null, LastName: 'Twin Doe' }],
      };
      const input = contact({ ...read, LastName: 'Twin Lane' }, read, { writtenByTheRun: EVERY });

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
      const said = result.errorSamples[0]?.messages.join(' ') ?? '';
      expect(said).toContain(fictionalNumberNote(['Phone'], 'replaced'));
      expect(said).toContain("turn the target's duplicate rule off while the run writes");
    });

    it('still never links a row by a number the run drew, or a number it wrote over', async () => {
      const { deps, asked } = holding({ FirstName: 'Jane', LastName: 'Roe' });
      const real = { ...JANE, Phone: '+33 1 23 45 67 89' };
      const drawn = contact(JANE, JANE, { writtenByTheRun: EVERY, drawn: ['Phone'] });
      const over = contact(JANE, real, { writtenByTheRun: EVERY });

      for (const input of [drawn, over]) {
        const result = await new BatchWriter(deps).writeNode(input);
        expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
        expect(result.errorSamples[0]?.messages).toContain(notLinkedNote('Phone'));
      }
      expect(asked).toEqual([]);
    });
  });

  it('asks nothing of a row refused on another number, which is linked as before', async () => {
    const { deps, asked } = holding({ LastName: 'Doe' });
    const real = { ...JANE, Phone: '+33 1 23 45 67 89' };
    const input = contact(real, real);

    await new BatchWriter(deps).writeNode(input);

    expect(input.remapper.get(SOURCE_ID)).toBe(ANOTHERS);
    expect(asked).toEqual([]);
  });

  it('is weighed the same when a duplicate rule matched the row on it alone', async () => {
    const twin = { LastName: 'Twin Martinez', Phone: NUMBER };
    const ruled = async (name: string, compares: string[]) => {
      const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS, compares });
      const deps = {
        ...describedBy(org),
        queryRecords: async () => [{ Id: ANOTHERS, FirstName: null, LastName: name }],
      };
      const input = contact(twin, twin);
      const result = await new BatchWriter(deps).writeNode(input);
      return {
        linked: input.remapper.get(SOURCE_ID),
        said: result.errorSamples[0]?.messages.join(' '),
      };
    };

    const anothers = await ruled('Doe', ['Phone']);
    expect(anothers.linked).toBeUndefined();
    expect(anothers.said).toContain("or turn the target's duplicate rule off while the run writes");
    expect((await ruled('Twin Martinez', ['Phone'])).linked).toBe(ANOTHERS);
    // Matched on the name as well, the rule says more than the number does.
    expect((await ruled('Doe', ['LastName', 'Phone'])).linked).toBe(ANOTHERS);
  });
});

describe('BatchWriter — a unique value a trigger of the target relays the refusal of', () => {
  it.each([
    ['anonymized', ANONYMIZED, new Set(['LastName'])],
    ['wrote as read', AS_READ, undefined],
  ])(
    'never links the row to the record that holds the value the run %s',
    async (_how, sent, writtenByTheRun) => {
      const deps = {
        insertRecords: async () => [
          {
            id: '',
            success: false,
            errors: [
              'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Contact_After: execution of AfterInsert caused ' +
                'by: System.DmlException: Insert failed. First exception on row 0; first error: ' +
                'DUPLICATE_VALUE, duplicate value found: LastName duplicates value on record with ' +
                `id: ${ANOTHERS}: []`,
            ],
          },
        ],
      };
      const input = contact(sent, AS_READ, { writtenByTheRun });

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
      // Nor is the row in the target: what hangs from it has lost its parent.
      expect(result).toMatchObject({
        linkedExistingCount: 0,
        failureCount: 1,
        alreadyExistsCount: 0,
        unidentifiedExistingCount: 0,
      });
      expect(result.errorSamples[0]?.messages).toContain(RELAYED_DUPLICATE_NOTE);
    },
  );
});

/** Rows of contacts written as read, one a last name. */
function contacts(lastNames: readonly string[]): WriteNodeInput {
  const one = contact(AS_READ, AS_READ);
  const rows = lastNames.map((LastName, i) => ({
    row: { LastName },
    id: canonicalRecordId(`003Fk${String(i).padStart(10, '0')}`) ?? '',
  }));
  return {
    ...one,
    records: rows.map(({ row }) => ({ ...row })),
    cleanedRecords: rows.map(({ row, id }) => ({
      source: { Id: id, ...row },
      cleaned: { ...row },
      nullifiedFks: [],
    })),
  };
}

/** The rehearsal of the same contacts in the org, its call rolled back as the platform does. */
function rehearsed(org: ReturnType<typeof duplicateRuleOrg>, lastNames: readonly string[]) {
  return rehearse({
    prepare: async (writer) => {
      await writer.insertRecords(
        'tgt',
        'Contact',
        lastNames.map((LastName) => ({ LastName })),
      );
    },
    keyPrefixOf: async () => '003',
    apiPath: '/services/data/v66.0',
    writeHeaders: forgeWriteHeaders({ applyAssignmentRules: false }),
    confirm: async () => {},
    composite: async ({ compositeRequest: [rows] }) => {
      const { records } = rows.body as { records: SentRow[] };
      const answers = await org.connection
        .sobject('Contact')
        .create(records, { headers: forgeWriteHeaders({ applyAssignmentRules: false }) });
      const halted = [{ errorCode: 'PROCESSING_HALTED', message: 'halted' }];
      return {
        compositeResponse: [
          { body: answers, httpStatusCode: 200, referenceId: rows.referenceId },
          { body: halted, httpStatusCode: 400 },
        ],
      };
    },
  });
}

describe('BatchWriter — a row a duplicate rule refused in a call of several records', () => {
  it.each([ROWS_SENT_ALONE, 1000])(
    'links and refuses as many of %i rows as their rehearsal says, whose gap blocks once some are refused',
    async (count) => {
      // Rehearsed, 1,000 contacts were a warning that said the run may link
      // each, and the run refused 800 with what hangs from them.
      const twins = Array.from({ length: count }, (_, i) => `Twin ${i}`);
      const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });

      const { gaps } = await rehearsed(org, twins);
      const result = await new BatchWriter(writingTo(org)).writeNode(contacts(twins));

      const refused = count - ROWS_SENT_ALONE;
      expect(result).toMatchObject({ linkedExistingCount: ROWS_SENT_ALONE, failureCount: refused });
      expect(gaps).toHaveLength(1);
      expect(gaps[0].severity).toBe(refused > 0 ? 'blocking' : 'warning');
      expect(gaps[0].detail).toMatchObject({ rowsOfTheRun: count, linkedIfMatchedAsRead: true });
      expect(gaps[0].detail?.['sentAgainAlone']).toBe(
        refused > 0 ? result.linkedExistingCount : undefined,
      );
      expect(gaps[0].detail?.['leftRefused']).toBe(refused > 0 ? result.failureCount : undefined);
    },
  );

  it('sends it again on its own, once, and links it to the record the answer then names', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const input = contacts(['Doe', 'Twin Martinez', 'Roe']);
    const twin = String(input.cleanedRecords[1].source['Id']);

    const result = await new BatchWriter(writingTo(org)).writeNode(input);

    expect(result).toMatchObject({ successCount: 2, linkedExistingCount: 1, failureCount: 0 });
    expect(input.remapper.get(twin)).toBe(ANOTHERS);
    // Linked, never counted created: a removal of the run leaves the record.
    expect(input.remapper.wasCreated(twin)).toBe(false);
    expect(org.rest.map(({ rows, alone }) => [rows.length, alone])).toEqual([
      [3, undefined],
      [1, true],
    ]);
  });

  it('writes the row as a new record when the rule no longer refuses it', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const deps = writingTo(org);
    const input = contacts(['Twin Martinez']);

    const result = await new BatchWriter({
      ...deps,
      insertAlone: async () => ({ id: ANOTHERS, success: true, errors: [] }),
    }).writeNode(input);

    expect(result).toMatchObject({ successCount: 1, linkedExistingCount: 0, failureCount: 0 });
    expect(input.remapper.wasCreated(String(input.cleanedRecords[0].source['Id']))).toBe(true);
  });

  it('leaves it refused, sent once, for a writer that sends no record on its own', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });

    const result = await new BatchWriter({ ...writingTo(org), insertAlone: undefined }).writeNode(
      contacts(['Twin Martinez']),
    );

    expect(result).toMatchObject({ failureCount: 1, unidentifiedExistingCount: 1 });
    expect(org.rest).toHaveLength(1);
  });

  it('sends no more rows of an object on their own than the run may, whatever its pages, and says it', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const writer = new BatchWriter(writingTo(org));
    const twins = (from: number, count: number): string[] =>
      Array.from({ length: count }, (_, i) => `Twin ${from + i}`);

    const first = await writer.writeNode(contacts(twins(0, ROWS_SENT_ALONE - 1)));
    const second = await writer.writeNode(contacts(twins(ROWS_SENT_ALONE, 3)));

    expect(first).toMatchObject({ linkedExistingCount: ROWS_SENT_ALONE - 1, failureCount: 0 });
    expect(second).toMatchObject({
      linkedExistingCount: 1,
      failureCount: 2,
      unidentifiedExistingCount: 2,
    });
    expect(second.errorSamples[0]?.messages).toContain(notSentAloneNote('rows'));
    expect(org.rest.filter(({ alone }) => alone)).toHaveLength(ROWS_SENT_ALONE);
  });

  it('sends none past the requests the target has left the run, and says so', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const writer = new BatchWriter(writingTo(org), undefined, undefined, limitSplitting(1));

    const result = await writer.writeNode(contacts(['Twin A', 'Twin B']));

    expect(result).toMatchObject({ linkedExistingCount: 1, failureCount: 1 });
    expect(result.errorSamples[0]?.messages).toContain(notSentAloneNote({ allowed: 1 }));
  });

  it.each([
    { remaining: 300, counted: 300, linked: 200 },
    { remaining: 500, counted: 300, linked: 200 },
    // Not enough for them all: the estimate leaves them out, and half of what
    // is left past the run pays for as many as it can.
    { remaining: 200, counted: 100, linked: 50 },
  ])(
    'sends every row its gate counted, with $remaining requests left',
    async ({ remaining, counted, linked }) => {
      const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
      const api = apiBudgetCheckOf(
        { run: 100, duplicates: ROWS_SENT_ALONE },
        { max: 15_000, remaining },
      );
      const answer = allowanceAnswerOf(api);
      const splitting = limitSplitting(answer.splitAllowance);
      const writer = new BatchWriter(writingTo(org), undefined, undefined, splitting);
      writer.ruledRows.keep(answer.ruledRows ?? 0);

      const twins = Array.from({ length: ROWS_SENT_ALONE }, (_, i) => `Twin ${i}`);
      const result = await writer.writeNode(contacts(twins));

      expect(api.estimate).toBe(counted);
      expect(result).toMatchObject({
        linkedExistingCount: linked,
        failureCount: ROWS_SENT_ALONE - linked,
      });
      // Theirs, not taken from what the run may send for a Salesforce limit.
      expect(splitting.allowance.spent).toBe(counted === 300 ? 0 : linked);
    },
  );

  it('leaves the rows not sent the failures the target made them when a call throws', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const over = Object.assign(new Error('TotalRequests Limit exceeded.'), {
      errorCode: 'REQUEST_LIMIT_EXCEEDED',
      data: { errorCode: 'REQUEST_LIMIT_EXCEEDED', message: 'TotalRequests Limit exceeded.' },
    });
    const alone = vi.fn(async () => {
      throw over;
    });

    const result = await new BatchWriter({ ...writingTo(org), insertAlone: alone }).writeNode(
      contacts(['Doe', 'Twin A', 'Twin B']),
    );

    expect(alone).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ successCount: 1, failureCount: 2, linkedExistingCount: 0 });
    expect(result.errorSamples[0]?.messages.join(' ')).toContain('Not sent again on its own: ');
    expect(result.mayHaveBeenWritten).toBeUndefined();
  });

  it('counts the one row a lost answer may have written, and sends it no more', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const input = contacts(['Twin A', 'Twin B']);
    const alone = vi.fn(async () => {
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    });

    const result = await new BatchWriter({ ...writingTo(org), insertAlone: alone }).writeNode(
      input,
    );

    expect(alone).toHaveBeenCalledTimes(1);
    expect(result.failureCount).toBe(2);
    expect(result.mayHaveBeenWritten).toEqual([input.cleanedRecords[0].source['Id']]);
  });

  it('sends none once the run is cancelled, each left the failure the target made it', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const input = contacts(['Twin A', 'Twin B']);
    const tally = emptyBatchWriteResult();
    // Let through to the node's one call, stopped before the row goes again.
    const waitIfPaused = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('aborted by user request'));

    await expect(
      new BatchWriter(writingTo(org)).writeNode({ ...input, waitIfPaused }, tally),
    ).rejects.toThrow('aborted');

    expect(org.rest.filter(({ alone }) => alone)).toHaveLength(0);
    expect(tally).toMatchObject({ failureCount: 2, unidentifiedExistingCount: 2 });
  });

  it('never sends one upserted by its external id, which may be another record of the target', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: ANOTHERS });
    const input = contacts(['Twin Martinez']);
    input.records[0]['Ext__c'] = 'E-1';
    input.cleanedRecords[0].cleaned['Ext__c'] = 'E-1';
    const headers = forgeWriteHeaders({ applyAssignmentRules: false });

    const result = await new BatchWriter({
      ...writingTo(org),
      upsertRecords: async (_org, object, key, rows) =>
        toSaveOutcomes(await org.connection.sobject(object).upsert(rows, key, { headers }), object),
    }).writeNode({
      ...input,
      upsertMode: 'auto',
      fieldInfos: [
        ...input.fieldInfos,
        {
          name: 'Ext__c',
          queryable: true,
          createable: true,
          isReference: false,
          externalId: true,
          unique: true,
          type: 'string',
        },
      ],
      creatableFields: new Set([...input.creatableFields, 'Ext__c']),
    });

    expect(result.failureCount).toBe(1);
    expect(org.rest.filter(({ alone }) => alone)).toHaveLength(0);
  });
});
