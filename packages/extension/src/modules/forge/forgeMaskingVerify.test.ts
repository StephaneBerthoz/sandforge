import { describe, it, expect } from 'vitest';

import { FIELDS_NOT_RECORDED, type ForgeGraph, type ForgeGraphNode } from '@sandforge/shared';

import { realDescribe } from '../../test/realDescribes.js';
import { fieldsNoNodeNamed } from './fieldsNoNodeNamed.js';
import { ForgeAnonymizer } from './ForgeAnonymizer.js';
import {
  anonymizedFieldsOfGraph,
  anonymizedOfRun,
  cloneMaskingAuditDetails,
  objectsNoNodeKnows,
  verifyCloneMasking,
  type CloneOrg,
  type CloneToVerify,
} from './forgeMaskingVerify.js';

/** Fields of Contact as a describe gives them. */
const CONTACT_FIELDS = [
  { name: 'Id', type: 'id' },
  { name: 'FirstName', type: 'string' },
  { name: 'LastName', type: 'string' },
  { name: 'Email', type: 'email' },
  { name: 'Phone', type: 'phone' },
  { name: 'Title', type: 'string' },
  { name: 'Description', type: 'textarea' },
  { name: 'LastModifiedDate', type: 'datetime' },
];

const SOURCE_1 = '003S00000000001AAA';
const SOURCE_2 = '003S00000000002AAA';
const TARGET_1 = '003T00000000001AAA';
const TARGET_2 = '003T00000000002AAA';

/** Before the run began: a source record last modified then has not changed since. */
const BEFORE_RUN = '2026-12-01T09:00:00.000Z';
const RUN_STARTED = new Date('2026-12-01T10:00:00.000Z');

/** The two source contacts, as the source holds them. */
function sourceRows(): Record<string, Record<string, unknown>> {
  return {
    [SOURCE_1]: {
      Id: SOURCE_1,
      FirstName: 'Jeanne',
      LastName: 'Martinez',
      Email: 'jeanne.martinez@corp-sample.test.org',
      Phone: '+33 1 23 45 67 89',
      Title: 'Buyer',
      Description: 'Met at the fair.',
      LastModifiedDate: BEFORE_RUN,
    },
    [SOURCE_2]: {
      Id: SOURCE_2,
      FirstName: 'Paul',
      LastName: 'Okafor',
      Email: 'paul.okafor@corp-sample.example',
      Phone: '(415) 555-0199',
      Title: 'Manager',
      Description: null,
      LastModifiedDate: BEFORE_RUN,
    },
  };
}

/** Their copies as an anonymized clone wrote them. */
function targetRows(): Record<string, Record<string, unknown>> {
  return {
    [TARGET_1]: {
      Id: TARGET_1,
      FirstName: 'Avery',
      LastName: 'Lane',
      Email: 'avery.lane@example.invalid',
      Phone: '+33 6 39 98 12 34',
      Title: 'Analyst',
      Description: 'Met at the fair.',
    },
    [TARGET_2]: {
      Id: TARGET_2,
      FirstName: 'Robin',
      LastName: 'Hale',
      Email: 'robin.hale@example.invalid',
      Phone: '(063) 998-4321',
      Title: null,
      Description: null,
    },
  };
}

/** What keeps a read through the recycle bin to the live rows. */
const LIVE = ' AND IsDeleted = false';

/** The read of the people tied to records of an account, of a case, of a task or of an email. */
const TIED_PEOPLE =
  /^SELECT .+ FROM (?:Contact|AccountContactRelation|CaseContactRole|TaskRelation|EmailMessageRelation) WHERE (?:AccountId|CasesId|TaskId|EmailMessageId) IN \(.+\) ORDER BY Id LIMIT 2000$/;

/** An org holding `rows`, read by Id, every query noted. */
function orgOf(
  rows: Record<string, Record<string, unknown>>,
  options: { fields?: typeof CONTACT_FIELDS; refuse?: Error } = {},
): CloneOrg & { soql: string[]; describes: number } {
  const org = {
    soql: [] as string[],
    describes: 0,
    describe: async (object: string) => {
      org.describes += 1;
      return { name: object, fields: options.fields ?? CONTACT_FIELDS };
    },
    // A plain query leaves out the activities the org archived, and the
    // recycle bin, which `queryAll` answers both of.
    query: (statement: string) =>
      answer(statement, (row) => row.IsArchived !== true && row.IsDeleted !== true),
    queryAll: (statement: string) =>
      answer(statement, (row) => !statement.endsWith(LIVE) || row.IsDeleted !== true),
  };
  /** The rows of `seen` a read by Id names. */
  async function answer(
    statement: string,
    seen: (row: Record<string, unknown>) => boolean,
  ): Promise<{ totalSize: number; records: unknown[] }> {
    org.soql.push(statement);
    if (options.refuse) throw options.refuse;
    const read = /^SELECT (.+) FROM (\w+) WHERE Id IN \((.+?)\)(?: AND IsDeleted = false)?$/.exec(
      statement,
    );
    // These orgs hold no contact tied to a record.
    if (!read && TIED_PEOPLE.test(statement)) return { totalSize: 0, records: [] };
    if (!read) throw new Error(`Not a read by Id: ${statement}`);
    const columns = read[1]!.split(', ');
    const ids = [...read[3]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    const records = ids.flatMap((id) => {
      const row = rows[id];
      if (!row || !seen(row)) return [];
      return [
        {
          attributes: { type: read[2] },
          ...Object.fromEntries(columns.map((c) => [c, row[c] ?? null])),
        },
      ];
    });
    return { totalSize: records.length, records };
  }
  return org;
}

/** A clone of the two contacts, Contact's personal fields anonymized. */
function cloneOf(change: Partial<CloneToVerify> = {}): CloneToVerify {
  return {
    runId: 'forge-run-1',
    records: [{ objectApiName: 'Contact', ids: [TARGET_1, TARGET_2] }],
    remapTable: { [SOURCE_1]: TARGET_1, [SOURCE_2]: TARGET_2 },
    anonymized: { Contact: ['FirstName', 'LastName', 'Email', 'Phone', 'Title'] },
    mode: 'standard',
    contactPointsNeutralized: true,
    startedAt: RUN_STARTED,
    ...change,
  };
}

const OPTIONS = {
  verificationId: 'v-1',
  target: { name: 'UAT', type: 'Sandbox' },
  source: { name: 'Production copy', type: 'Sandbox' },
};

describe('verifyCloneMasking', () => {
  it('verifies an anonymized clone to no value left, each copy set against its source record', async () => {
    const source = orgOf(sourceRows());
    const target = orgOf(targetRows());

    const verified = await verifyCloneMasking({ source, target }, cloneOf(), OPTIONS);

    expect(verified.verdict).toBe('clean');
    expect(verified.from).toBe('clone');
    expect(verified.backupId).toBe('forge-run-1');
    expect(verified.org).toEqual({ name: 'UAT', type: 'Sandbox' });
    expect(verified.source).toEqual({ name: 'Production copy', type: 'Sandbox' });
    expect(verified.anonymizationMode).toBe('standard');
    expect(verified.history).toBeNull();
    expect(verified.objects[0]).toMatchObject({
      objectApiName: 'Contact',
      kept: 2,
      verified: 2,
      gone: 0,
      notRead: 0,
    });
    expect(verified.objects[0]!.fields.map((f) => [f.fieldApiName, f.compared, f.left])).toEqual([
      ['FirstName', 2, 0],
      ['LastName', 2, 0],
      ['Email', 2, 0],
      ['Phone', 2, 0],
      ['Title', 2, 0],
    ]);
    // Each org read by the source ids and the target ids alone.
    expect(source.soql.join('\n')).toContain(SOURCE_1);
    expect(source.soql.join('\n')).not.toContain(TARGET_1);
    expect(target.soql.join('\n')).toContain(TARGET_1);
    expect(target.soql.join('\n')).not.toContain(SOURCE_1);
    // A describe and a read of each org.
    expect(verified.reads.requests).toBe(4);
    expect(verified.totals).toMatchObject({ kept: 2, verified: 2, valuesLeft: 0, reachable: 0 });
  });

  it('names a value of the source left in a copy, with the Id of the copy that holds it', async () => {
    const rows = targetRows();
    rows[TARGET_2]!.Title = 'Manager';

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(rows) },
      cloneOf(),
      OPTIONS,
    );

    const title = verified.objects[0]!.fields.find((f) => f.fieldApiName === 'Title');
    expect(title).toMatchObject({ left: 1, leftIds: [TARGET_2] });
    expect(verified.verdict).toBe('left');
  });

  it('finds an address of the source in a text field the run copied as it was', async () => {
    const rows = targetRows();
    rows[TARGET_1]!.Description = 'Write to jeanne.martinez@corp-sample.test.org first.';

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(rows) },
      cloneOf(),
      OPTIONS,
    );

    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'email', records: 1, ids: [TARGET_1] },
    ]);
    expect(verified.verdict).toBe('left');
  });

  it('stays clean over an encrypted field it reads masked that no copy holds a value in, and names one that a copy does', async () => {
    const fields = [...CONTACT_FIELDS, { name: 'Secret__c', type: 'encryptedstring' }];
    const verified = async (secret: string | null, change: Partial<CloneToVerify> = {}) => {
      const from = sourceRows();
      from[SOURCE_1]!.LastName = 'Ruiz';
      const rows = targetRows();
      rows[TARGET_1]!.Secret__c = secret;
      const target = orgOf(rows, { fields });
      return verifyCloneMasking({ source: orgOf(from), target }, cloneOf(change), OPTIONS);
    };

    // What the source shows masked is left empty in each copy: nothing to look for.
    const empty = await verified(null);
    expect(empty.objects[0]).not.toHaveProperty('textsNotRead');
    expect(empty.verdict).toBe('clean');

    // The four characters a mask shows are no word of a text, a last name of four letters among them.
    for (const mode of ['standard', 'everything'] as const) {
      const filled = await verified('******Ruiz', { mode });
      expect(filled.objects[0]!.textsNotRead, mode).toEqual(['Secret__c']);
      expect(filled.objects[0]!.elsewhere, mode).toEqual([]);
      expect(filled.verdict, mode).toBe('incomplete');
    }
  });

  it('counts a copy whose source changed since the run apart, compared all the same', async () => {
    const rows = sourceRows();
    rows[SOURCE_1]!.LastModifiedDate = '2026-12-02T08:00:00.000Z';

    const verified = await verifyCloneMasking(
      { source: orgOf(rows), target: orgOf(targetRows()) },
      cloneOf(),
      OPTIONS,
    );

    expect(verified.objects[0]).toMatchObject({ verified: 2, changedInSource: 1 });
    expect(verified.totals.changedInSource).toBe(1);
    expect(verified.verdict).toBe('incomplete');
  });

  it('reads the tasks either org archived since the run, which it counted gone, and leaves out a deleted one', async () => {
    const fields = [
      { name: 'Id', type: 'id' },
      { name: 'Description', type: 'textarea' },
      { name: 'LastModifiedDate', type: 'datetime' },
    ];
    const taskOf = (id: string, text: string, state: Record<string, boolean> = {}) => ({
      [id]: { Id: id, Description: text, LastModifiedDate: BEFORE_RUN, ...state },
    });
    const ids = [1, 2, 3].map((n) => ({
      source: `00TS0000000000${n}AAA`,
      target: `00TT0000000000${n}AAA`,
    }));
    const source = orgOf(
      {
        ...taskOf(ids[0]!.source, 'Call Jeanne back', { IsArchived: true }),
        ...taskOf(ids[1]!.source, 'Call Paul back', { IsArchived: true }),
        ...taskOf(ids[2]!.source, 'Send the quote'),
      },
      { fields },
    );
    const target = orgOf(
      {
        ...taskOf(ids[0]!.target, 'Made up', { IsArchived: true }),
        ...taskOf(ids[1]!.target, 'Call Paul back', { IsArchived: true }),
        ...taskOf(ids[2]!.target, 'Made up', { IsDeleted: true }),
      },
      { fields },
    );

    const verified = await verifyCloneMasking(
      { source, target },
      cloneOf({
        records: [{ objectApiName: 'Task', ids: ids.map((pair) => pair.target) }],
        remapTable: Object.fromEntries(ids.map((pair) => [pair.source, pair.target])),
        anonymized: { Task: ['Description'] },
      }),
      OPTIONS,
    );

    expect(verified.totals).toMatchObject({ kept: 3, verified: 2, gone: 1, valuesLeft: 1 });
    // Counted gone, a value left in an archived copy was said nowhere.
    expect(verified.verdict).toBe('left');
    expect(verified.objects[0]!.fields).toEqual([
      expect.objectContaining({ fieldApiName: 'Description', compared: 2, left: 1 }),
    ]);
  });

  it('counts a copy the source no longer gives back apart from the records not read', async () => {
    const rows = sourceRows();
    delete rows[SOURCE_2];

    const verified = await verifyCloneMasking(
      { source: orgOf(rows), target: orgOf(targetRows()) },
      cloneOf(),
      OPTIONS,
    );

    expect(verified.objects[0]).toMatchObject({ kept: 2, verified: 1, notRead: 0, sourceGone: 1 });
    expect(verified.totals).toMatchObject({ notRead: 0, sourceGone: 1 });
    expect(verified.verdict).toBe('incomplete');
  });

  it('names an address or a number of a copy that still reaches someone, with its records', async () => {
    const rows = targetRows();
    rows[TARGET_1]!.Email = 'someone@mail.corp-sample.org';
    rows[TARGET_2]!.Phone = '+1 415 820 1234';

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(rows) },
      cloneOf(),
      OPTIONS,
    );

    expect(verified.objects[0]!.reachable).toEqual([
      { fieldApiName: 'Email', as: 'email', records: 1, ids: [TARGET_1] },
      { fieldApiName: 'Phone', as: 'phone', records: 1, ids: [TARGET_2] },
    ]);
    expect(verified.totals.reachable).toBe(2);
    expect(verified.verdict).toBe('left');
  });

  it('names a number of a copy typed in the digits of another script, which reaches someone too', async () => {
    const rows = targetRows();
    rows[TARGET_2]!.Phone = '٠٥٠ ١٢٣ ٤٥٦٧';

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(rows) },
      cloneOf(),
      OPTIONS,
    );

    expect(verified.objects[0]!.reachable).toEqual([
      { fieldApiName: 'Phone', as: 'phone', records: 1, ids: [TARGET_2] },
    ]);
    expect(verified.verdict).toBe('left');
  });

  it('counts no contact point nobody holds, however it is written, nor a phone field with no number', async () => {
    const rows = targetRows();
    rows[TARGET_1]!.Email = 'avery.lane@example.com';
    rows[TARGET_1]!.Phone = 'ask reception';
    rows[TARGET_2]!.Email = 'robin.hale@corp-sample.test';
    rows[TARGET_2]!.Phone = '(415) 555-0123';

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(rows) },
      cloneOf(),
      OPTIONS,
    );

    expect(verified.objects[0]!.reachable ?? []).toEqual([]);
    expect(verified.totals.reachable).toBe(0);
  });

  it('leaves a contact point the run kept as read uncounted, when it anonymized none of it', async () => {
    const rows = targetRows();
    rows[TARGET_1]!.Email = 'someone@mail.corp-sample.org';

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(rows) },
      cloneOf({
        anonymized: { Contact: ['FirstName', 'LastName'] },
        contactPointsNeutralized: false,
      }),
      OPTIONS,
    );

    expect(verified.objects[0]!.reachable ?? []).toEqual([]);
    expect(verified.verdict).toBe('clean');
  });

  it('names an anonymized field the source no longer shows, and leaves it uncompared', async () => {
    const hidden = CONTACT_FIELDS.filter((f) => f.name !== 'Title');

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows(), { fields: hidden }), target: orgOf(targetRows()) },
      cloneOf(),
      OPTIONS,
    );

    expect(verified.objects[0]!.fieldsUnseen).toEqual(['Title']);
    expect(verified.objects[0]!.fields.map((f) => f.fieldApiName)).not.toContain('Title');
    expect(verified.verdict).toBe('incomplete');
  });

  /** The target, which shows no first name, no address and no title of a contact. */
  const without = CONTACT_FIELDS.filter((f) => !['FirstName', 'Email', 'Title'].includes(f.name));

  it('concludes when the target does not show fields the run could write to no copy, and names them apart', async () => {
    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(targetRows(), { fields: without }) },
      cloneOf({ notInTarget: { Contact: ['FirstName', 'Email', 'Title'] } }),
      OPTIONS,
    );

    expect(verified.objects[0]).toMatchObject({
      verified: 2,
      fieldsNotWritten: ['FirstName', 'Email', 'Title'],
    });
    expect(verified.objects[0]).not.toHaveProperty('fieldsUnseen');
    expect(verified.objects[0]!.fields.map((f) => f.fieldApiName)).toEqual(['LastName', 'Phone']);
    // Nor are they among the fields the attestation says were anonymized.
    expect(verified.rules.map((r) => r.fieldApiName)).toEqual(['LastName', 'Phone']);
    expect(verified.verdict).toBe('clean');
  });

  it('leaves uncompared a field the run wrote that the target shows no longer', async () => {
    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(targetRows(), { fields: without }) },
      cloneOf({ notInTarget: { Contact: ['FirstName', 'Title'] } }),
      OPTIONS,
    );

    expect(verified.objects[0]).toMatchObject({
      fieldsUnseen: ['Email'],
      fieldsNotWritten: ['FirstName', 'Title'],
    });
    expect(verified.verdict).toBe('incomplete');
  });

  it('finds in the texts of a copy the address and the name of its source the target has no field for', async () => {
    const rows = targetRows();
    rows[TARGET_1]!.Description = 'Write to jeanne.martinez@corp-sample.test.org.';
    rows[TARGET_2]!.Description = 'Paul Okafor called.';

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(rows, { fields: without }) },
      cloneOf({ notInTarget: { Contact: ['FirstName', 'Email', 'Title'] } }),
      OPTIONS,
    );

    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'email', records: 1, ids: [TARGET_1] },
      { fieldApiName: 'Description', as: 'name', records: 1, ids: [TARGET_2] },
    ]);
    expect(verified.verdict).toBe('left');
  });

  it('compares a field the target did not show as the run wrote, and shows now', async () => {
    const rows = targetRows();
    rows[TARGET_1]!.Title = 'Buyer';

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(rows) },
      cloneOf({ notInTarget: { Contact: ['Title'] } }),
      OPTIONS,
    );

    expect(verified.objects[0]!.fields.find((f) => f.fieldApiName === 'Title')?.left).toBe(1);
    expect(verified.objects[0]).not.toHaveProperty('fieldsNotWritten');
  });

  it('counts the copies of an object whose source refused its read as not read, under its code', async () => {
    const refused = Object.assign(new Error('INVALID_TYPE: sObject type is not supported'), {
      errorCode: 'INVALID_TYPE',
    });

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows(), { refuse: refused }), target: orgOf(targetRows()) },
      cloneOf(),
      OPTIONS,
    );

    expect(verified.objects[0]).toMatchObject({
      verified: 0,
      notRead: 2,
      notReadCode: 'INVALID_TYPE',
    });
    expect(verified.verdict).toBe('incomplete');
  });

  it('counts a long text the mode everything redacted where it stands as its rule writes it', async () => {
    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(targetRows()) },
      cloneOf({
        mode: 'everything',
        anonymized: { Contact: ['FirstName', 'LastName', 'Email', 'Description'] },
      }),
      OPTIONS,
    );

    const description = verified.objects[0]!.fields.find((f) => f.fieldApiName === 'Description');
    expect(description).toMatchObject({ method: 'redact', left: 0, asItsRuleWrites: 1 });
    expect(verified.anonymizationMode).toBe('everything');
    expect(verified.verdict).toBe('clean');
  });

  it('counts a state the mode everything emptied, of an address an admin added or its compound names, by that rule', async () => {
    const parts = { Home__State__s: 'Bretagne', DropRegionState: 'Bretagne' };
    const fields = [
      ...CONTACT_FIELDS,
      { name: 'Home__State__s', type: 'string', compoundFieldName: 'Home__c' },
      { name: 'DropRegionState', type: 'string', compoundFieldName: 'DropAddress' },
    ];
    const source = sourceRows();
    Object.assign(source[SOURCE_1]!, parts);
    const target = targetRows();
    Object.assign(target[TARGET_1]!, { Home__State__s: null, DropRegionState: null });

    const verified = await verifyCloneMasking(
      { source: orgOf(source, { fields }), target: orgOf(target, { fields }) },
      cloneOf({ mode: 'everything', anonymized: { Contact: Object.keys(parts) } }),
      OPTIONS,
    );

    for (const name of Object.keys(parts)) {
      expect(verified.objects[0]!.fields.find((f) => f.fieldApiName === name)).toMatchObject({
        method: 'nullify',
        left: 0,
      });
    }
  });

  it('counts a phone field holding no number as its rule writes it, a number left as left', async () => {
    const source = sourceRows();
    source[SOURCE_1]!.Phone = 'ask reception';
    const target = targetRows();
    target[TARGET_1]!.Phone = 'ask reception';
    target[TARGET_2]!.Phone = '(415) 555-0199';

    const verified = await verifyCloneMasking(
      { source: orgOf(source), target: orgOf(target) },
      cloneOf(),
      OPTIONS,
    );

    const phone = verified.objects[0]!.fields.find((f) => f.fieldApiName === 'Phone');
    expect(phone).toMatchObject({ compared: 2, left: 1, asItsRuleWrites: 1, leftIds: [TARGET_2] });
  });

  it('counts as left the words a phone field of a copy still holds, in the mode everything, which copies none', async () => {
    const fields = [
      ...CONTACT_FIELDS,
      { name: 'Fax', type: 'phone' },
      { name: 'AssistantPhone', type: 'phone' },
      { name: 'Tel__c', type: 'string' },
      { name: 'Tel_Bis__c', type: 'string' },
    ];
    const source = sourceRows();
    Object.assign(source[SOURCE_1]!, {
      Phone: 'voir Mme Brulgant',
      Fax: '+33 6 39 98 92 05',
      AssistantPhone: '06 39 98 92 06 Brulgant',
      Tel__c: 'Brulgant',
      Tel_Bis__c: '0612345678 (Brulgant)',
    });
    source[SOURCE_2]!.Tel_Bis__c = '0612345678 (Brulgant)';
    const target = targetRows();
    // As a clone of an earlier version left them.
    Object.assign(target[TARGET_1]!, {
      Phone: 'voir Mme Brulgant',
      Fax: '+33 6 39 98 92 05',
      AssistantPhone: '06 39 98 92 06 Brulgant',
      Tel__c: 'Brulgant',
      // The number made fictional, the word beside it left.
      Tel_Bis__c: '0639981234 (Brulgant)',
    });
    target[TARGET_2]!.Tel_Bis__c = '0639981234';

    const verified = await verifyCloneMasking(
      { source: orgOf(source, { fields }), target: orgOf(target, { fields }) },
      cloneOf({
        mode: 'everything',
        anonymized: {
          Contact: ['LastName', 'Phone', 'Fax', 'AssistantPhone', 'Tel__c', 'Tel_Bis__c'],
        },
      }),
      OPTIONS,
    );

    const found = (name: string) =>
      verified.objects[0]!.fields.find((f) => f.fieldApiName === name)!;
    for (const name of ['Phone', 'AssistantPhone', 'Tel__c', 'Tel_Bis__c']) {
      expect(found(name), name).toMatchObject({ left: 1, leftIds: [TARGET_1] });
      expect(found(name), name).not.toHaveProperty('alreadyFictional');
    }
    expect(found('Fax')).toMatchObject({ left: 0, alreadyFictional: 1 });
    expect(verified.verdict).toBe('left');
  });

  it('counts as left a mobile held as a number that a copy holds as its source does, and none kept for fiction', async () => {
    const number = { precision: 18, scale: 0 };
    const fields = [
      ...CONTACT_FIELDS,
      { name: 'Mobile__c', type: 'double', ...number },
      { name: 'Portable__c', type: 'double', ...number },
      { name: 'NIR__c', type: 'double', ...number },
      { name: 'Mobile_Usage__c', type: 'double', ...number },
    ];
    const source = sourceRows();
    const target = targetRows();
    const held = { Portable__c: 33_639_981_234, NIR__c: 185_077_512_345_678, Mobile_Usage__c: 12 };
    Object.assign(source[SOURCE_1]!, { ...held, Mobile__c: 33_612_345_678 });
    // The second's social security number is a 0, nobody's: the run leaves it.
    Object.assign(source[SOURCE_2]!, {
      Mobile__c: 33_698_765_432,
      Portable__c: 639_981_234,
      NIR__c: 0,
    });
    // The first as a version before 1.96.0 copied it, the second made up.
    Object.assign(target[TARGET_1]!, { ...held, Mobile__c: 33_612_345_678 });
    Object.assign(target[TARGET_2]!, {
      Mobile__c: 33_639_984_321,
      Portable__c: 639_981_234,
      NIR__c: 0,
    });
    const graph = {
      nodes: [
        {
          objectApiName: 'Contact',
          included: true,
          fieldCount: fields.length,
          piiFields: ['LastName'],
          anonymizeFields: ['LastName'],
        } as unknown as ForgeGraphNode,
      ],
      edges: [],
      totalRecords: 2,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };

    const verified = await verifyCloneMasking(
      { source: orgOf(source, { fields }), target: orgOf(target, { fields }) },
      cloneOf({
        mode: 'everything',
        anonymized: { Contact: ['LastName'] },
        notNamed: fieldsNoNodeNamed({ ...graph, leftAsChosen: true }, 'everything'),
      }),
      OPTIONS,
    );

    const found = (name: string) =>
      verified.objects[0]!.fields.find((field) => field.fieldApiName === name);
    expect(found('Mobile__c')).toMatchObject({ compared: 2, left: 1, leftIds: [TARGET_1] });
    expect(found('NIR__c')).toMatchObject({ left: 1, leftIds: [TARGET_1] });
    expect(found('Portable__c')).toMatchObject({ left: 0, alreadyFictional: 2 });
    expect(found('Mobile_Usage__c')).toBeUndefined();
    expect(verified.verdict).toBe('left');
  });

  it('counts a number of the fictional range the copy holds as its source did as its rule writes it, as the run keeps such a number', async () => {
    const source = sourceRows();
    source[SOURCE_1]!.Phone = '+33 6 39 98 92 05';
    source[SOURCE_2]!.Phone = '06 39 98 92 06';
    const target = targetRows();
    target[TARGET_1]!.Phone = '+33 6 39 98 92 05';
    target[TARGET_2]!.Phone = '06 39 98 92 06';

    const verified = await verifyCloneMasking(
      { source: orgOf(source), target: orgOf(target) },
      cloneOf(),
      OPTIONS,
    );

    const phone = verified.objects[0]!.fields.find((f) => f.fieldApiName === 'Phone');
    expect(phone).toMatchObject({ compared: 2, left: 0, asItsRuleWrites: 2 });
    expect(phone?.leftIds).toBeUndefined();
    expect(verified.totals.reachable).toBe(0);
    expect(verified.verdict).toBe('clean');
  });

  it('counts the numbers the source already held in the range kept for fiction, copied as they are: a value of the source the copies hold', async () => {
    const source = sourceRows();
    source[SOURCE_1]!.Phone = '+33 6 39 98 92 05';
    source[SOURCE_2]!.Phone = 'ask reception';
    const target = targetRows();
    target[TARGET_1]!.Phone = '+33 6 39 98 92 05';
    target[TARGET_2]!.Phone = 'ask reception';

    const verified = await verifyCloneMasking(
      { source: orgOf(source), target: orgOf(target) },
      cloneOf(),
      OPTIONS,
    );

    const phone = verified.objects[0]!.fields.find((f) => f.fieldApiName === 'Phone');
    expect(phone).toMatchObject({ compared: 2, left: 0, asItsRuleWrites: 2, alreadyFictional: 1 });
    expect(verified.totals.alreadyFictional).toBe(1);
    expect(verified.verdict).toBe('clean');
  });

  it('counts no number as already fictional where the copies hold others than the source did', async () => {
    const source = sourceRows();
    source[SOURCE_1]!.Phone = '+33 6 39 98 92 05';
    const target = targetRows();
    target[TARGET_1]!.Phone = '+33 6 39 98 11 22';

    const verified = await verifyCloneMasking(
      { source: orgOf(source), target: orgOf(target) },
      cloneOf(),
      OPTIONS,
    );

    expect(verified.totals).not.toHaveProperty('alreadyFictional');
    for (const field of verified.objects[0]!.fields) {
      expect(field).not.toHaveProperty('alreadyFictional');
    }
  });

  it('counts as left a number of another range kept for fiction the copy holds as its source did, one the run replaces', async () => {
    const source = sourceRows();
    source[SOURCE_1]!.Phone = '+33 6 39 98 92 05';
    source[SOURCE_2]!.Phone = '+33 1 99 00 12 34';
    const target = targetRows();
    target[TARGET_1]!.Phone = '+33 6 39 98 92 05';
    target[TARGET_2]!.Phone = '+33 1 99 00 12 34';

    const verified = await verifyCloneMasking(
      { source: orgOf(source), target: orgOf(target) },
      cloneOf(),
      OPTIONS,
    );

    const phone = verified.objects[0]!.fields.find((f) => f.fieldApiName === 'Phone');
    expect(phone).toMatchObject({ compared: 2, left: 1, asItsRuleWrites: 1, leftIds: [TARGET_2] });
    expect(verified.verdict).toBe('left');
  });

  it('counts a checkbox unticked in the source as its rule writes it, one still ticked in the copy as left', async () => {
    const fields = [...CONTACT_FIELDS, { name: 'Disability__c', type: 'boolean' }];
    const source = sourceRows();
    source[SOURCE_1]!.Disability__c = true;
    source[SOURCE_2]!.Disability__c = false;
    const target = targetRows();
    target[TARGET_1]!.Disability__c = false;
    target[TARGET_2]!.Disability__c = false;
    const verify = () =>
      verifyCloneMasking(
        { source: orgOf(source, { fields }), target: orgOf(target, { fields }) },
        cloneOf({ anonymized: { Contact: ['LastName', 'Disability__c'] } }),
        OPTIONS,
      );

    // The run unticks it in every copy: the source's own box, already
    // unticked, is no value left.
    const unticked = await verify();
    const box = unticked.objects[0]!.fields.find((f) => f.fieldApiName === 'Disability__c');
    expect(box).toMatchObject({ compared: 2, left: 0, asItsRuleWrites: 1 });
    expect(box?.leftIds).toBeUndefined();
    expect(unticked.verdict).toBe('clean');

    target[TARGET_1]!.Disability__c = true;
    const ticked = await verify();
    expect(ticked.objects[0]!.fields.find((f) => f.fieldApiName === 'Disability__c')).toMatchObject(
      { compared: 2, left: 1, asItsRuleWrites: 1, leftIds: [TARGET_1] },
    );
    expect(ticked.verdict).toBe('left');
  });

  it('counts no value left where the target requires a field the run writes the same on every copy', async () => {
    const fields = [
      ...CONTACT_FIELDS,
      { name: 'Birthdate', type: 'date', nillable: false },
      { name: 'Gender__c', type: 'picklist', nillable: false },
      { name: 'Marital_Status__c', type: 'picklist', nillable: true },
    ];
    const source = sourceRows();
    Object.assign(source[SOURCE_1]!, {
      Birthdate: '1984-02-09',
      Gender__c: 'Female',
      Marital_Status__c: 'Married',
    });
    // A source anonymized before holds the date the run writes.
    Object.assign(source[SOURCE_2]!, {
      Birthdate: '1970-01-01',
      Gender__c: 'Male',
      Marital_Status__c: 'Single',
    });
    const target = targetRows();
    for (const row of Object.values(target)) {
      Object.assign(row, {
        Birthdate: '1970-01-01',
        Gender__c: 'Female',
        Marital_Status__c: 'Married',
      });
    }

    const verified = await verifyCloneMasking(
      { source: orgOf(source, { fields }), target: orgOf(target, { fields }) },
      cloneOf({
        anonymized: { Contact: ['LastName', 'Birthdate', 'Gender__c', 'Marital_Status__c'] },
      }),
      OPTIONS,
    );

    const said = (name: string) => verified.objects[0]!.fields.find((f) => f.fieldApiName === name);
    expect(said('Birthdate')).toMatchObject({ compared: 2, left: 0, asItsRuleWrites: 1 });
    expect(said('Gender__c')).toMatchObject({ compared: 2, left: 0, asItsRuleWrites: 1 });
    // One it may leave empty is emptied: the value read there was left.
    expect(said('Marital_Status__c')).toMatchObject({ left: 1, leftIds: [TARGET_1] });
  });

  describe('of a picklist the target requires, where the run writes one value for every record', () => {
    /** Contacts whose picklist holds `[read, held]`, in the source and in the copy, with what else each holds in both. */
    const verified = async (
      held: ReadonlyArray<readonly [string, string, Record<string, unknown>?]>,
      picklist: Record<string, unknown> = {},
    ) => {
      const fields = [
        ...CONTACT_FIELDS,
        { name: 'RecordTypeId', type: 'reference' },
        { name: 'Country__c', type: 'picklist' },
        { name: 'Gender__c', type: 'picklist', nillable: false, ...picklist },
      ];
      const ids = held.map((_, n) => [`003S0000000010${n}AAA`, `003T0000000010${n}AAA`] as const);
      const rows = (side: 0 | 1) =>
        Object.fromEntries(
          held.map(([read, copied, both], n) => [
            ids[n]![side],
            {
              Id: ids[n]![side],
              LastName: `${side === 0 ? 'Read' : 'Made'} ${n}`,
              Gender__c: side === 0 ? read : copied,
              LastModifiedDate: BEFORE_RUN,
              ...both,
            },
          ]),
        );
      const verification = await verifyCloneMasking(
        { source: orgOf(rows(0), { fields }), target: orgOf(rows(1), { fields }) },
        cloneOf({
          records: [{ objectApiName: 'Contact', ids: ids.map(([, target]) => target) }],
          remapTable: Object.fromEntries(ids),
          anonymized: { Contact: ['LastName', 'Gender__c'] },
        }),
        OPTIONS,
      );
      const { compared, left, asItsRuleWrites, leftIds } = verification.objects[0]!.fields[1]!;
      return {
        verdict: verification.verdict,
        valuesLeft: verification.totals.valuesLeft,
        said: { compared, left, asItsRuleWrites },
        leftAt: (leftIds ?? []).map((id) => ids.findIndex(([, target]) => target === id)),
      };
    };

    it('counts each value left when every copy keeps its own', async () => {
      expect(
        await verified([
          ['Female', 'Female'],
          ['Male', 'Male'],
        ]),
      ).toEqual({
        verdict: 'left',
        valuesLeft: 2,
        said: { compared: 2, left: 2, asItsRuleWrites: 0 },
        leftAt: [0, 1],
      });
    });

    it('counts left the copy that keeps another value than the one the others took', async () => {
      const found = await verified([
        ['Male', 'Female'],
        ['Unknown', 'Female'],
        ['Female', 'Female'],
        ['Male', 'Male'],
      ]);

      expect(found).toMatchObject({ verdict: 'left', valuesLeft: 1, leftAt: [3] });
      expect(found.said).toEqual({ compared: 4, left: 1, asItsRuleWrites: 1 });
    });

    it('takes a copy someone changed since for no proof against the value the run wrote', async () => {
      const found = await verified([
        ['Male', 'Female'],
        ['Unknown', 'Female'],
        ['Female', 'Female'],
        ['Female', 'Unknown'],
      ]);

      expect(found).toMatchObject({ verdict: 'clean', valuesLeft: 0 });
      expect(found.said).toEqual({ compared: 4, left: 0, asItsRuleWrites: 1 });
    });

    it('expects one value per record type, and per value of the field that controls it, of a restricted list alone', async () => {
      const business = { RecordTypeId: '012000000000001AAA', Country__c: 'FR' };
      const person = { RecordTypeId: '012000000000002AAA', Country__c: 'FR' };
      const abroad = { ...business, Country__c: 'BE' };
      const copies = [
        ['Female', 'Female', business],
        ['Male', 'Male', person],
        ['Unknown', 'Unknown', abroad],
      ] as const;
      const restricted = { restrictedPicklist: true, controllerName: 'Country__c' };

      expect(await verified(copies, restricted)).toMatchObject({ verdict: 'clean', leftAt: [] });
      expect(await verified(copies)).toMatchObject({ verdict: 'left', leftAt: [0, 1, 2] });
      expect(await verified([...copies, ['Male', 'Male', business]], restricted)).toMatchObject({
        verdict: 'left',
        leftAt: [0, 3],
      });
    });
  });

  it('reads a field the run wrote under another name by that name in the target', async () => {
    const target = targetRows();
    for (const row of Object.values(target)) {
      row.Job_Title__c = row.Title;
      delete row.Title;
    }
    target[TARGET_2]!.Job_Title__c = 'Manager';
    const fields = [
      ...CONTACT_FIELDS.filter((f) => f.name !== 'Title'),
      { name: 'Job_Title__c', type: 'string' },
    ];

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(target, { fields }) },
      cloneOf({ fieldMappings: { Contact: { Title: 'Job_Title__c' } } }),
      OPTIONS,
    );

    const title = verified.objects[0]!.fields.find((f) => f.fieldApiName === 'Job_Title__c');
    expect(title).toMatchObject({ compared: 2, left: 1, leftIds: [TARGET_2] });
  });

  it('stops at its bound of requests, both orgs counted, and counts what it did not read', async () => {
    const ids = Array.from({ length: 450 }, (_, at) => String(at).padStart(3, '0'));
    const remapTable: Record<string, string> = {};
    const source: Record<string, Record<string, unknown>> = {};
    const target: Record<string, Record<string, unknown>> = {};
    for (const at of ids) {
      const from = `003S00000000${at}AAA`;
      const to = `003T00000000${at}AAA`;
      remapTable[from] = to;
      source[from] = { Id: from, Title: `Title ${at}`, LastModifiedDate: BEFORE_RUN };
      target[to] = { Id: to, Title: 'Analyst' };
    }

    const verified = await verifyCloneMasking(
      { source: orgOf(source), target: orgOf(target) },
      cloneOf({
        records: [{ objectApiName: 'Contact', ids: Object.values(remapTable) }],
        remapTable,
        anonymized: { Contact: ['Title'] },
      }),
      { ...OPTIONS, maxRequests: 6 },
    );

    expect(verified.reads).toMatchObject({ maxRequests: 6, stoppedAtBound: true });
    expect(verified.reads.requests).toBeLessThanOrEqual(6);
    expect(verified.objects[0]).toMatchObject({ kept: 450, verified: 400, notRead: 50 });
    expect(verified.verdict).toBe('incomplete');
  });

  describe('of a run in the mode everything handed a graph read in the mode standard', () => {
    const ACCOUNT_SOURCE = '001S00000000001AAA';
    const ACCOUNT_COPY = '001T00000000001AAA';
    const ACCOUNT_FIELDS = [
      { name: 'Id', type: 'id' },
      { name: 'Name', type: 'string' },
      { name: 'Phone', type: 'phone' },
      { name: 'Description', type: 'textarea' },
      { name: 'LastModifiedDate', type: 'datetime' },
    ];
    const read = {
      Id: ACCOUNT_SOURCE,
      Name: 'Orfevrerie Exemple',
      Phone: '+33 1 23 45 67 89',
      Description: 'Billing: billing@corp-sample.example',
      LastModifiedDate: BEFORE_RUN,
    };
    const written = { Id: ACCOUNT_COPY, Phone: '+33 6 39 98 12 34' };
    const clone = (change: Partial<CloneToVerify> = {}): CloneToVerify =>
      cloneOf({
        records: [{ objectApiName: 'Account', ids: [ACCOUNT_COPY] }],
        remapTable: { [ACCOUNT_SOURCE]: ACCOUNT_COPY },
        anonymized: { Account: ['Phone'] },
        mode: 'everything',
        notNamed: { Account: () => ['Name', 'Description'] },
        ...change,
      });
    const verify = (
      copy: Record<string, unknown>,
      run: CloneToVerify = clone(),
      sourceRow: Record<string, unknown> = read,
      targetFields = ACCOUNT_FIELDS,
    ) =>
      verifyCloneMasking(
        {
          source: orgOf({ [ACCOUNT_SOURCE]: sourceRow }, { fields: ACCOUNT_FIELDS }),
          target: orgOf({ [ACCOUNT_COPY]: copy }, { fields: targetFields }),
        },
        run,
        OPTIONS,
      );

    it('counts as left, and names, the fields the mode covers that it copied as the source holds them', async () => {
      const verified = await verify({
        ...written,
        Name: read.Name,
        Description: read.Description,
      });

      expect(verified.verdict).toBe('left');
      expect(verified.objects[0]!.fields.map((f) => [f.fieldApiName, f.left])).toEqual([
        ['Phone', 0],
        ['Name', 1],
        ['Description', 1],
      ]);
      expect(verified.objects[0]!.fieldsNotAnonymized).toEqual(['Name', 'Description']);
    });

    it('counts none it wrote otherwise, nor a text that holds nothing personal', async () => {
      const verified = await verify(
        { ...written, Name: 'Summit Group', Description: 'Met at the fair.' },
        clone(),
        { ...read, Description: 'Met at the fair.' },
      );

      expect(verified.verdict).toBe('clean');
      expect(verified.objects[0]!.fieldsNotAnonymized).toBeUndefined();
    });

    it('compares once a field it anonymized as it wrote, though its graph did not name it', async () => {
      const verified = await verify(
        { ...written, Name: 'Summit Group', Description: 'Billing: x@example.invalid' },
        clone({ anonymized: { Account: ['Phone', 'Name', 'Description'] } }),
      );

      expect(verified.verdict).toBe('clean');
      expect(verified.objects[0]!.fields.map((f) => f.fieldApiName)).toEqual([
        'Phone',
        'Name',
        'Description',
      ]);
    });

    it('reads a text it read as a short one whole, when the mode names it', async () => {
      const verified = await verify(
        { ...written, Name: read.Name, Description: null },
        clone({ shortTexts: { Account: ['Name'] } }),
      );

      expect(verified.objects[0]!.fieldsNotAnonymized).toEqual(['Name']);
    });

    it('names apart a field the target does not show, as one no copy holds', async () => {
      const verified = await verify(
        { ...written, Description: null },
        clone(),
        read,
        ACCOUNT_FIELDS.filter(({ name }) => name !== 'Name'),
      );

      expect(verified.verdict).toBe('clean');
      expect(verified.objects[0]!.fieldsNotWritten).toEqual(['Name']);
    });

    it('reads an object it anonymized no field of, and leaves out one the mode names nothing of', async () => {
      const none = clone({ anonymized: {} });
      const left = await verify({ ...written, Phone: null, Name: read.Name }, none);
      expect(left.objects[0]).toMatchObject({
        objectApiName: 'Account',
        fieldsNotAnonymized: ['Name'],
      });

      const nothing = await verify(written, { ...none, notNamed: { Account: () => [] } });
      expect(nothing.objects).toEqual([]);
      expect(nothing.verdict).toBe('clean');
    });

    it('counts as not read the copies of such an object whose source refused its describe', async () => {
      const source = {
        ...orgOf({}, { fields: ACCOUNT_FIELDS }),
        describe: async () => {
          throw Object.assign(new Error('no access'), { errorCode: 'INSUFFICIENT_ACCESS' });
        },
      };
      const verified = await verifyCloneMasking(
        { source, target: orgOf({}, { fields: ACCOUNT_FIELDS }) },
        clone({ anonymized: {} }),
        OPTIONS,
      );

      expect(verified.verdict).toBe('incomplete');
      expect(verified.objects[0]).toMatchObject({
        objectApiName: 'Account',
        notRead: 1,
        notReadCode: 'INSUFFICIENT_ACCESS',
      });
    });
  });

  it('leaves out the copies of an object the run anonymized no field of', async () => {
    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(targetRows()) },
      cloneOf({
        records: [
          { objectApiName: 'Contact', ids: [TARGET_1, TARGET_2] },
          { objectApiName: 'Opportunity', ids: ['006T00000000001AAA'] },
        ],
      }),
      OPTIONS,
    );

    expect(verified.objects.map((o) => o.objectApiName)).toEqual(['Contact']);
  });

  it('counts the copies of an object the run’s record does not name the fields of as not read, never comparing them', async () => {
    // A parent read from outside the graph is anonymized at the write, by
    // the detector: a record kept before the run named those fields names
    // none of it, and its copies were left out of every count while the
    // verdict said every copy was read.
    const source = orgOf(sourceRows());
    const target = orgOf(targetRows());

    const verified = await verifyCloneMasking(
      { source, target },
      cloneOf({
        records: [
          { objectApiName: 'Contact', ids: [TARGET_1, TARGET_2] },
          { objectApiName: 'Invoice__c', ids: ['a01T00000000001AAA', 'a01T00000000002AAA'] },
        ],
        fieldsNotRecorded: ['Invoice__c'],
      }),
      OPTIONS,
    );

    expect(verified.objects.find((o) => o.objectApiName === 'Invoice__c')).toEqual({
      objectApiName: 'Invoice__c',
      kept: 2,
      verified: 0,
      gone: 0,
      notRead: 2,
      notReadCode: FIELDS_NOT_RECORDED,
      fields: [],
      elsewhere: [],
      textFields: 0,
    });
    expect(verified.totals).toMatchObject({ kept: 4, verified: 2, notRead: 2 });
    expect(verified.verdict).toBe('incomplete');
    // Neither org is asked anything of it.
    expect([...source.soql, ...target.soql].join('\n')).not.toContain('Invoice__c');
    expect(source.describes + target.describes).toBe(2);
  });

  it('finds in a text the run did not write whole the full name of another copy of the run, and names the field', async () => {
    const rows = targetRows();
    rows[TARGET_1]!.Description = 'Introduced by Paul Okafor at the fair.';
    // A field the run wrote whole holds a made-up value: never read for a name.
    rows[TARGET_2]!.Title = 'Jeanne Martinez';

    const source = orgOf(sourceRows());
    const verified = await verifyCloneMasking({ source, target: orgOf(rows) }, cloneOf(), OPTIONS);

    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'name', records: 1, ids: [TARGET_1] },
    ]);
    expect(verified.totals.foundElsewhere).toBe(1);
    expect(verified.verdict).toBe('left');
    // One object read in one batch gives its names as its copies are compared: no read more.
    expect(source.soql).toHaveLength(1);
  });

  it.each([
    ['its first name', 'LastName', 'FirstName'],
    ['its last name', 'FirstName', 'LastName'],
  ])(
    'finds the full name of a person the run copied %s of as it was, in a case and in its own texts',
    async (_which, anonymized, unticked) => {
      const CASE_SOURCE = '500S00000000001AAA';
      const CASE_TARGET = '500T00000000001AAA';
      const held = sourceRows();
      held[CASE_SOURCE] = { Id: CASE_SOURCE, Subject: 'Refund', LastModifiedDate: BEFORE_RUN };
      const rows = targetRows();
      for (const [source, target] of [
        [SOURCE_1, TARGET_1],
        [SOURCE_2, TARGET_2],
      ]) {
        rows[target!]![unticked] = held[source!]![unticked];
      }
      rows[TARGET_1]!.Description = 'Jeanne Martinez called.';
      rows[TARGET_2]!.Description =
        `${String(rows[TARGET_2]!.FirstName)} ${String(rows[TARGET_2]!.LastName)} called.`;
      rows[CASE_TARGET] = {
        Id: CASE_TARGET,
        Subject: 'Refund',
        Description: 'Paul Okafor called.',
      };
      const fields = [...CONTACT_FIELDS, { name: 'Subject', type: 'string' }];

      const verified = await verifyCloneMasking(
        { source: orgOf(held, { fields }), target: orgOf(rows, { fields }) },
        cloneOf({
          records: [
            { objectApiName: 'Case', ids: [CASE_TARGET] },
            { objectApiName: 'Contact', ids: [TARGET_1, TARGET_2] },
          ],
          remapTable: { [CASE_SOURCE]: CASE_TARGET, [SOURCE_1]: TARGET_1, [SOURCE_2]: TARGET_2 },
          anonymized: { Case: ['Subject'], Contact: [anonymized, 'Email', 'Phone', 'Title'] },
        }),
        OPTIONS,
      );

      const object = (name: string) => verified.objects.find((o) => o.objectApiName === name)!;
      expect(object('Case').elsewhere).toEqual([
        { fieldApiName: 'Description', as: 'name', records: 1, ids: [CASE_TARGET] },
      ]);
      // Its own, which only a first and a last name both compared are looked
      // for by; not the name the copy holds, half of it as the source had it.
      expect(object('Contact').elsewhere).toEqual([
        { fieldApiName: 'Description', as: 'name', records: 1, ids: [TARGET_1] },
      ]);
      expect(verified.verdict).toBe('left');
      // Read for the name alone: the field copied as it was is no value left.
      expect(object('Contact').fields.map((field) => field.fieldApiName)).not.toContain(unticked);
    },
  );

  it('finds the full name of a person an admin keeps in two fields of an object of their own', async () => {
    const MEMBER_1 = 'a01S00000000001AAA';
    const MEMBER_2 = 'a01S00000000002AAA';
    const COPY_1 = 'a01T00000000001AAA';
    const COPY_2 = 'a01T00000000002AAA';
    const fields = [
      { name: 'Id', type: 'id' },
      { name: 'First_Name__c', type: 'string' },
      { name: 'Last_Name__c', type: 'string' },
      { name: 'Note__c', type: 'textarea' },
      { name: 'LastModifiedDate', type: 'datetime' },
    ];
    const member = (Id: string, first: string, last: string, note: string) => ({
      Id,
      First_Name__c: first,
      Last_Name__c: last,
      Note__c: note,
      LastModifiedDate: BEFORE_RUN,
    });
    const verified = await verifyCloneMasking(
      {
        source: orgOf(
          {
            [MEMBER_1]: member(MEMBER_1, 'Jeanne', 'Martinez', 'With Paul Okafor.'),
            [MEMBER_2]: member(MEMBER_2, 'Paul', 'Okafor', ''),
          },
          { fields },
        ),
        target: orgOf(
          {
            [COPY_1]: member(COPY_1, 'Jeanne', 'Lane', 'With Paul Okafor.'),
            [COPY_2]: member(COPY_2, 'Paul', 'Hale', ''),
          },
          { fields },
        ),
      },
      cloneOf({
        records: [{ objectApiName: 'Member__c', ids: [COPY_1, COPY_2] }],
        remapTable: { [MEMBER_1]: COPY_1, [MEMBER_2]: COPY_2 },
        anonymized: { Member__c: ['Last_Name__c'] },
      }),
      OPTIONS,
    );

    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Note__c', as: 'name', records: 1, ids: [COPY_1] },
    ]);
  });

  it('finds, of a run in the mode everything, the Name of a record that is someone in the text of another', async () => {
    const [SEEN, OTHER] = ['a01S00000000001AAA', 'a01S00000000002AAA'];
    const [COPY_1, COPY_2] = ['a01T00000000001AAA', 'a01T00000000002AAA'];
    const fields = [
      { name: 'Id', type: 'id' },
      { name: 'Name', type: 'string' },
      { name: 'Birthdate__c', type: 'date' },
      { name: 'Note__c', type: 'textarea' },
      { name: 'LastModifiedDate', type: 'datetime' },
    ];
    const row = (Id: string, Name: string, Birthdate__c: string | null, Note__c: string) => ({
      Id,
      Name,
      Birthdate__c,
      Note__c,
      LastModifiedDate: BEFORE_RUN,
    });
    const leftIn = async (
      objectApiName: string,
      anonymized = ['Name', 'Birthdate__c', 'Note__c'],
      described: Array<{ name: string; type: string; calculated?: boolean }> = fields,
    ): Promise<unknown> => {
      const verified = await verifyCloneMasking(
        {
          source: orgOf(
            {
              [SEEN]: row(SEEN, 'Jeanne Martinez', '1984-02-09', 'With Paul Okafor.'),
              [OTHER]: row(OTHER, 'Paul Okafor', '1990-01-01', ''),
            },
            { fields: described },
          ),
          target: orgOf(
            {
              [COPY_1]: row(COPY_1, 'Avery Lane', null, 'With Paul Okafor.'),
              [COPY_2]: row(COPY_2, 'Robin Hale', null, ''),
            },
            { fields },
          ),
        },
        cloneOf({
          mode: 'everything',
          records: [{ objectApiName, ids: [COPY_1, COPY_2] }],
          remapTable: { [SEEN]: COPY_1, [OTHER]: COPY_2 },
          anonymized: { [objectApiName]: anonymized },
        }),
        OPTIONS,
      );
      return verified.objects[0]!.elsewhere;
    };

    const named = { fieldApiName: 'Note__c', as: 'name', records: 1, ids: [COPY_1] };
    expect(await leftIn('Patient__c')).toContainEqual(named);
    // A birthdate the run was told to keep says as much of whose records they are.
    expect(await leftIn('Patient__c', ['Name', 'Note__c'])).toContainEqual(named);
    // One the org computes says nothing of them, to the run either.
    const computed = fields.map((field) =>
      field.name === 'Birthdate__c' ? { ...field, calculated: true } : field,
    );
    expect(await leftIn('Patient__c', ['Name', 'Note__c'], computed)).toEqual([]);
    // The Name of a dog, or of an invoice, is no one's.
    expect(await leftIn('Pet__c')).toEqual([]);
  });

  it.each([
    ['email', 'escaped in a link', 'https://crm.example/?email=achats42%40ACME'],
    ['email', 'in the encoded words of an email', 'De : =?UTF-8?B?BASE64?='],
    ['email', 'as an entity', '<p>Write to achats42&#64;ACME first</p>'],
    ['email', 'spelled out', 'Write to achats42 (at) ACME first.'],
    ['email', 'spelled out beside a tag', '<b>achats42</b> (at) ACME'],
    ['email', 'cut by a sign nobody sees', 'acha\u00adts42@ACME'],
    ['phone', 'in the encoded words of an email', 'Tel : =?UTF-8?B?UEhPTkU=?='],
  ])(
    'finds the %s of its source left in a text of a run in the mode everything, %s',
    async (as, _how, form) => {
      const email = 'achats42@corp-sample.test.org';
      const text = form
        .replace('BASE64', Buffer.from(`Achats <${email}>`, 'utf8').toString('base64'))
        .replace('UEhPTkU=', Buffer.from('+33 1 23 45 67 89', 'utf8').toString('base64'))
        .replace('ACME', 'corp-sample.test.org');
      const verify = async (
        kept: string,
        mode: CloneToVerify['mode'],
      ): Promise<{ elsewhere: unknown; verdict: string }> => {
        const held = sourceRows();
        Object.assign(held[SOURCE_1]!, { Email: email, Description: text });
        const rows = targetRows();
        rows[TARGET_1]!.Description = kept;
        const { objects, verdict } = await verifyCloneMasking(
          { source: orgOf(held), target: orgOf(rows) },
          cloneOf({ mode }),
          OPTIONS,
        );
        return { elsewhere: objects[0]!.elsewhere, verdict };
      };

      expect(await verify(text, 'everything')).toEqual({
        elsewhere: [{ fieldApiName: 'Description', as, records: 1, ids: [TARGET_1] }],
        verdict: 'left',
      });
      expect(await verify('Write to grace@example.invalid', 'everything')).toEqual({
        elsewhere: [],
        verdict: 'clean',
      });
      // A run in the mode standard reads none of these forms, and is asked for none.
      expect(await verify(text, 'standard')).toEqual({ elsewhere: [], verdict: 'clean' });
    },
  );

  it('counts the number of its source left in a link that says a phone, whatever the mode', async () => {
    const Description = 'https://wa.me/33123456789?text=Hello';
    for (const mode of ['everything', 'standard'] as const) {
      const held = sourceRows();
      held[SOURCE_1]!.Description = Description;
      const rows = targetRows();
      rows[TARGET_1]!.Description = Description;
      const { objects, verdict } = await verifyCloneMasking(
        { source: orgOf(held), target: orgOf(rows) },
        cloneOf({ mode }),
        OPTIONS,
      );
      expect(objects[0]!.elsewhere).toEqual([
        { fieldApiName: 'Description', as: 'phone', records: 1, ids: [TARGET_1] },
      ]);
      expect(verdict).toBe('left');
    }
  });

  it('reads for a name of the run a long text the mode everything redacted where it stands', async () => {
    // A run past the names it keeps, or that could not read them, leaves one.
    const rows = targetRows();
    rows[TARGET_1]!.Description = 'Introduced by Paul Okafor at the fair.';
    const held = sourceRows();
    held[SOURCE_1]!.Description = 'Introduced by Paul Okafor at the fair.';

    const verified = await verifyCloneMasking(
      { source: orgOf(held), target: orgOf(rows) },
      cloneOf({
        mode: 'everything',
        anonymized: { Contact: ['FirstName', 'LastName', 'Email', 'Description'] },
      }),
      OPTIONS,
    );

    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'name', records: 1, ids: [TARGET_1] },
    ]);
    expect(verified.verdict).toBe('left');
  });

  it.each([
    ['its last name first', 'Seen with OKAFOR Paul'],
    ['a comma between', 'Seen with Okafor, Paul'],
    ['no accent', 'Seen with Rene Sorel'],
    ['its own last name first', 'MARTINEZ Jeanne called'],
  ])(
    'finds a name of the run as the mode everything looks for it, %s',
    async (_how, Description) => {
      const third = { source: '003S00000000003AAA', target: '003T00000000003AAA' };
      const held = sourceRows();
      held[SOURCE_1]!.Description = Description;
      held[third.source] = { Id: third.source, FirstName: 'René', LastName: 'Sorel' };
      const rows = targetRows();
      rows[TARGET_1]!.Description = Description;
      rows[third.target] = { Id: third.target, FirstName: 'Sam', LastName: 'Birch' };

      const verified = await verifyCloneMasking(
        { source: orgOf(held), target: orgOf(rows) },
        cloneOf({
          mode: 'everything',
          records: [{ objectApiName: 'Contact', ids: [TARGET_1, TARGET_2, third.target] }],
          remapTable: {
            [SOURCE_1]: TARGET_1,
            [SOURCE_2]: TARGET_2,
            [third.source]: third.target,
          },
          anonymized: { Contact: ['FirstName', 'LastName', 'Description'] },
        }),
        OPTIONS,
      );

      expect(verified.objects[0]!.elsewhere).toEqual([
        { fieldApiName: 'Description', as: 'name', records: 1, ids: [TARGET_1] },
      ]);
      expect(verified.verdict).toBe('left');
    },
  );

  describe('a name alone, in the texts of a record that points at its person', () => {
    const pair = { source: '00TS00000000001AAA', target: '00TT00000000001AAA' };
    interface Texts {
      who?: string | null;
      mode?: 'standard' | 'everything';
      /** The two contacts, by what the source and the copy hold otherwise. */
      was?: [Record<string, unknown>, Record<string, unknown>];
      now?: [Record<string, unknown>, Record<string, unknown>];
      anonymized?: string[];
      /** How many characters the subject takes in the source. */
      takes?: number;
    }
    /** What the verification finds in the subject of a task, as the source and the copy hold it. */
    const verified = async (
      inSource: string,
      inTarget: string,
      { who = SOURCE_1, mode = 'everything', was, now, anonymized, takes = 255 }: Texts = {},
    ) => {
      const fields = [
        ...CONTACT_FIELDS,
        { name: 'Subject', type: 'string', length: takes, createable: true, updateable: true },
        { name: 'WhoId', type: 'reference', referenceTo: ['Contact', 'Lead'] },
        { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
      ];
      const task = (id: string, Subject: string, WhoId: string | null) => ({
        Id: id,
        Subject,
        WhoId,
        LastModifiedDate: BEFORE_RUN,
      });
      const source = sourceRows();
      const target = targetRows();
      if (was) {
        Object.assign(source[SOURCE_1]!, was[0]);
        Object.assign(source[SOURCE_2]!, was[1]);
      }
      if (now) {
        Object.assign(target[TARGET_1]!, now[0]);
        Object.assign(target[TARGET_2]!, now[1]);
      }
      const found = await verifyCloneMasking(
        {
          source: orgOf({ ...source, [pair.source]: task(pair.source, inSource, who) }, { fields }),
          target: orgOf(
            { ...target, [pair.target]: task(pair.target, inTarget, TARGET_1) },
            { fields },
          ),
        },
        cloneOf({
          mode,
          records: [
            { objectApiName: 'Task', ids: [pair.target] },
            { objectApiName: 'Contact', ids: [TARGET_1, TARGET_2] },
          ],
          remapTable: {
            [SOURCE_1]: TARGET_1,
            [SOURCE_2]: TARGET_2,
            [pair.source]: pair.target,
          },
          anonymized: { Contact: anonymized ?? ['FirstName', 'LastName'] },
          shortTexts: { Task: ['Subject'] },
        }),
        OPTIONS,
      );
      const { elsewhere, toReadAgain } = found.objects.find((o) => o.objectApiName === 'Task')!;
      return { elsewhere, toReadAgain, verdict: found.verdict };
    };
    const verify = async (inSource: string, inTarget: string, texts?: Texts) =>
      (await verified(inSource, inTarget, texts)).elsewhere;
    const left = [{ fieldApiName: 'Subject', as: 'name', records: 1, ids: [pair.target] }];

    it('finds a first name alone, as the run looks for it', async () => {
      const ofPaul = { who: SOURCE_2 };
      expect(await verify('Call Jeanne back', 'Call Jeanne back')).toEqual(left);
      // As the run writes it, a task about someone else, and a first name the
      // source's text did not hold that a copy holds: nothing left.
      expect(await verify('Call Jeanne back', 'Call Avery back')).toEqual([]);
      expect(await verify('Call Jeanne back', 'Call Jeanne back', ofPaul)).toEqual([]);
      expect(await verify('Call Paul back', 'Call Robin back', ofPaul)).toEqual([]);
      expect(await verify('elle est jeanne', 'elle est jeanne')).toEqual([]);
      // The mode standard reads no text for the names of the run's other records.
      const standard = { mode: 'standard' } as const;
      expect(await verify('Call Jeanne back', 'Call Jeanne back', standard)).toEqual([]);
    });

    it.each([
      ['after a civility', 'Mme Martinez signale un colis perdu'],
      ['without one', 'Colis perdu, rappeler Martinez'],
      ['in lower case', 'colis perdu, martinez a rappelé'],
      ['in a rich text, a tag between', '<p>Vu avec Mme <b>Martinez</b></p>'],
      ['in a rich text, a space as an entity between', 'Vu avec Mme&nbsp;Martinez'],
      ['beside the first name of someone the run does not hold', 'Vu avec Diego Martinez'],
    ])('counts a last name alone left on its person’s record, %s', async (_how, text) => {
      expect(await verified(text, text)).toMatchObject({ elsewhere: left, verdict: 'left' });
      const written = text.replace('Diego', '[REDACTED]').replace(/martinez/i, 'Lane');
      expect(await verified(text, written)).toEqual({
        elsewhere: [],
        toReadAgain: undefined,
        verdict: 'clean',
      });
    });

    it('lists to read again a number of someone the copy’s text holds, of a run that anonymized everything', async () => {
      const text = 'Passport No: 12AB34567';
      const again = [{ fieldApiName: 'Subject', as: 'number', records: 1, ids: [pair.target] }];
      const clean = { elsewhere: [], toReadAgain: undefined, verdict: 'clean' };
      expect(await verified(text, text)).toEqual({ ...clean, toReadAgain: again });
      expect(await verified(text, 'Passport No: [ID NUMBER]')).toEqual(clean);
      expect(await verified('Order 212-555-0123', 'Order 212-555-0123')).toEqual(clean);
      expect((await verified(text, text, { mode: 'standard' })).toReadAgain).toBeUndefined();
      // Beside words to read again, each said by itself.
      const both = `Site : www.martinez-plomberie.example, ${text}`;
      expect((await verified(both, both)).toReadAgain).toEqual([
        { fieldApiName: 'Subject', as: 'words', records: 1, ids: [pair.target] },
        ...again,
      ]);
    });

    it('counts no last name alone within a link, which the run leaves, and lists it to read again', async () => {
      const again = [{ fieldApiName: 'Subject', as: 'words', records: 1, ids: [pair.target] }];
      const text = 'Site : www.martinez-plomberie.example';
      expect(await verified(text, text)).toEqual({
        elsewhere: [],
        toReadAgain: again,
        verdict: 'clean',
      });
      const beside = 'Mme Martinez, www.martinez-plomberie.example';
      expect(await verify(beside, beside)).toEqual(left);
      expect(await verified(beside, 'Mme Lane, www.martinez-plomberie.example')).toEqual({
        elsewhere: [],
        toReadAgain: again,
        verdict: 'clean',
      });
    });

    it.each([
      ['in a link', 'https://social.example/in/jeanne-martinez'],
      ['escaped in a link', 'https://crm.example/?name=Jeanne%20Martinez&n=2'],
      ['in the encoded words of an email', 'De : =?UTF-8?Q?Jeanne_Martinez?='],
      ['cut in two', 'Vu avec Jeanne Marti\u00adnez'],
      ['run together', 'Fichier JeanneMartinez reçu'],
      ['joined by an underscore', 'CV_Jeanne_Martinez.pdf'],
      ['in a login', 'Compte bloqué, login : jmartinez'],
    ])('counts the name of someone else left %s, which the run writes over', async (_how, text) => {
      expect(await verified(text, text)).toMatchObject({ elsewhere: left, verdict: 'left' });
      const written = text
        .replace(/jeanne/i, 'Avery')
        .replace(/jmartinez/, 'alane')
        .replace(/marti\u00ad?nez/i, 'Lane');
      expect(await verified(text, written)).toEqual({
        elsewhere: [],
        toReadAgain: undefined,
        verdict: 'clean',
      });
      // A run of the mode standard reads none of them, and is asked for none.
      const standard = await verified(text, text, { mode: 'standard' });
      expect(standard).toEqual({ elsewhere: [], toReadAgain: undefined, verdict: 'clean' });
    });

    it('counts a last name left beside one the run wrote over another', async () => {
      // Paul Okafor stays named, and "Hale", which the source did not hold there, is on no copy.
      const text = 'Mme Martinez avec M. Okafor';
      expect(await verified(text, 'Mme Hale avec M. Okafor')).toMatchObject({
        elsewhere: left,
        verdict: 'left',
      });
    });

    it('counts half a full name left beside the made-up half, and lists one the run may have written to read again', async () => {
      const text = '<p>Bonjour Jeanne Martinez,</p>';
      for (const now of ['Jeanne Lane', 'Avery Martinez', 'Jeanne']) {
        for (const who of [SOURCE_1, SOURCE_2, null]) {
          const found = await verified(text, `<p>Bonjour ${now},</p>`, { who });
          expect(found, `${now} ${who}`).toMatchObject({ elsewhere: left, verdict: 'left' });
        }
      }
      expect(await verified(text, '<p>Bonjour Avery Lane,</p>', { who: null })).toEqual({
        elsewhere: [],
        toReadAgain: undefined,
        verdict: 'clean',
      });

      // A word the text says besides the name, and it in front of a made-up last name.
      const was: Texts['was'] = [{ FirstName: 'Robin' }, {}];
      const word = 'Jeanne bleu, pour Robin Martinez';
      expect(await verified(word, 'Jeanne bleu, pour Avery Lane', { was, who: null })).toEqual({
        elsewhere: [],
        toReadAgain: undefined,
        verdict: 'clean',
      });
      expect(
        await verified(word, 'Jeanne bleu, pour Robin Lane', { was, who: null }),
      ).toMatchObject({
        elsewhere: [],
        toReadAgain: [{ fieldApiName: 'Subject', as: 'words', records: 1 }],
        verdict: 'clean',
      });
      // The mode standard reads no text for the names of the run's other records.
      expect(await verify(text, 'Bonjour Jeanne Lane', { mode: 'standard', who: null })).toEqual(
        [],
      );
    });

    it('counts a name the field of the source cut, still at the end of the text, and none the run cut as short', async () => {
      const text = 'Relance du devis de Jeanne Marti';
      const cut = { who: null, takes: text.length };
      expect(await verify(text, text, cut)).toEqual(left);
      expect(await verify(text, 'Relance du devis de Avery Marti', cut)).toEqual(left);
      expect(await verify(text, 'Relance du devis de Avery Lane', cut)).toEqual([]);
      expect(await verify(text, 'Relance du devis de Paul Oka', cut)).toEqual([]);
      expect(await verify(text, text, { who: null })).toEqual([]);
      expect(await verify(text, text, { ...cut, mode: 'standard' })).toEqual([]);
      const letter = 'Relance du devis de Jeanne M';
      expect(await verified(letter, letter, { who: null, takes: letter.length })).toMatchObject({
        elsewhere: [],
        toReadAgain: [{ fieldApiName: 'Subject', as: 'words', records: 1 }],
      });
    });

    it('counts after a civility the last name of anyone the run copied, and without one of no one else', async () => {
      const ofPaul = { who: SOURCE_2 };
      const ofNoOne = { who: null };
      for (const who of [ofPaul, ofNoOne]) {
        const text = 'Vu avec Mme Martinez';
        expect(await verify(text, text, who)).toEqual(left);
        expect(await verify(text, 'Vu avec Mme Lane', who)).toEqual([]);
        expect(await verify('Martinez street', 'Martinez street', who)).toEqual([]);
      }
      // The run writes no last name by itself in the mode standard, and says so.
      const text = 'Mme Martinez a appelé';
      expect(await verify(text, text, { mode: 'standard' })).toEqual([]);
    });

    it('counts that of a contact who has no first name, and where the run anonymized the last name alone', async () => {
      const text = 'Rappeler Martinez';
      const noFirst: Texts = { was: [{ FirstName: null }, {}], now: [{ FirstName: null }, {}] };
      expect(await verify(text, text, noFirst)).toEqual(left);
      const lastAlone: Texts = {
        anonymized: ['LastName'],
        now: [{ FirstName: 'Jeanne' }, { FirstName: 'Paul' }],
      };
      expect(await verify(text, text, lastAlone)).toEqual(left);
      expect(await verify(text, 'Rappeler Lane', lastAlone)).toEqual([]);
    });

    it('lists a last name that starts its sentence as a word does to read again, and leaves the word', async () => {
      const long: Texts = { was: [{ LastName: 'Long' }, {}] };
      const said = await verified('Long call yesterday', 'Long call yesterday', long);
      expect(said).toEqual({
        elsewhere: [],
        toReadAgain: [{ fieldApiName: 'Subject', as: 'words', records: 1, ids: [pair.target] }],
        verdict: 'clean',
      });
      const word = await verified('It was a long wait', 'It was a long wait', long);
      expect(word.elsewhere).toEqual([]);
      expect(word.toReadAgain).toBeUndefined();
    });

    it('takes no last name the run wrote for one left, where someone of the source has it too', async () => {
      // The source was anonymized before: Jeanne Martinez is now a Hale, and Robin Hale a Park.
      const chained: Texts = {
        was: [{}, { FirstName: 'Robin', LastName: 'Hale' }],
        now: [{ LastName: 'Hale' }, { LastName: 'Park' }],
      };
      const text = 'Mme Martinez a appelé';
      expect(await verify(text, 'Mme Hale a appelé', chained)).toEqual([]);
      // Both in one text: "Hale" stood there, and may be the one written over "Martinez".
      const both = await verified('Mme Martinez avec M. Hale', 'Mme Hale avec M. Park', chained);
      expect(both).toMatchObject({
        elsewhere: [],
        toReadAgain: [{ fieldApiName: 'Subject', as: 'words', records: 1 }],
      });
      // With every name still there, one is left for sure.
      const same = 'Mme Martinez avec M. Hale';
      expect(await verify(same, same, chained)).toEqual(left);
      expect(await verify('M. Hale a appelé', 'M. Hale a appelé', chained)).toEqual(left);
    });
  });

  it('counts once a copy whose text holds its own name, which the masking verification counts', async () => {
    const rows = targetRows();
    rows[TARGET_1]!.Description = 'Jeanne Martinez, with Paul Okafor.';

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(rows) },
      cloneOf(),
      OPTIONS,
    );

    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'name', records: 1, ids: [TARGET_1] },
    ]);
    expect(verified.totals.foundElsewhere).toBe(1);
  });

  it.each([
    ['a web form supplied', 'SuppliedName'],
    ['an admin keeps in a field that says whose', 'Caller_Name__c'],
  ])(
    'reads the names first when an object is read before the people its texts name, the whole name %s among them',
    async (_whose, wholeName) => {
      const CASE_SOURCE = '500S00000000001AAA';
      const CASE_TARGET = '500T00000000001AAA';
      const fields = [
        ...CONTACT_FIELDS,
        { name: 'Subject', type: 'string' },
        { name: wholeName, type: 'string' },
      ];
      const sourceHeld: Record<string, Record<string, unknown>> = {
        ...sourceRows(),
        [CASE_SOURCE]: {
          Id: CASE_SOURCE,
          [wholeName]: 'Ama Mensah',
          Subject: 'Refund',
          LastModifiedDate: BEFORE_RUN,
        },
      };
      const targetHeld: Record<string, Record<string, unknown>> = {
        ...targetRows(),
        [CASE_TARGET]: {
          Id: CASE_TARGET,
          [wholeName]: 'Robin Vale',
          Subject: 'Refund for Paul Okafor',
        },
      };
      targetHeld[TARGET_1]!.Description = 'Wrote on behalf of Ama Mensah.';
      const source = orgOf(sourceHeld, { fields });

      const verified = await verifyCloneMasking(
        { source, target: orgOf(targetHeld, { fields }) },
        cloneOf({
          records: [
            { objectApiName: 'Case', ids: [CASE_TARGET] },
            { objectApiName: 'Contact', ids: [TARGET_1, TARGET_2] },
          ],
          remapTable: { [CASE_SOURCE]: CASE_TARGET, [SOURCE_1]: TARGET_1, [SOURCE_2]: TARGET_2 },
          anonymized: {
            Case: [wholeName],
            Contact: ['FirstName', 'LastName', 'Email', 'Phone', 'Title'],
          },
        }),
        OPTIONS,
      );

      const elsewhere = (object: string): unknown =>
        verified.objects.find((o) => o.objectApiName === object)?.elsewhere;
      expect(elsewhere('Case')).toEqual([
        { fieldApiName: 'Subject', as: 'name', records: 1, ids: [CASE_TARGET] },
      ]);
      expect(elsewhere('Contact')).toEqual([
        { fieldApiName: 'Description', as: 'name', records: 1, ids: [TARGET_1] },
      ]);
      expect(verified.verdict).toBe('left');
      // The names of both objects first, then each object's comparison.
      expect(source.soql).toHaveLength(4);
      expect(source.soql[0]).toMatch(new RegExp(`^SELECT Id, ${wholeName} FROM Case `));
      expect(source.soql[1]).toMatch(/^SELECT Id, FirstName, LastName FROM Contact /);
    },
  );

  it('looks in every copy for whoever wrote in where the address they gave bears out the name, and counts the others apart', async () => {
    const CASE_SOURCE = '500S00000000001AAA';
    const CASE_TARGET = '500T00000000001AAA';
    const fields = [
      ...CONTACT_FIELDS,
      { name: 'SuppliedName', type: 'string' },
      { name: 'SuppliedEmail', type: 'email' },
    ];
    const verify = async (address: string) => {
      const text = 'Wrote on behalf of Ama Mensah.';
      const sourceHeld: Record<string, Record<string, unknown>> = {
        ...sourceRows(),
        [CASE_SOURCE]: {
          Id: CASE_SOURCE,
          SuppliedName: 'Ama Mensah',
          SuppliedEmail: address,
          LastModifiedDate: BEFORE_RUN,
        },
      };
      sourceHeld[SOURCE_1]!.Description = text;
      const targetHeld: Record<string, Record<string, unknown>> = {
        ...targetRows(),
        [CASE_TARGET]: {
          Id: CASE_TARGET,
          SuppliedName: 'Robin Vale',
          SuppliedEmail: 'robin.vale@example.invalid',
        },
      };
      targetHeld[TARGET_1]!.Description = text;
      const verified = await verifyCloneMasking(
        { source: orgOf(sourceHeld, { fields }), target: orgOf(targetHeld, { fields }) },
        cloneOf({
          mode: 'everything',
          records: [
            { objectApiName: 'Case', ids: [CASE_TARGET] },
            { objectApiName: 'Contact', ids: [TARGET_1, TARGET_2] },
          ],
          remapTable: { [CASE_SOURCE]: CASE_TARGET, [SOURCE_1]: TARGET_1, [SOURCE_2]: TARGET_2 },
          anonymized: {
            // The address of a case the run left as read is read for the name all the same.
            Case: ['SuppliedName'],
            Contact: ['FirstName', 'LastName', 'Email', 'Phone', 'Title'],
          },
        }),
        OPTIONS,
      );
      return {
        elsewhere: verified.objects.find((o) => o.objectApiName === 'Contact')!.elsewhere,
        sendersApart: verified.sendersApart,
        found: verified.totals.foundElsewhere,
        toReadAgain: verified.totals.toReadAgain,
      };
    };

    expect(await verify('ama.mensah@corp-sample.example')).toEqual({
      elsewhere: [{ fieldApiName: 'Description', as: 'name', records: 1, ids: [TARGET_1] }],
      sendersApart: undefined,
      found: 1,
      toReadAgain: undefined,
    });
    expect(await verify('contact@corp-sample.example')).toEqual({
      elsewhere: [],
      sendersApart: 1,
      found: 0,
      // No address says it is theirs: it is left there, and listed to read again.
      toReadAgain: 1,
    });
  });

  it('reads the copies of an object it anonymized no field of, whose short texts the run read, for the names of the run', async () => {
    const CASE_SOURCE = '500S00000000001AAA';
    const CASE_TARGET = '500T00000000001AAA';
    const fields = [...CONTACT_FIELDS, { name: 'Subject', type: 'string' }];
    const sourceHeld: Record<string, Record<string, unknown>> = {
      ...sourceRows(),
      [CASE_SOURCE]: {
        Id: CASE_SOURCE,
        Subject: 'Refund for Paul Okafor',
        LastModifiedDate: BEFORE_RUN,
      },
    };
    const targetHeld: Record<string, Record<string, unknown>> = {
      ...targetRows(),
      [CASE_TARGET]: { Id: CASE_TARGET, Subject: 'Refund for Paul Okafor' },
    };

    const verified = await verifyCloneMasking(
      { source: orgOf(sourceHeld, { fields }), target: orgOf(targetHeld, { fields }) },
      cloneOf({
        mode: 'everything',
        records: [
          { objectApiName: 'Contact', ids: [TARGET_1, TARGET_2] },
          { objectApiName: 'Case', ids: [CASE_TARGET] },
        ],
        remapTable: { [SOURCE_1]: TARGET_1, [SOURCE_2]: TARGET_2, [CASE_SOURCE]: CASE_TARGET },
        anonymized: { Contact: ['FirstName', 'LastName', 'Email', 'Phone', 'Title'] },
        shortTexts: { Case: ['Subject'] },
      }),
      OPTIONS,
    );

    const ofCase = verified.objects.find((o) => o.objectApiName === 'Case');
    expect(ofCase?.verified).toBe(1);
    expect(ofCase?.elsewhere).toEqual([
      { fieldApiName: 'Subject', as: 'name', records: 1, ids: [CASE_TARGET] },
    ]);
    // A short text redacted is written as the run writes it: no value left.
    expect(ofCase?.fields).toEqual([
      expect.objectContaining({ fieldApiName: 'Subject', method: 'redact', left: 0 }),
    ]);
    expect(verified.verdict).toBe('left');
  });

  describe('the name of a company of the run, in the texts of the copies tied to it', () => {
    const ACCOUNT = { source: '001S00000000001AAA', target: '001T00000000001AAA' };
    const TIED = { source: '500S00000000001AAA', target: '500T00000000001AAA' };
    const UNTIED = { source: '500S00000000002AAA', target: '500T00000000002AAA' };
    const fields: Record<string, Array<Record<string, unknown>>> = {
      Account: [
        { name: 'Id', type: 'id' },
        { name: 'Name', type: 'string' },
        { name: 'Description', type: 'textarea' },
      ],
      Case: [
        { name: 'Id', type: 'id' },
        { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
        { name: 'OwnerId', type: 'reference', referenceTo: ['User'] },
        { name: 'Subject', type: 'string' },
        { name: 'Team__c', type: 'string' },
      ],
    };
    /** What verifies the copies, whose texts are `text`, and the source's `inSource`. */
    async function verify(
      text: string,
      change: Partial<CloneToVerify> = {},
      team = text,
      inSource = text,
    ) {
      const org = (rows: Record<string, Record<string, unknown>>): ReturnType<typeof orgOf> => ({
        ...orgOf(rows),
        describe: async (object: string) => ({ name: object, fields: fields[object] }),
      });
      const row = (Id: string, AccountId: string | null): Record<string, unknown> => ({
        Id,
        AccountId,
        Subject: text,
        Team__c: team,
        LastModifiedDate: BEFORE_RUN,
      });
      const Name = 'Lumiere Fictive SAS';
      const read = { Subject: inSource };
      const source = org({
        [ACCOUNT.source]: { Id: ACCOUNT.source, Name, Description: inSource },
        [TIED.source]: { ...row(TIED.source, ACCOUNT.source), ...read },
        [UNTIED.source]: { ...row(UNTIED.source, null), ...read },
      });
      const target = org({
        [ACCOUNT.target]: { Id: ACCOUNT.target, Name: 'Summit Group', Description: text },
        [TIED.target]: row(TIED.target, ACCOUNT.target),
        [UNTIED.target]: row(UNTIED.target, null),
      });
      const verified = await verifyCloneMasking(
        { source, target },
        cloneOf({
          mode: 'everything',
          records: [
            { objectApiName: 'Case', ids: [TIED.target, UNTIED.target] },
            { objectApiName: 'Account', ids: [ACCOUNT.target] },
          ],
          remapTable: Object.fromEntries(
            [ACCOUNT, TIED, UNTIED].map((of) => [of.source, of.target]),
          ),
          anonymized: { Account: ['Name', 'Description'] },
          shortTexts: { Case: ['Subject'] },
          ...change,
        }),
        OPTIONS,
      );
      const elsewhere = Object.fromEntries(
        verified.objects.map((object) => [object.objectApiName, object.elsewhere]),
      );
      return { elsewhere, verdict: verified.verdict, source: source.soql };
    }

    it.each(['Lumiere Fictive - renewal', 'LUMIERE FICTIVE SAS - renewal'])(
      'counts it with its legal form or without, the field and the copies named: %s',
      async (text) => {
        const { elsewhere, verdict, source } = await verify(text);

        const left = (fieldApiName: string, id: string) => [
          { fieldApiName, as: 'company', records: 1, ids: [id] },
        ];
        // Neither the case tied to none, nor the text the run copied as read.
        expect(elsewhere).toEqual({
          Case: left('Subject', TIED.target),
          Account: left('Description', ACCOUNT.target),
        });
        expect(verdict).toBe('left');
        // The accounts first, then each object's comparison: the lookups at an object of the run and at people.
        const compared = source.filter((soql) => !TIED_PEOPLE.test(soql));
        expect(compared).toHaveLength(3);
        expect(compared[0]).toMatch(/^SELECT Id, Name FROM Account /);
        expect(compared[1]).toMatch(/^SELECT Id, Subject, AccountId, OwnerId FROM Case /);
      },
    );

    it('counts it where the source’s text did not hold it, and not the made-up one of its copy, read after the case', async () => {
      const real = await verify('Lumiere Fictive - renewal', {}, '', 'Renewal');
      expect(real.elsewhere.Case).toEqual([
        { fieldApiName: 'Subject', as: 'company', records: 1, ids: [TIED.target] },
      ]);
      expect(real.verdict).toBe('left');

      const madeUp = await verify('Summit Group - renewal', {}, '', 'Renewal');
      expect(madeUp.elsewhere).toEqual({ Case: [], Account: [] });
      expect(madeUp.verdict).toBe('clean');
    });

    it.each([
      'https://files.example/Lumiere-Fictive/42',
      'une lumiere fictive',
      'Summit Group - renewal',
    ])('counts nothing the run leaves on purpose or writes: %s', async (text) => {
      const { elsewhere, verdict } = await verify(text);
      expect(elsewhere).toEqual({ Case: [], Account: [] });
      expect(verdict).toBe('clean');
    });

    it.each([
      ['Lumiere Fictive - renewal', 'left'],
      ['Summit Group - renewal', 'clean'],
      // The company of no account the email leads to.
      ['Quorvath - renewal', 'clean'],
    ])('counts it in an email of a case the run left out: %s, %s', async (text, verdict) => {
      const EMAIL = { source: '02sS00000000001AAA', target: '02sT00000000001AAA' };
      const described: typeof fields = {
        ...fields,
        EmailMessage: [
          { name: 'Id', type: 'id' },
          { name: 'ParentId', type: 'reference', referenceTo: ['Case'] },
          { name: 'Subject', type: 'string' },
        ],
      };
      const org = (rows: Record<string, Record<string, unknown>>): ReturnType<typeof orgOf> => ({
        ...orgOf(rows),
        describe: async (object: string) => ({ name: object, fields: described[object] }),
      });
      const email = (Id: string, ParentId: string | null): Record<string, unknown> => ({
        Id,
        ParentId,
        Subject: text,
        LastModifiedDate: BEFORE_RUN,
      });
      const source = org({
        [ACCOUNT.source]: { Id: ACCOUNT.source, Name: 'Lumiere Fictive SAS' },
        [TIED.source]: { Id: TIED.source, AccountId: ACCOUNT.source },
        [EMAIL.source]: email(EMAIL.source, TIED.source),
      });
      const verified = await verifyCloneMasking(
        { source, target: org({ [EMAIL.target]: email(EMAIL.target, null) }) },
        cloneOf({
          mode: 'everything',
          records: [{ objectApiName: 'EmailMessage', ids: [EMAIL.target] }],
          remapTable: { [EMAIL.source]: EMAIL.target },
          anonymized: {},
          shortTexts: { EmailMessage: ['Subject'] },
        }),
        OPTIONS,
      );

      expect(verified.verdict).toBe(verdict);
      expect(verified.objects[0]?.elsewhere).toEqual(
        verdict === 'left'
          ? [{ fieldApiName: 'Subject', as: 'company', records: 1, ids: [EMAIL.target] }]
          : [],
      );
      expect(verified).not.toHaveProperty('peopleNotRead');
      expect(source.soql.filter((soql) => / FROM Case /.test(soql))).toEqual([
        `SELECT Id, AccountId, OwnerId FROM Case WHERE Id IN ('${TIED.source}')`,
      ]);
    });

    it('looks for none in the mode standard, which leaves it in a text', async () => {
      const { elsewhere, source } = await verify('Lumiere Fictive - renewal', { mode: 'standard' });
      expect(elsewhere.Case).toEqual([]);
      expect(source.join(' ')).not.toContain('AccountId');
    });

    /** A part that copied the cases alone: their account was written by the part before, or was there. */
    const linked: Partial<CloneToVerify> = {
      records: [{ objectApiName: 'Case', ids: [TIED.target, UNTIED.target] }],
    };

    it('counts that of an account the run linked and did not copy, whatever the target names it', async () => {
      const { elsewhere, verdict, source } = await verify('Lumiere Fictive - renewal', linked);

      expect(elsewhere).toEqual({
        Case: [{ fieldApiName: 'Subject', as: 'company', records: 1, ids: [TIED.target] }],
      });
      expect(verdict).toBe('left');
      expect(source).toContain(`SELECT Id, Name FROM Account WHERE Id IN ('${ACCOUNT.source}')`);
    });

    it('counts that of an account the run neither copied nor found, its object in no graph', async () => {
      const { elsewhere, verdict } = await verify('Lumiere Fictive - renewal', {
        ...linked,
        remapTable: Object.fromEntries([TIED, UNTIED].map((of) => [of.source, of.target])),
        anonymized: {},
      });

      expect(elsewhere.Case).toHaveLength(1);
      expect(verdict).toBe('left');
    });

    it.each(['Summit Group - renewal', 'une lumiere fictive'])(
      'counts no other name of a case whose account it only linked: %s',
      async (text) => {
        const { elsewhere, verdict } = await verify(text, linked, text, 'Lumiere Fictive SAS');
        expect(elsewhere).toEqual({ Case: [] });
        expect(verdict).toBe('clean');
      },
    );

    it('looks for none of an account whose name the run was told to write as read', async () => {
      const { elsewhere, verdict, source } = await verify('Lumiere Fictive - renewal', {
        ...linked,
        anonymized: { Account: ['Description'] },
      });
      expect(elsewhere).toEqual({ Case: [] });
      expect(verdict).toBe('clean');
      expect(source.join(' ')).not.toContain('FROM Account WHERE Id');
    });

    it.each([
      ['someone chose to keep', [], 'clean'],
      ['nobody was told of', ['Name'], 'left'],
    ] as const)(
      'reads in the describe whether the name its graph does not select is one %s',
      async (_, notNamed, verdict) => {
        const found = await verify('Lumiere Fictive - renewal', {
          ...linked,
          anonymized: {},
          notNamed: { Account: () => [...notNamed] },
        });
        expect(found.verdict).toBe(verdict);
      },
    );
  });

  describe('a name alone, in the texts of a record on the case of its person', () => {
    const TIED = { source: '500S00000000001AAA', target: '500T00000000001AAA' };
    const UNTIED = { source: '500S00000000002AAA', target: '500T00000000002AAA' };
    const comment = (n: number) => ({
      source: `00aS0000000000${n}AAA`,
      target: `00aT0000000000${n}AAA`,
    });
    const ONE = comment(1);
    const OTHER = comment(2);
    const described: Record<string, Array<Record<string, unknown>>> = {
      Contact: CONTACT_FIELDS,
      Case: [
        { name: 'Id', type: 'id' },
        { name: 'ContactId', type: 'reference', referenceTo: ['Contact'] },
        { name: 'Subject', type: 'string' },
      ],
      CaseComment: [
        { name: 'Id', type: 'id' },
        { name: 'ParentId', type: 'reference', referenceTo: ['Case'] },
        { name: 'CommentBody', type: 'textarea' },
      ],
    };

    /**
     * The two comments the verification finds a name in, the case and its
     * contact copied or left out, the fields of the case compared as `cased`;
     * the source does not answer the first read of `refusedOnce`.
     */
    const leftIn = async (
      body: string,
      copied: readonly string[],
      { cased = [], refusedOnce }: { cased?: string[]; refusedOnce?: string } = {},
    ) => {
      const org = (rows: Record<string, Record<string, unknown>>): ReturnType<typeof orgOf> => ({
        ...orgOf(rows),
        describe: async (object: string) => ({ name: object, fields: described[object] }),
      });
      const row = (Id: string, ParentId: string | null) => ({
        Id,
        ParentId,
        CommentBody: body,
        LastModifiedDate: BEFORE_RUN,
      });
      const cases = (side: 'source' | 'target', of: string, other: string) => ({
        [TIED[side]]: { Id: TIED[side], ContactId: of, LastModifiedDate: BEFORE_RUN },
        [UNTIED[side]]: { Id: UNTIED[side], ContactId: other, LastModifiedDate: BEFORE_RUN },
        [ONE[side]]: row(ONE[side], TIED[side]),
        [OTHER[side]]: row(OTHER[side], UNTIED[side]),
      });
      const ids: Record<string, Array<{ source: string; target: string }>> = {
        CaseComment: [ONE, OTHER],
        Case: [TIED, UNTIED],
        Contact: [
          { source: SOURCE_1, target: TARGET_1 },
          { source: SOURCE_2, target: TARGET_2 },
        ],
      };
      const pairs = copied.flatMap((object) => ids[object]!);
      const source = org({ ...sourceRows(), ...cases('source', SOURCE_1, SOURCE_2) });
      let refuses = refusedOnce !== undefined;
      const verified = await verifyCloneMasking(
        {
          source: {
            ...source,
            query: async (soql) => {
              if (!refuses || !soql.includes(` FROM ${String(refusedOnce)} `)) {
                return source.query(soql);
              }
              refuses = false;
              throw Object.assign(new Error('Your query request was running for too long.'), {
                errorCode: 'QUERY_TIMEOUT',
              });
            },
          },
          target: org({ ...targetRows(), ...cases('target', TARGET_1, TARGET_2) }),
        },
        cloneOf({
          mode: 'everything',
          records: copied.map((objectApiName) => ({
            objectApiName,
            ids: ids[objectApiName]!.map(({ target }) => target),
          })),
          remapTable: Object.fromEntries(pairs.map(({ source, target }) => [source, target])),
          anonymized: {
            Contact: ['FirstName', 'LastName'],
            CaseComment: ['CommentBody'],
            Case: cased,
          },
        }),
        OPTIONS,
      );
      return verified.objects
        .find(({ objectApiName }) => objectApiName === 'CaseComment')!
        .elsewhere.flatMap(({ as, ids: at }) => (as === 'name' ? at : []));
    };

    it.each([
      ['copied with their contact', ['CaseComment', 'Case', 'Contact']],
      ['copied without it', ['CaseComment', 'Case']],
      ['left out', ['CaseComment', 'Contact']],
      ['left out with it', ['CaseComment']],
    ])('finds it in a comment, its case %s', async (_, copied) => {
      const { FirstName, LastName } = sourceRows()[SOURCE_1]!;
      expect(await leftIn(`${String(FirstName)} injoignable ce matin`, copied)).toEqual([
        ONE.target,
      ]);
      expect(await leftIn(`Le dossier ${String(LastName)} avance`, copied)).toEqual([ONE.target]);
      expect(await leftIn('Injoignable ce matin', copied)).toEqual([]);
    });

    it.each([
      [['Contact', 'Case', 'CaseComment']],
      [['Contact', 'CaseComment', 'Case']],
      [['Case', 'Contact', 'CaseComment']],
      [['Case', 'CaseComment', 'Contact']],
      [['CaseComment', 'Case', 'Contact']],
      [['CaseComment', 'Contact', 'Case']],
    ])(
      'finds it in a comment, the case compared as well, the copies made as %s',
      async (copied) => {
        const { FirstName } = sourceRows()[SOURCE_1]!;
        expect(
          await leftIn(`${String(FirstName)} injoignable`, copied, { cased: ['Subject'] }),
        ).toEqual([ONE.target]);
        expect(await leftIn('Injoignable ce matin', copied, { cased: ['Subject'] })).toEqual([]);
      },
    );

    it('finds it in a comment the source did not answer the first read of', async () => {
      const { FirstName } = sourceRows()[SOURCE_1]!;
      const text = `${String(FirstName)} injoignable`;
      const refusedOnce = 'CaseComment';
      expect(await leftIn(text, ['Contact', 'CaseComment'], { refusedOnce })).toEqual([ONE.target]);
    });
  });

  describe('the name whoever wrote in gave, in the texts about another message', () => {
    const LEAD = { source: '00QS00000000001AAA', target: '00QT00000000001AAA' };
    const CASES = [1, 2, 3].map((n) => ({
      source: `500S0000000000${n}AAA`,
      target: `500T0000000000${n}AAA`,
    }));
    const fields: Record<string, Array<Record<string, unknown>>> = {
      Lead: [
        { name: 'Id', type: 'id' },
        { name: 'FirstName', type: 'string' },
        { name: 'LastName', type: 'string' },
        { name: 'Description', type: 'textarea' },
      ],
      Case: [
        { name: 'Id', type: 'id' },
        { name: 'SuppliedName', type: 'string' },
        { name: 'Subject', type: 'string' },
        { name: 'Description', type: 'textarea' },
      ],
    };
    /** What one test says of the lead and of the cases, in the source, and in the copies where they differ. */
    interface Said {
      lead?: string;
      supplied?: Array<string | null>;
      subjects?: string[];
      bodies?: string[];
      inTarget?: { lead?: string; subjects?: string[]; bodies?: string[] };
      person?: { FirstName: string; LastName: string };
    }
    /** Verify a clone of a lead and of three cases of a web form, the first opened by Zoe Bell. */
    async function verify(
      said: Said,
      change: Partial<CloneToVerify> = {},
      options: Partial<Parameters<typeof verifyCloneMasking>[2]> = {},
    ) {
      const org = (rows: Record<string, Record<string, unknown>>): ReturnType<typeof orgOf> => ({
        ...orgOf(rows),
        describe: async (object: string) => ({ name: object, fields: fields[object] }),
      });
      const supplied = said.supplied ?? ['Zoe Bell', null, null];
      const casesOf = (
        side: 'source' | 'target',
        { subjects, bodies }: Pick<Said, 'subjects' | 'bodies'>,
      ): Array<[string, Record<string, unknown>]> =>
        CASES.map((of, at) => [
          of[side],
          {
            Id: of[side],
            // The run empties the name a web form gave.
            SuppliedName: side === 'source' ? (supplied[at] ?? null) : null,
            Subject: subjects?.[at] ?? 'Refund',
            Description: bodies?.[at] ?? 'Sent from the site.',
            LastModifiedDate: BEFORE_RUN,
          },
        ]);
      const person = said.person ?? { FirstName: 'Paul', LastName: 'Okafor' };
      const lead = said.lead ?? 'Met at the fair.';
      return verifyCloneMasking(
        {
          source: org({
            [LEAD.source]: { Id: LEAD.source, ...person, Description: lead },
            ...Object.fromEntries(casesOf('source', said)),
          }),
          target: org({
            [LEAD.target]: {
              Id: LEAD.target,
              FirstName: 'Robin',
              LastName: 'Vale',
              Description: said.inTarget?.lead ?? lead,
            },
            ...Object.fromEntries(casesOf('target', { ...said, ...said.inTarget })),
          }),
        },
        cloneOf({
          mode: 'everything',
          records: [
            { objectApiName: 'Lead', ids: [LEAD.target] },
            { objectApiName: 'Case', ids: CASES.map(({ target }) => target) },
          ],
          remapTable: Object.fromEntries([LEAD, ...CASES].map((of) => [of.source, of.target])),
          anonymized: {
            Lead: ['FirstName', 'LastName', 'Description'],
            Case: ['SuppliedName', 'Description'],
          },
          shortTexts: { Case: ['Subject'] },
          ...change,
        }),
        { ...OPTIONS, ...options },
      );
    }
    /** The texts to read again, per object. */
    const toRead = (verified: Awaited<ReturnType<typeof verify>>): unknown =>
      Object.fromEntries(
        verified.objects.flatMap(({ objectApiName, toReadAgain }) =>
          toReadAgain ? [[objectApiName, toReadAgain]] : [],
        ),
      );

    it.each<[string, Said, unknown]>([
      [
        'a lead’s description',
        { lead: 'Zoe Bell asked for a quote.' },
        {
          Lead: [{ fieldApiName: 'Description', as: 'sender', records: 1, ids: [LEAD.target] }],
        },
      ],
      [
        'the web body of another case',
        { bodies: ['Hello', 'My colleague BELL Zoé wrote to you.'] },
        {
          Case: [
            { fieldApiName: 'Description', as: 'sender', records: 1, ids: [CASES[1]!.target] },
          ],
        },
      ],
      [
        'the subject of another case',
        { subjects: ['Refund', 'Refund', 'Zoe Bell agrees'] },
        {
          Case: [{ fieldApiName: 'Subject', as: 'sender', records: 1, ids: [CASES[2]!.target] }],
        },
      ],
    ])(
      'lists %s that holds it to read again, no record of the run being its holder',
      async (_where, said, expected) => {
        const verified = await verify(said);

        expect(toRead(verified)).toEqual(expected);
        expect(verified.totals.toReadAgain).toBe(1);
        // No value left: the run looks for that name in the texts about its message alone.
        expect(verified.objects.flatMap(({ elsewhere }) => elsewhere)).toEqual([]);
        expect(verified.totals.foundElsewhere).toBe(0);
        expect(verified.verdict).toBe('clean');
        expect(JSON.stringify(verified)).not.toMatch(/zoe|bell/i);
      },
    );

    it('keeps the verdict clean on the name of a tool one case was opened under, "Install Microsoft Teams" listed to read again', async () => {
      const verified = await verify({
        supplied: ['Microsoft Teams', 'Customer Service', null],
        subjects: ['Refund', 'Install Microsoft Teams', 'The teams of Microsoft'],
        lead: 'Sent by our customer service.',
      });

      expect(verified.verdict).toBe('clean');
      // A service's name is no one's: the run looks for it nowhere, and no text is listed for it.
      expect(toRead(verified)).toEqual({
        Case: [{ fieldApiName: 'Subject', as: 'sender', records: 1, ids: [CASES[1]!.target] }],
      });
    });

    it('counts as a value left, and lists nowhere else, the name in a text about its own message, or one a record of the run holds', async () => {
      const own = await verify({ bodies: ['Zoe Bell wrote this.'] });
      expect(own.verdict).toBe('left');
      expect(own.totals.foundElsewhere).toBe(1);
      expect(toRead(own)).toEqual({});
      expect(own.totals.toReadAgain).toBeUndefined();

      const lead = await verify({
        person: { FirstName: 'Zoé', LastName: 'Bell' },
        subjects: ['Refund', 'Zoe Bell agrees'],
      });
      expect(lead.verdict).toBe('left');
      expect(lead.totals.foundElsewhere).toBe(1);
      expect(toRead(lead)).toEqual({});
    });

    it('does not list a name the source’s text did not hold and a copy holds, the made-up one the run wrote there', async () => {
      // The lead's copy drew the very name of whoever opened the first case.
      const said: Said = { supplied: ['Robin Vale'], subjects: ['Refund', 'Paul Okafor agrees'] };
      const written = await verify({
        ...said,
        inTarget: { subjects: ['Refund', 'Robin Vale agrees'] },
      });
      expect(written.verdict).toBe('clean');
      expect(toRead(written)).toEqual({});

      // One no copy holds came since.
      const added: Said = {
        bodies: ['Hello', 'Sent from the site.'],
        inTarget: { bodies: ['Hello', 'Zoe Bell called.'] },
      };
      const since = await verify(added);
      expect(since.verdict).toBe('clean');
      expect(since.totals.toReadAgain).toBe(1);
      // A run that took up another wrote names no copy holds.
      expect(toRead(await verify(added, { takenUp: true }))).toEqual({});
    });

    it('lists the words that may be the name of a person of the run or a sentence’s, and counts a name for sure', async () => {
      const said: Said = {
        person: { FirstName: 'Mark', LastName: 'Stone' },
        supplied: [],
        subjects: ['Refund', 'please mark stone as delivered'],
      };
      const verified = await verify(said);
      expect(toRead(verified)).toEqual({
        Case: [{ fieldApiName: 'Subject', as: 'words', records: 1, ids: [CASES[1]!.target] }],
      });
      expect(verified.totals.foundElsewhere).toBe(0);
      expect(verified.verdict).toBe('clean');

      const left = await verify({ ...said, subjects: ['Refund', 'with mark stone, by phone'] });
      expect(toRead(left)).toEqual({});
      expect(left.verdict).toBe('left');
    });

    it.each(['<p>the waters rose</p>', '<p>The waters rose&nbsp;by 3 cm</p>'])(
      'lists the words the run leaves in a rich text, and counts no name there: %s',
      async (text) => {
        const verified = await verify({
          person: { FirstName: 'Rose', LastName: 'Waters' },
          supplied: [],
          subjects: ['Refund', text],
        });
        expect(toRead(verified)).toEqual({
          Case: [{ fieldApiName: 'Subject', as: 'words', records: 1, ids: [CASES[1]!.target] }],
        });
        expect(verified.objects.flatMap(({ elsewhere }) => elsewhere)).toEqual([]);
        expect(verified.verdict).toBe('clean');
      },
    );

    it('counts every text it lists, and names the first records alone', async () => {
      const verified = await verify(
        { supplied: [null, null, 'Zoe Bell'], bodies: ['Zoe Bell agrees', 'Zoe Bell, again'] },
        {},
        { idsShown: 1 },
      );

      expect(toRead(verified)).toEqual({
        Case: [{ fieldApiName: 'Description', as: 'sender', records: 2, ids: [CASES[0]!.target] }],
      });
      expect(verified.totals.toReadAgain).toBe(2);
    });

    it('lists none in the mode standard, which counts the name wherever it is', async () => {
      const verified = await verify(
        { subjects: ['Refund', 'Zoe Bell agrees'] },
        { mode: 'standard', shortTexts: {}, anonymized: { Case: ['SuppliedName'] } },
      );

      expect(verified.verdict).toBe('left');
      expect(toRead(verified)).toEqual({});
    });
  });

  describe('a source SandForge anonymized before, its names drawn from the names the copies take', () => {
    /** Contact's standard fields as a real org describes them, its composed Name among them. */
    const realContact = (): typeof CONTACT_FIELDS => {
      const contact = realDescribe('Contact');
      if (!contact) throw new Error('The catalogue holds no describe of Contact');
      return Object.entries(contact.fields).map(([name, [type, ...flags]]) => ({
        name,
        type: type ?? '',
        createable: flags.includes('create'),
        updateable: flags.includes('update'),
      }));
    };
    /** Two contacts of a sandbox anonymized before: their names are pseudonyms. */
    const source = (): Record<string, Record<string, unknown>> => ({
      [SOURCE_1]: {
        Id: SOURCE_1,
        FirstName: 'Avery',
        LastName: 'Lane',
        LastModifiedDate: BEFORE_RUN,
      },
      [SOURCE_2]: {
        Id: SOURCE_2,
        FirstName: 'Robin',
        LastName: 'Hale',
        LastModifiedDate: BEFORE_RUN,
      },
    });
    /** The copies: the first drew the name the second contact held, as the org composes its Name. */
    const copies = (): Record<string, Record<string, unknown>> => ({
      [TARGET_1]: { Id: TARGET_1, FirstName: 'Robin', LastName: 'Hale', Name: 'Robin Hale' },
      [TARGET_2]: { Id: TARGET_2, FirstName: 'Kim', LastName: 'Park', Name: 'Kim Park' },
    });
    const clone = cloneOf({ anonymized: { Contact: ['FirstName', 'LastName'] } });

    it('finds no value left in the copies of three hundred people: names, companies and cities', async () => {
      const fields = ['FirstName', 'LastName', 'Company', 'MailingCity'].map((name) => ({
        name,
        type: 'string',
      }));
      const known = [{ name: 'Id', type: 'id' }, ...fields];
      const idOf = (org: string, at: number): string =>
        `00Q${org}${String(at).padStart(11, '0')}AAA`;
      /** The leads as a clone writes them, from their source. */
      const cloned = (rows: Record<string, unknown>[]): Record<string, unknown>[] =>
        new ForgeAnonymizer().anonymize({
          objectApiName: 'Lead',
          records: rows,
          sourceIds: rows.map((row) => String(row.Id)),
          fields,
          methods: { name: 'fake', address: 'fake', other: 'fake' },
          everything: true,
        });
      const people = Array.from({ length: 300 }, (_, at) => ({
        Id: idOf('S', at),
        FirstName: 'Jeanne',
        LastName: 'Martinez',
        Company: 'Corp Sample',
        MailingCity: 'Lyon',
      }));
      const before = cloned(people);
      const after = cloned(before).map((row, at) => ({ ...row, Id: idOf('T', at) }));
      const byId = (rows: Record<string, unknown>[]) =>
        Object.fromEntries(rows.map((row) => [String(row.Id), row]));

      const verified = await verifyCloneMasking(
        {
          source: orgOf(byId(before), { fields: known }),
          target: orgOf(byId(after), { fields: known }),
        },
        cloneOf({
          records: [{ objectApiName: 'Lead', ids: after.map((row) => row.Id) }],
          remapTable: Object.fromEntries(
            before.map((row, at) => [String(row.Id), idOf('T', at)] as const),
          ),
          anonymized: { Lead: fields.map(({ name }) => name) },
          mode: 'everything',
        }),
        OPTIONS,
      );

      expect(after[0]).not.toMatchObject({ FirstName: before[0]?.FirstName });
      expect(verified.objects[0]?.fields.map(({ compared, left }) => ({ compared, left }))).toEqual(
        fields.map(() => ({ compared: 300, left: 0 })),
      );
      expect(verified.verdict).toBe('clean');
    });

    it('reads no field nobody writes for a name of the run: the Name the org composes of the copy’s', async () => {
      const fields = realContact();
      const verified = await verifyCloneMasking(
        { source: orgOf(source(), { fields }), target: orgOf(copies(), { fields }) },
        clone,
        OPTIONS,
      );

      expect(verified.objects[0]!.elsewhere).toEqual([]);
      expect(verified.verdict).toBe('clean');
    });

    it('reads no field nobody writes for a name of the run where the copy’s pseudonym cannot answer: its first and last name not read in the target', async () => {
      // The target gives neither name field to the user who verifies: the
      // copy's pseudonym is not known, and only the guard on the fields
      // someone writes keeps its composed Name, another contact's, out.
      const target = realContact().filter(
        (field) => field.name !== 'FirstName' && field.name !== 'LastName',
      );
      const copied = orgOf(copies(), { fields: target });
      const verified = await verifyCloneMasking(
        { source: orgOf(source(), { fields: realContact() }), target: copied },
        clone,
        OPTIONS,
      );

      const read = copied.soql.join(' ');
      expect(read).toMatch(/\bName\b/);
      expect(read).not.toMatch(/\bFirstName\b|\bLastName\b/);
      expect(verified.objects[0]!.elsewhere).toEqual([]);
      expect(verified.verdict).not.toBe('left');
    });

    it('does not count the copy’s own pseudonym in a text the run wrote it in', async () => {
      // The pass over short texts wrote the copy's name where the source's stood.
      const rows = copies();
      rows[TARGET_1]!.Title = 'Robin Hale';
      const verified = await verifyCloneMasking(
        { source: orgOf(source()), target: orgOf(rows) },
        clone,
        OPTIONS,
      );

      expect(verified.objects[0]!.elsewhere).toEqual([]);
      expect(verified.verdict).toBe('clean');
    });

    it('does not count the pseudonym of another copy the run wrote in a text, which the source did not hold there', async () => {
      // Jo's note named Avery Lane, whose copy drew the name of the second contact.
      const third = { source: '003S00000000003AAA', target: '003T00000000003AAA' };
      const verify = (inSource: string, modified: string) =>
        verifyCloneMasking(
          {
            source: orgOf({
              ...source(),
              [third.source]: {
                Id: third.source,
                FirstName: 'Jo',
                LastName: 'Vance',
                Description: inSource,
                LastModifiedDate: modified,
              },
            }),
            target: orgOf({
              ...copies(),
              [third.target]: {
                Id: third.target,
                FirstName: 'Sam',
                LastName: 'Birch',
                Description: 'Met Robin Hale',
              },
            }),
          },
          cloneOf({
            mode: 'everything',
            records: [{ objectApiName: 'Contact', ids: [TARGET_1, TARGET_2, third.target] }],
            remapTable: {
              [SOURCE_1]: TARGET_1,
              [SOURCE_2]: TARGET_2,
              [third.source]: third.target,
            },
            anonymized: { Contact: ['FirstName', 'LastName', 'Description'] },
          }),
          OPTIONS,
        );

      const written = await verify('Met Avery Lane', BEFORE_RUN);
      expect(written.objects[0]!.elsewhere).toEqual([]);
      expect(written.verdict).toBe('clean');

      const left = [{ fieldApiName: 'Description', as: 'name', records: 1, ids: [third.target] }];
      expect((await verify('Met Robin Hale', BEFORE_RUN)).objects[0]!.elsewhere).toEqual(left);
      // Changed since the run read it: what the source held then is not known.
      const since = await verify('Met Avery Lane', '2026-12-01T11:00:00.000Z');
      expect(since.objects[0]!.elsewhere).toEqual(left);
    });

    it('counts a name of the run a copy’s text holds, the source’s did not, and no copy holds: written there since', async () => {
      const verify = (inTarget: string) => {
        const held = source();
        held[SOURCE_1] = { ...held[SOURCE_1], Description: 'Prefers to be called.' };
        const rows = copies();
        rows[TARGET_1]!.Description = inTarget;
        return verifyCloneMasking(
          { source: orgOf(held), target: orgOf(rows) },
          cloneOf({
            mode: 'everything',
            anonymized: { Contact: ['FirstName', 'LastName', 'Description'] },
          }),
          OPTIONS,
        );
      };

      // The second contact is Robin Hale, whose name the first copy drew.
      const pseudonym = await verify('Seen with Kim Park, then Robin Hale');
      expect(pseudonym.objects[0]!.elsewhere).toEqual([]);
      expect(pseudonym.verdict).toBe('clean');

      const own = await verify('Seen with Avery Lane');
      expect(own.verdict).toBe('left');
    });

    it('counts a real name written in a text of a copy since the run, of someone the source’s text did not name', async () => {
      const rows = copies();
      rows[TARGET_1] = {
        ...rows[TARGET_1],
        FirstName: 'Sam',
        LastName: 'Birch',
        Name: 'Sam Birch',
      };
      rows[TARGET_1]!.Description = 'Seen with Robin Hale';
      const held = source();
      held[SOURCE_1] = { ...held[SOURCE_1], Description: 'Prefers to be called.' };
      const verified = await verifyCloneMasking(
        { source: orgOf(held), target: orgOf(rows) },
        cloneOf({
          mode: 'everything',
          anonymized: { Contact: ['FirstName', 'LastName', 'Description'] },
        }),
        OPTIONS,
      );

      expect(verified.objects[0]!.elsewhere).toEqual([
        { fieldApiName: 'Description', as: 'name', records: 1, ids: [TARGET_1] },
      ]);
      expect(verified.verdict).toBe('left');
    });

    it('does not count a made-up name no copy holds, where a run taken up wrote it over one of the source’s, unless a real one came beside it', async () => {
      // The run taken up gave the second contact another name than the first
      // part had, and it is the third one's: the source was anonymized before.
      const third = { source: '003S00000000003AAA', target: '003T00000000003AAA' };
      const verify = (inSource: string, inTarget: string, takenUp = true) =>
        verifyCloneMasking(
          {
            source: orgOf({
              ...source(),
              [SOURCE_1]: { ...source()[SOURCE_1], Description: inSource },
              [third.source]: { Id: third.source, FirstName: 'Jo', LastName: 'Vance' },
            }),
            target: orgOf({
              ...copies(),
              [TARGET_1]: { ...copies()[TARGET_1], Description: inTarget },
              [third.target]: { Id: third.target, FirstName: 'Sam', LastName: 'Birch' },
            }),
          },
          cloneOf({
            mode: 'everything',
            records: [{ objectApiName: 'Contact', ids: [TARGET_1, TARGET_2, third.target] }],
            remapTable: {
              [SOURCE_1]: TARGET_1,
              [SOURCE_2]: TARGET_2,
              [third.source]: third.target,
            },
            anonymized: { Contact: ['FirstName', 'LastName', 'Description'] },
            ...(takenUp ? { takenUp } : {}),
          }),
          OPTIONS,
        );

      const written = await verify('Robin Hale called.', 'Jo Vance called.');
      expect(written.objects[0]!.elsewhere).toEqual([]);
      expect(written.verdict).toBe('clean');

      const left = [{ fieldApiName: 'Description', as: 'name', records: 1, ids: [TARGET_1] }];
      // The name of the third copy stands for the one the source held, and a real one came beside it.
      const beside = await verify('Robin Hale called.', 'Sam Birch called, then Jo Vance.');
      expect(beside.objects[0]!.elsewhere).toEqual(left);
      const added = await verify('Prefers mail.', 'Jo Vance called.');
      expect(added.objects[0]!.elsewhere).toEqual(left);
      // A run of one go wrote on a copy every name it wrote in a text.
      const oneGo = await verify('Robin Hale called.', 'Jo Vance called.', false);
      expect(oneGo.objects[0]!.elsewhere).toEqual(left);
    });

    it('counts a generic contact’s name in another copy’s text, the field and the copies named', async () => {
      // "Customer Service" may be a team: the verdict counts it, the field says where.
      const rows = copies();
      rows[TARGET_2]!.Title = 'Customer Service desk';
      const held = source();
      held[SOURCE_1] = { ...held[SOURCE_1], FirstName: 'Customer', LastName: 'Service' };
      const verified = await verifyCloneMasking(
        { source: orgOf(held), target: orgOf(rows) },
        clone,
        OPTIONS,
      );

      expect(verified.objects[0]!.elsewhere).toEqual([
        { fieldApiName: 'Title', as: 'name', records: 1, ids: [TARGET_2] },
      ]);
      expect(verified.verdict).toBe('left');
    });
  });

  it('leaves out, all the same, an object the record names as anonymized of no field', async () => {
    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(targetRows()) },
      cloneOf({
        records: [
          { objectApiName: 'Contact', ids: [TARGET_1, TARGET_2] },
          { objectApiName: 'Opportunity', ids: ['006T00000000001AAA'] },
        ],
        fieldsNotRecorded: [],
      }),
      OPTIONS,
    );

    expect(verified.objects.map((o) => o.objectApiName)).toEqual(['Contact']);
    expect(verified.verdict).toBe('clean');
  });
});

describe('anonymizedOfRun', () => {
  it('adds to what the graph selected what the run named as it wrote its rows, each field once', () => {
    expect(
      anonymizedOfRun({ Contact: ['Email', 'LastName'] }, [
        { objectApiName: 'Contact', fields: ['LastName', 'Phone'] },
        { objectApiName: 'Invoice__c', fields: ['Billing_Email__c'] },
        { objectApiName: 'Asset', fields: [] },
      ]),
    ).toEqual({
      Contact: ['Email', 'LastName', 'Phone'],
      Invoice__c: ['Billing_Email__c'],
    });
  });

  it('keeps what the graph selected when the record names nothing of the write', () => {
    expect(anonymizedOfRun({ Contact: ['Email'] }, undefined)).toEqual({ Contact: ['Email'] });
  });
});

describe('objectsNoNodeKnows', () => {
  it('names the objects of the records no node of the graph knows the fields of, each once', () => {
    const graph = {
      nodes: [
        { objectApiName: 'Contact', included: true, fieldCount: 10, piiFields: [] },
        { objectApiName: 'Opportunity', included: true, fieldCount: 8, piiFields: [] },
        { objectApiName: 'Lead', included: true, fieldCount: 0, piiFields: [] },
      ],
    } as unknown as ForgeGraph;

    expect(
      objectsNoNodeKnows(graph, [
        { objectApiName: 'Contact', ids: [TARGET_1] },
        { objectApiName: 'Opportunity', ids: ['006T00000000001AAA'] },
        { objectApiName: 'Lead', ids: ['00QT00000000001AAA'] },
        { objectApiName: 'Invoice__c', ids: ['a01T00000000001AAA'] },
        { objectApiName: 'Invoice__c', ids: ['a01T00000000002AAA'] },
      ]),
    ).toEqual(['Lead', 'Invoice__c']);
  });
});

describe('anonymizedFieldsOfGraph', () => {
  it('names the fields selected on each node that knows its fields, and nothing of the others', () => {
    const node = (change: Partial<ForgeGraphNode>): ForgeGraphNode =>
      ({
        objectApiName: 'Contact',
        included: true,
        fieldCount: 10,
        piiFields: [],
        anonymizeFields: [],
        ...change,
      }) as ForgeGraphNode;
    const graph = {
      nodes: [
        node({ objectApiName: 'Contact', anonymizeFields: ['Email', 'LastName', 'Email'] }),
        node({ objectApiName: 'Account', included: false, anonymizeFields: ['Phone'] }),
        node({ objectApiName: 'Case', anonymizeFields: [] }),
        node({ objectApiName: 'Lead', fieldCount: 0, anonymizeFields: ['Email'] }),
      ],
    } as unknown as ForgeGraph;

    expect(anonymizedFieldsOfGraph(graph)).toEqual({
      Contact: ['Email', 'LastName'],
      Account: ['Phone'],
    });
  });
});

describe('cloneMaskingAuditDetails', () => {
  it('keeps the counts of a verification for the audit trail, never a record id', async () => {
    const rows = targetRows();
    rows[TARGET_2]!.Title = 'Manager';
    const verified = await verifyCloneMasking(
      { source: orgOf(sourceRows()), target: orgOf(rows) },
      cloneOf(),
      OPTIONS,
    );

    const details = cloneMaskingAuditDetails(verified);

    expect(details).toEqual({
      verified: 2,
      valuesLeft: 1,
      foundElsewhere: 0,
      reachable: 0,
      toReadAgain: 0,
      recordsGone: 0,
      recordsNotRead: 0,
      changedInSource: 0,
      requests: 4,
    });
    expect(JSON.stringify(details)).not.toContain(TARGET_2.slice(0, 15));
  });
});
