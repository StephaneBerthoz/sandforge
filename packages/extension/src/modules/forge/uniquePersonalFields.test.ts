import { describe, it, expect } from 'vitest';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import {
  DistinctPseudonyms,
  KeysAsRead,
  anonymizedRepeat,
  collisionGapOf,
  contactPointsDrawn,
  graphWithoutUpsertKeys,
  keyedFieldOf,
  keysAsReadOf,
  keysAsReadSummaryLines,
  notLinkedNote,
  personalExternalIds,
  personalFieldsWithKeys,
  personalUpsertKeysOf,
  refusedOnAValueWritten,
  upsertKeyOfRows,
  upsertKeyValue,
  writtenByTheRun,
  writtenFieldFacts,
  upsertKeysAsReadLines,
  unnamedRefusalNote,
  writtenUnderAnUnnamedRefusal,
  type KeyedField,
  type UpsertCandidate,
} from './uniquePersonalFields.js';
import { fictionalNumberNote } from './fictionalNumberLink.js';
import { waysToWriteApart } from './refusalWaysOut.js';
import type { BatchWriteResult } from './stages/BatchWriter.js';
import type { ForgeGraphNode } from '@sandforge/shared';

const detector = new PIIDetector();
const detect = (fields: ReadonlyArray<KeyedField>): string[] =>
  personalFieldsByApiName(detector, fields);

describe('personalFieldsWithKeys', () => {
  it('names a key the detector sets aside once told it is one, as discovery read it before', () => {
    const fields: KeyedField[] = [
      { name: 'Customer_SSN__c', type: 'string', unique: true },
      { name: 'NIR__c', type: 'string', externalId: true },
      { name: 'Contact_Prenom__c', type: 'string', externalId: true, unique: true },
      { name: 'Order_Key__c', type: 'string', externalId: true, unique: true },
      { name: 'Customer_SSN_Copy__c', type: 'string' },
    ];

    // Told of the keys, the detector leaves the first three out.
    expect(detect(fields)).toEqual(['Customer_SSN_Copy__c']);
    expect(personalFieldsWithKeys(detect, fields)).toEqual([
      'Customer_SSN__c',
      'NIR__c',
      'Contact_Prenom__c',
      'Customer_SSN_Copy__c',
    ]);
  });

  it('tells the detector which fields are keys, and asks it once when none is', () => {
    const told: Array<ReadonlyArray<KeyedField>> = [];
    const spy = (fields: ReadonlyArray<KeyedField>): string[] => {
      told.push(fields);
      return [];
    };

    personalFieldsWithKeys(spy, [{ name: 'Name', type: 'string' }]);
    expect(told).toHaveLength(1);

    told.length = 0;
    personalFieldsWithKeys(spy, [
      { name: 'Name', type: 'string' },
      { name: 'Key__c', type: 'string', externalId: true },
    ]);
    expect(told).toEqual([
      [
        { name: 'Name', type: 'string' },
        { name: 'Key__c', type: 'string', externalId: true },
      ],
      [{ name: 'Key__c', type: 'string' }],
    ]);
  });
});

describe('personalExternalIds', () => {
  const fields = [
    { name: 'Customer_SSN__c', externalId: true, createable: true },
    { name: 'Legacy_Key__c', externalId: true, createable: false },
    { name: 'Renamed_Key__c', externalId: true, createable: true },
    { name: 'LastName', createable: true },
  ];

  it('names the personal External IDs the writer may upsert by, and only those', () => {
    expect(
      personalExternalIds(
        ['Customer_SSN__c', 'Legacy_Key__c', 'Renamed_Key__c', 'LastName'],
        fields,
        { Renamed_Key__c: 'Other_Key__c' },
      ),
    ).toEqual(['Customer_SSN__c']);
  });

  it('names them per object before the run, and leaves out of what it anonymized those it wrote as read', async () => {
    const graph = {
      nodes: [
        {
          objectApiName: 'Contact',
          included: true,
          anonymizeFields: ['Customer_SSN__c', 'LastName'],
        },
        { objectApiName: 'Account', included: true, anonymizeFields: ['Name'] },
        // Left out of the run, or its describe refused: no key named.
        { objectApiName: 'Lead', included: false, anonymizeFields: ['Customer_SSN__c'] },
        { objectApiName: 'Case', included: true, anonymizeFields: ['Customer_SSN__c'] },
      ] as ForgeGraphNode[],
    };
    const described: Record<string, readonly UpsertCandidate[]> = {
      Contact: fields,
      Account: [{ name: 'Name' }],
      Lead: fields,
    };
    const keys = await personalUpsertKeysOf(graph, async (object) => {
      const known = described[object];
      if (!known) throw new Error('NOT_FOUND');
      return known;
    });

    expect(keys).toEqual([{ objectApiName: 'Contact', field: 'Customer_SSN__c' }]);
    // A field --map renames is no key.
    expect(
      await personalUpsertKeysOf(graph, async () => fields, {
        Contact: { Customer_SSN__c: 'SSN__c' },
      }),
    ).toEqual([{ objectApiName: 'Case', field: 'Customer_SSN__c' }]);
    expect(upsertKeysAsReadLines(keys, 'target-org')).toEqual([
      'anonymize: Contact.Customer_SSN__c: personal, written as read on every row --upsert ' +
        'sends by it, those target-org does not hold yet among them — when no External ID that is ' +
        'not personal keys them —, anonymized on the rest',
    ]);
    expect(upsertKeysAsReadLines([], 'target-org')).toEqual([]);

    // What the run wrote as read leaves what it says it anonymized.
    const written = [{ objectApiName: 'Contact', fields: ['Customer_SSN__c'] }];
    expect(keysAsReadOf(written)).toEqual({ keysAsRead: { Contact: ['Customer_SSN__c'] } });
    expect(keysAsReadOf([])).toEqual({});
    expect(keysAsReadOf(undefined)).toEqual({});
    const stripped = graphWithoutUpsertKeys(graph, written);
    expect(stripped.nodes.map((n) => n.anonymizeFields)).toEqual([
      ['LastName'],
      ['Name'],
      ['Customer_SSN__c'],
      ['Customer_SSN__c'],
    ]);
    // A node with no key is handed back as it came, and the graph with no key too.
    expect(stripped.nodes[1]).toBe(graph.nodes[1]);
    expect(graphWithoutUpsertKeys(graph, [])).toBe(graph);
    expect(graphWithoutUpsertKeys(graph)).toBe(graph);
    expect(keysAsReadSummaryLines(written)).toEqual([
      "written as read: Contact.Customer_SSN__c (personal: the key the upsert matched the target's records by)",
    ]);
    expect(keysAsReadSummaryLines(written, true)).toEqual([
      "would be written as read: Contact.Customer_SSN__c (personal: the key the upsert would match the target's records by)",
    ]);
    expect(keysAsReadSummaryLines(undefined)).toEqual([]);
  });
});

describe('upsertKeyOfRows', () => {
  const rows = [
    { A__c: 'a1', B__c: 'b1', C__c: 'c1' },
    { A__c: 'a1', B__c: 'b2', C__c: 'c2' },
    { A__c: 'a3', B__c: '', C__c: 'c3' },
  ];

  it('takes the first candidate, in the order given, whose value every row holds once', () => {
    expect(upsertKeyOfRows(['A__c', 'B__c', 'C__c'], rows)).toEqual({ key: 'C__c' });
    expect(upsertKeyOfRows(['A__c', 'B__c'], rows)).toEqual({ why: 'none-unique' });
    expect(upsertKeyOfRows([], rows)).toEqual({ why: 'no-candidate' });
  });

  it('takes, of a node read a page at a time, the first unique over the table, or inserts the page', () => {
    const sent = new Set(['c9']);
    const table = { unique: new Set(['B__c', 'C__c']), sent };
    expect(upsertKeyOfRows(['C__c', 'B__c'], rows, table)).toEqual({ key: 'C__c' });
    // The first unique over the table is the key, and its page goes by it or by none.
    expect(upsertKeyOfRows(['B__c', 'C__c'], rows, table)).toEqual({
      why: 'empty-or-repeated',
      field: 'B__c',
    });
    sent.add('c2');
    expect(upsertKeyOfRows(['C__c'], rows, table)).toEqual({ why: 'sent-before', field: 'C__c' });
    expect(upsertKeyOfRows(['A__c'], rows, table)).toEqual({ why: 'none-unique-over-the-table' });
    expect(upsertKeyOfRows([], rows, table)).toEqual({ why: 'no-candidate' });
    // Nothing is noted as sent: the writer notes what it sends.
    expect([...sent]).toEqual(['c9', 'c2']);
  });

  it('takes a number as it takes a text, each told by its digits', () => {
    const numbered = [{ N__c: 1001 }, { N__c: 1002 }];
    expect(upsertKeyOfRows(['N__c'], numbered)).toEqual({ key: 'N__c' });
    expect(upsertKeyOfRows(['N__c'], [{ N__c: 1001 }, { N__c: 1001 }])).toEqual({
      why: 'none-unique',
    });
    const table = { unique: new Set(['N__c']), sent: new Set(['1002']) };
    expect(upsertKeyOfRows(['N__c'], numbered, table)).toEqual({
      why: 'sent-before',
      field: 'N__c',
    });
  });

  it('takes a 0 as any number, each value once, and no key from an empty value or one of another kind', () => {
    expect(upsertKeyOfRows(['N__c'], [{ N__c: 0 }, { N__c: 1 }])).toEqual({ key: 'N__c' });
    expect(upsertKeyOfRows(['N__c'], [{ N__c: 0 }, { N__c: 0 }])).toEqual({ why: 'none-unique' });
    expect([null, '', true, Number.NaN].map(upsertKeyValue)).toEqual(Array(4).fill(undefined));
    expect([0, '0'].map(upsertKeyValue)).toEqual(['0', '0']);
  });
});

describe('KeysAsRead', () => {
  const ssn = { name: 'Customer_SSN__c', externalId: true, createable: true };
  const legacy = { name: 'Legacy_Id__c', externalId: true, createable: true };
  const creatable = new Set(['Customer_SSN__c', 'Legacy_Id__c', 'LastName']);
  const rows = [
    { Customer_SSN__c: '123-45-6789', Legacy_Id__c: 'L-1' },
    { Customer_SSN__c: '987-65-4321', Legacy_Id__c: 'L-2' },
  ];

  it('chooses an External ID that is not personal first, whatever the alphabet says, and writes no personal one as read', () => {
    const keys = new KeysAsRead();
    const page = keys.page('Contact', { upserts: true, creatable });

    expect(page.keyAsRead(['Customer_SSN__c'], rows, [ssn, legacy], {})).toBeUndefined();
    expect(page.writes()).toEqual({});
    expect(keys.report()).toEqual({});
  });

  it('writes the personal key as read when no other keys the rows, tells the writer, and names it', () => {
    const keys = new KeysAsRead();
    const repeated = rows.map((row) => ({ ...row, Legacy_Id__c: 'L-1' }));
    const page = keys.page('Contact', { upserts: true, creatable });

    expect(page.keyAsRead(['Customer_SSN__c'], repeated, [ssn, legacy], {})).toBe(
      'Customer_SSN__c',
    );
    expect(page.writes()).toEqual({ upsertKey: 'Customer_SSN__c' });
    expect(keys.report()).toEqual({
      keysAsRead: [{ objectApiName: 'Contact', fields: ['Customer_SSN__c'] }],
    });
  });

  it('writes none as read on a page no key matches, of a run that does not upsert, or of a key cut or renamed', () => {
    const keys = new KeysAsRead();
    const twice = rows.map(() => ({ Customer_SSN__c: '123-45-6789' }));
    const choose = (
      options: Parameters<KeysAsRead['page']>[1],
      given: ReadonlyArray<Record<string, unknown>> = rows,
      rename: Record<string, string> = {},
    ) => keys.page('Contact', options).keyAsRead(['Customer_SSN__c'], given, [ssn], rename);

    expect(choose({ upserts: true, creatable }, twice)).toBeUndefined();
    expect(choose({ upserts: false, creatable })).toBeUndefined();
    expect(choose({ upserts: true, creatable: new Set() })).toBeUndefined();
    expect(choose({ upserts: true, creatable, cut: new Set(['Customer_SSN__c']) })).toBeUndefined();
    expect(choose({ upserts: true, creatable }, rows, { Customer_SSN__c: 'SSN__c' })).toBe(
      undefined,
    );
    // A page of a node read a page at a time goes by the table's key.
    const table = { unique: new Set(['Customer_SSN__c']), sent: new Set(['123-45-6789']) };
    expect(choose({ upserts: true, creatable, table })).toBeUndefined();
    // A page with no row writes nothing as read: the run names nothing of it.
    choose({ upserts: true, creatable }, []);
    expect(keys.report()).toEqual({});
  });
});

describe('refusedOnAValueWritten', () => {
  const refusal = (field: string): string =>
    `DUPLICATE_VALUE: duplicate value found: ${field} duplicates value on record with id: 003000000000001AAA`;

  it('names the field of a duplicate refusal whose value the run wrote, by the API name it quotes', () => {
    const read = { Customer_SSN__c: '123-45-6789', LastName: 'Doe' };
    const sent = { Customer_SSN__c: 'k3v9q0x1m2z', LastName: 'Person 1' };

    expect(refusedOnAValueWritten([refusal('Customer_SSN__c')], sent, read)).toBe(
      'Customer_SSN__c',
    );
    // In the fields the error lists, whatever the language of its message.
    expect(
      refusedOnAValueWritten(
        ['DUPLICATE_VALUE: valeur en double trouvée [customer_ssn__c]'],
        sent,
        read,
      ),
    ).toBe('Customer_SSN__c');
  });

  it('names the field a refusal relayed by a trigger, a flow or a job quotes, after words of its own', () => {
    // Read from the first colon on, the trigger's name stood for the field,
    // and the row was linked to the record of another person.
    const read = { Badge__c: 'B-12', LastName: 'Doe' };
    const sent = { Badge__c: 'x9k2', LastName: 'Doe' };
    const said =
      'duplicate value found: Badge__c duplicates value on record with id: 003000000000001AAA';

    for (const relayed of [
      `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Contact_After: execution of AfterInsert caused by: System.DmlException: Insert failed. First exception on row 0; first error: DUPLICATE_VALUE, ${said}: []`,
      `CANNOT_EXECUTE_FLOW_TRIGGER: The "Copy badge" process failed. This error occurred: DUPLICATE_VALUE: ${said}. You can look up ExceptionCode values: see the SOAP API guide.`,
      `DUPLICATE_VALUE:${said}:Badge__c --;REQUIRED_FIELD_MISSING:x:--`,
    ]) {
      expect(refusedOnAValueWritten([relayed], sent, read), relayed).toBe('Badge__c');
    }
  });

  it('names none of a value as read, another field, another refusal, or no row read', () => {
    const read = { Customer_SSN__c: '123-45-6789', Key__c: 'K-1' };
    const sent = { Customer_SSN__c: 'k3v9q0x1m2z', Key__c: 'K-1' };

    expect(refusedOnAValueWritten([refusal('Key__c')], sent, read)).toBeUndefined();
    expect(refusedOnAValueWritten([refusal('Other__c')], sent, read)).toBeUndefined();
    expect(refusedOnAValueWritten([refusal('Customer_SSN__cX')], sent, read)).toBeUndefined();
    expect(
      refusedOnAValueWritten(['FIELD_CUSTOM_VALIDATION_EXCEPTION: Customer_SSN__c'], sent, read),
    ).toBeUndefined();
    expect(refusedOnAValueWritten([refusal('Customer_SSN__c')], sent, undefined)).toBeUndefined();
    expect(
      refusedOnAValueWritten([refusal('Customer_SSN__c')], { Customer_SSN__c: '' }, read),
    ).toBeUndefined();
  });

  it('names a field the run anonymizes or cuts whatever value it holds, the one read included', () => {
    // Run for real on a field of one character, a pseudonym fell on the value
    // read, `o`: taken for a value written as read, the row was linked to the
    // copy of another person the run before had given `o`.
    const read = { W_C__c: 'o', Key__c: 'K-1' };
    const sent = { W_C__c: 'o', Key__c: 'K-1' };
    const written = new Set(['W_C__c']);

    expect(refusedOnAValueWritten([refusal('W_C__c')], sent, read, written)).toBe('W_C__c');
    // Without what the run writes, the value read is all it goes by.
    expect(refusedOnAValueWritten([refusal('W_C__c')], sent, read)).toBeUndefined();
  });

  it('leaves to the link a field the run writes as read, the key of an upsert or a text it did not touch', () => {
    const read = { W_C__c: 'o', Key__c: 'K-1', Title: 'Buyer' };
    const sent = { W_C__c: 'x', Key__c: 'K-1', Title: 'Buyer' };
    const written = new Set(['W_C__c']);

    expect(refusedOnAValueWritten([refusal('Key__c')], sent, read, written)).toBeUndefined();
    expect(refusedOnAValueWritten([refusal('Title')], sent, read, written)).toBeUndefined();
  });

  it('says why such a row is not linked, whatever value the run wrote in the field', () => {
    expect(notLinkedNote('Customer_SSN__c')).toBe(
      'Not linked to the record the target names: Customer_SSN__c is a field the run anonymizes ' +
        'or cuts, and a row is linked only by a field written as read, whatever value the run ' +
        'wrote in it.',
    );
  });
});

describe('writtenUnderAnUnnamedRefusal', () => {
  const read = { Name: 'Acme', Code__c: 'o', Region__c: 'EU' };
  const sent = { Name: 'Redacted', Code__c: 'q', Region__c: 'EU' };
  const rule = 'DUPLICATES_DETECTED: Use one of these records?';

  it('names the fields the run wrote when the refusal names none the row was sent with', () => {
    expect(writtenUnderAnUnnamedRefusal([rule], sent, read)).toEqual(['Name', 'Code__c']);
    expect(
      writtenUnderAnUnnamedRefusal(
        ['DUPLICATE_VALUE: duplicate value found: <unknown> duplicates value on record with id: x'],
        { ...sent, Name: 'Acme' },
        read,
        new Set(['Name']),
      ),
    ).toEqual(['Name', 'Code__c']);
  });

  it('leaves a refusal that names a field the row was sent with to the field, and a row sent as read alone', () => {
    expect(
      writtenUnderAnUnnamedRefusal(
        ['DUPLICATE_VALUE: duplicate value found: Region__c duplicates value on record with id: x'],
        sent,
        read,
      ),
    ).toBeUndefined();
    expect(writtenUnderAnUnnamedRefusal([rule], read, read)).toBeUndefined();
  });

  it('reads a rule beside a unique index as naming nothing', () => {
    expect(
      writtenUnderAnUnnamedRefusal(
        [rule, 'DUPLICATE_VALUE: duplicate value found: Region__c duplicates value'],
        sent,
        read,
      ),
    ).toEqual(['Name', 'Code__c']);
  });

  it('takes no word of the sentence around the field for a field of that name', () => {
    // A field named Value was read in "duplicates value on record": the
    // refusal passed for one that names it, and the parent was linked.
    const holds = { Name: 'Acme', Value: '12' };
    const wrote = { Name: 'Redacted', Value: '12' };
    const unnamed = (sentence: string) =>
      writtenUnderAnUnnamedRefusal([`DUPLICATE_VALUE: ${sentence}`], wrote, holds);

    expect(
      unnamed('duplicate value found: <unknown> duplicates value on record with id: x'),
    ).toEqual(['Name']);
    expect(unnamed('duplicate value found: Code__c duplicates value on record with id: x')).toEqual(
      ['Name'],
    );
    // Named where the sentence names one, listed beside it, or in a sentence
    // of another shape, it is one.
    expect(unnamed('Value and Code__c hold a value of another record')).toBeUndefined();
    expect(
      unnamed('duplicate value found: Value duplicates value on record with id: x'),
    ).toBeUndefined();
    expect(
      unnamed('duplicate value found: Code__c, Value duplicates value on record with id: x'),
    ).toBeUndefined();
    expect(
      unnamed('duplicate value found: <unknown> duplicates value on record with id: x [Value]'),
    ).toBeUndefined();
  });

  it('says five of the fields, and counts the rest, and the fields to leave out to have it linked', () => {
    expect(
      unnamedRefusalNote('Account', ['A', 'B', 'C', 'D', 'E', 'F', 'G'], {
        byRule: true,
        mayBeLeftOut: () => true,
      }),
    ).toBe(
      'Not linked to the record the target names: the refusal names no field the row was sent ' +
        'with, and the run wrote A, B, C, D, E and 2 more itself, a value of its own or none, ' +
        'which that record may hold by chance; a row is linked only by a field written as read. ' +
        "To have it linked, leave each of them out of Account's fields (--exclude " +
        "Account.<Field> for each); or turn the target's duplicate rule off while the run writes, " +
        'and it is written as a new record.',
    );
  });

  it('never offers to leave out a name the target requires', () => {
    const facts = { byRule: true, mayBeLeftOut: (field: string) => field !== 'Name' };

    expect(unnamedRefusalNote('Account', ['Name', 'Phone'], facts)).not.toContain('--exclude');
  });
});

describe('contactPointsDrawn', () => {
  it('holds the numbers and addresses the run drew or removed, not an address read given .invalid or .test after it', () => {
    const before = {
      Name: 'Acme',
      Phone: '01 23 45 67 89',
      Email: 'jane@acme.com',
      Billing__c: 'billing@acme.com ',
      Payable__c: 'accounts-payable@acme-industries.com',
      Gone__c: '0611111111',
      Kept__c: 'ops@acme.com.invalid',
    };
    const after = {
      Name: 'Acme',
      Phone: '06 39 98 12 34',
      Email: 'jane@acme.com.invalid',
      Billing__c: 'billing@acme.com.test',
      Payable__c: 'user-1a2b3c4d@example.invalid',
      Kept__c: 'ops@acme.com.invalid',
    };

    expect([...contactPointsDrawn(before, after)]).toEqual(['Gone__c', 'Phone', 'Payable__c']);
  });
});

describe('collisionGapOf', () => {
  it('says no row is linked by a field the run writes itself, and links the others as before', () => {
    const written = new Set(['W_C__c']);

    expect(collisionGapOf('Contact', 'W_C__c', { rows: 2, colliding: 1 }, written)).toMatchObject({
      kind: 'unique_value_collision',
      field: 'W_C__c',
      rows: 2,
      detail: { colliding: 1, notLinked: true },
    });
    expect(
      collisionGapOf('Contact', 'Badge__c', { rows: 1, colliding: 1 }, written).detail,
    ).toEqual({ colliding: 1, linkedToTheRecordItNames: true });
    expect(collisionGapOf('Contact', 'W_C__c', { rows: 1, colliding: 1 }).detail).toEqual({
      colliding: 1,
      linkedToTheRecordItNames: true,
    });
  });

  it('will refuse the rows of a field the run writes itself, and decides nothing for the user', () => {
    // The run refuses each of them, never linked, and the dry run counts them
    // refused: a warning the run goes on through by default stood beside
    // rows it lost, with their children.
    const gap = collisionGapOf('Contact', 'W_C__c', { rows: 2, colliding: 1 }, new Set(['W_C__c']));

    expect(gap.severity).toBe('blocking');
    expect(gap.decisions).toEqual(['exclude_object', 'ignore']);
    expect(gap).not.toHaveProperty('defaultDecision');
  });

  it('offers to leave out a field the target lets a record leave empty, and chooses it for no one', () => {
    // Exclude the object or ignore was all a blocking gap offered: no choice
    // saved the rows, which the rehearsal saved by leaving the field empty.
    const written = new Set(['W_C__c']);
    const optional = collisionGapOf(
      'Contact',
      { name: 'W_C__c', nillable: true },
      { rows: 2, colliding: 1 },
      written,
    );
    const required = collisionGapOf(
      'Contact',
      { name: 'W_C__c', nillable: false },
      { rows: 2, colliding: 1 },
      written,
    );

    expect(optional).toMatchObject({
      severity: 'blocking',
      decisions: ['leave_empty', 'exclude_object', 'ignore'],
    });
    expect(optional).not.toHaveProperty('defaultDecision');
    expect(required.decisions).toEqual(['exclude_object', 'ignore']);
  });

  it('keeps a warning the run goes on through for the rows it links by a field written as read', () => {
    const gap = collisionGapOf(
      'Contact',
      'Badge__c',
      { rows: 1, colliding: 1 },
      new Set(['W_C__c']),
    );

    expect(gap).toMatchObject({
      severity: 'warning',
      decisions: ['exclude_object', 'ignore'],
      defaultDecision: 'ignore',
    });
  });
});

describe('writtenByTheRun', () => {
  it('holds the fields the run anonymizes on the page and those it cuts, under the names the rows go under', () => {
    const written = writtenByTheRun(
      {
        anonymizedAsWritten: {
          fieldsOf: () => new Set(['Customer_SSN__c', 'LastName', 'Passport__c']),
        },
        config: {
          fieldMappings: { Contact: { LastName: 'Surname__c' } },
          decisions: { truncatedFieldsOf: () => new Set(['Description']) },
        },
      },
      'Contact',
      { writes: () => ({ upsertKey: 'Passport__c' }) },
    );

    // The key the page is upserted by goes as read: no field of the set.
    expect([...written].sort()).toEqual(['Customer_SSN__c', 'Description', 'Surname__c']);
  });

  it('holds none of an object the run neither anonymizes nor cuts', () => {
    const written = writtenByTheRun(
      {
        anonymizedAsWritten: { fieldsOf: () => new Set<string>() },
        config: { fieldMappings: {}, decisions: { truncatedFieldsOf: () => new Set<string>() } },
      },
      'Account',
      { writes: () => ({}) },
    );

    expect(written.size).toBe(0);
  });
});

describe('DistinctPseudonyms', () => {
  it('gives distinct values distinct pseudonyms, the same value the same one, none the value read', () => {
    const pseudonyms = new DistinctPseudonyms('run-key');
    const values = Array.from({ length: 500 }, (_, i) => `123-45-${String(i).padStart(4, '0')}`);

    const given = values.map((v) => pseudonyms.of('Contact', 'Customer_SSN__c', v, 11));

    expect(new Set(given).size).toBe(values.length);
    expect(given.every((p) => p !== null && /^[a-z0-9]{11}$/.test(p))).toBe(true);
    expect(given.some((p, i) => p === values[i])).toBe(false);
    expect(pseudonyms.of('Contact', 'Customer_SSN__c', values[7], 11)).toBe(given[7]);
  });

  it('never gives a value back as its own pseudonym, whatever its case: the target would hold the value read', () => {
    // One character of 36: drawn with this key, `e` came back as `e`, and
    // `H` as `h`, the same to a target that tells values apart by no case.
    const lower = new DistinctPseudonyms('run-key');
    const upper = new DistinctPseudonyms('second-run');
    const values = [...'abcdefghijklmnopqrstuvwxyz0123456789'];

    for (const value of values) {
      expect(lower.of('Contact', 'W_C__c', value, 1)).not.toBe(value);
      expect(upper.of('Contact', 'W_C__c', value.toUpperCase(), 1)).not.toBe(value);
    }
  });

  it('draws again a pseudonym another value of the field took, until the field is full', () => {
    // One character of 36: twenty values meet one another's first draws, and
    // each is drawn again until it has one of its own.
    const twenty = new DistinctPseudonyms('run-key');
    const given = Array.from({ length: 20 }, (_, i) =>
      twenty.of('Contact', 'Code__c', `value-${i}`, 1),
    );
    expect(new Set(given).size).toBe(20);
    expect(given.every((p) => p !== null)).toBe(true);

    // A hundred values cannot have one each: those left without are emptied,
    // never given another's.
    const hundred = new DistinctPseudonyms('run-key');
    const crowded = Array.from({ length: 100 }, (_, i) =>
      hundred.of('Contact', 'Code__c', `value-${i}`, 1),
    );
    const written = crowded.filter((p) => p !== null);
    expect(new Set(written).size).toBe(written.length);
    expect(written.length).toBeLessThanOrEqual(36);
    expect(crowded.filter((p) => p === null).length).toBe(100 - written.length);
  });

  it('keys the pseudonyms with the run, and lowers the case: no target tells two of them apart by it', () => {
    const one = new DistinctPseudonyms('run-1').of('Contact', 'Customer_SSN__c', 'A-1');
    const two = new DistinctPseudonyms('run-2').of('Contact', 'Customer_SSN__c', 'A-1');

    expect(one).not.toBe(two);
    expect(one).toMatch(/^[a-z0-9]{20}$/);
  });

  it('remembers no value of a field whose pseudonym is 16 characters or more, the same value given the same one', () => {
    // A million values cost a field some 130 MB remembered, and a map throws
    // past 2^24 of them.
    const pseudonyms = new DistinctPseudonyms('run-key');
    const given = Array.from({ length: 200 }, (_, i) =>
      pseudonyms.of('Contact', 'Passport__c', `P-${i}`, 16),
    );

    expect(pseudonyms.remembered('Contact', 'Passport__c')).toBe(0);
    expect(new Set(given).size).toBe(200);
    expect(pseudonyms.of('Contact', 'Passport__c', 'P-7', 16)).toBe(given[7]);
    expect(given[0]).toMatch(/^[a-z0-9]{16}$/);
    expect(pseudonyms.of('Contact', 'Login__c', 'a@b.com', 80, 'email')).toMatch(
      /^[a-z0-9]{20}@example\.invalid$/,
    );
    expect(pseudonyms.remembered('Contact', 'Login__c')).toBe(0);
  });

  it('remembers the values of a shorter one up to its bound, a value past it given the same pseudonym each time', () => {
    const pseudonyms = new DistinctPseudonyms('run-key', 10);
    const first = Array.from({ length: 30 }, (_, i) =>
      pseudonyms.of('Contact', 'Customer_SSN__c', `V-${i}`, 11),
    );

    expect(pseudonyms.remembered('Contact', 'Customer_SSN__c')).toBe(10);
    // The first ten keep theirs; a value past the bound is drawn the same again.
    expect(pseudonyms.of('Contact', 'Customer_SSN__c', 'V-3', 11)).toBe(first[3]);
    expect(pseudonyms.of('Contact', 'Customer_SSN__c', 'V-25', 11)).toBe(first[25]);
    expect(pseudonyms.remembered('Contact', 'Customer_SSN__c')).toBe(10);
  });

  it('writes an address under .invalid in an email field, within its length', () => {
    const pseudonyms = new DistinctPseudonyms('run-key');

    expect(pseudonyms.of('Contact', 'Login__c', 'a@b.com', 30, 'email')).toMatch(
      /^[a-z0-9]{14}@example\.invalid$/,
    );
    // No room for a local part before the domain: left empty.
    expect(pseudonyms.of('Contact', 'Login__c', 'c@d.com', 16, 'email')).toBeNull();
  });
});

describe('keyedFieldOf', () => {
  it('tells the detector a field by its name and type, and whether it is a key', () => {
    expect(keyedFieldOf({ name: 'A__c', type: 'string', externalId: true, unique: true })).toEqual({
      name: 'A__c',
      type: 'string',
      externalId: true,
      unique: true,
    });
    expect(keyedFieldOf({ name: 'B__c', externalId: false })).toEqual({ name: 'B__c', type: '' });
  });
});

describe('writtenFieldFacts', () => {
  it('says unique a field the source or the target, under its written name, holds so', () => {
    expect(writtenFieldFacts({ unique: true }, 'A__c')).toEqual({ unique: true });
    expect(writtenFieldFacts({}, 'B__c', [{ name: 'B__c', unique: true }])).toEqual({
      unique: true,
    });
    expect(writtenFieldFacts({}, 'B__c', [{ name: 'A__c', unique: true }])).toEqual({});
    expect(writtenFieldFacts(undefined, 'C__c')).toEqual({});
  });

  it('says required a field the target may not leave empty, or the source where no target field is known', () => {
    expect(
      writtenFieldFacts({ nillable: true }, 'Born__c', [{ name: 'Born__c', nillable: false }]),
    ).toEqual({ required: true });
    // The target's word is the one that refuses the record.
    expect(
      writtenFieldFacts({ nillable: false }, 'Born__c', [{ name: 'Born__c', nillable: true }]),
    ).toEqual({});
    expect(writtenFieldFacts({ nillable: false }, 'Born__c')).toEqual({ required: true });
    expect(writtenFieldFacts({ nillable: false }, 'Born__c', [{ name: 'Other__c' }])).toEqual({
      required: true,
    });
    expect(writtenFieldFacts({}, 'Born__c', [{ name: 'Born__c' }])).toEqual({});
    // Of a parent from outside the scope, the target is read for that alone.
    const shown = [{ name: 'Born__c', nillable: false, unique: true }];
    expect(writtenFieldFacts({ nillable: true }, 'Born__c', undefined, shown)).toEqual({
      required: true,
    });
  });

  it('says the digits a field of numbers takes, and none of a text', () => {
    const digits = { precision: 18, scale: 0 };
    expect(writtenFieldFacts({ type: 'double', ...digits }, 'Mobile__c')).toEqual(digits);
    expect(writtenFieldFacts({ type: 'int', digits: 9 }, 'Mobile__c')).toEqual({ digits: 9 });
    expect(writtenFieldFacts({ type: 'string', precision: 0, digits: 0 }, 'Tel__c')).toEqual({});
  });

  it('says the compound the source gives the field, whatever name it is written by', () => {
    expect(writtenFieldFacts({ compoundFieldName: 'BillingAddress' }, 'Town__c')).toEqual({
      compoundFieldName: 'BillingAddress',
    });
  });
});

describe('keyedFieldOf', () => {
  it('says of a field whether it is a key and the compound it is a part of, and nothing the describe leaves out', () => {
    expect(
      keyedFieldOf({
        name: 'BillingCity',
        type: 'string',
        externalId: false,
        unique: true,
        compoundFieldName: 'BillingAddress',
      }),
    ).toEqual({
      name: 'BillingCity',
      type: 'string',
      unique: true,
      compoundFieldName: 'BillingAddress',
    });
    expect(keyedFieldOf({ name: 'Site', compoundFieldName: null })).toEqual({
      name: 'Site',
      type: '',
    });
    const mobile = { name: 'Mobile__c', type: 'double', precision: 18, scale: 0 };
    expect(keyedFieldOf({ ...mobile, digits: 0 })).toEqual(mobile);
  });
});

describe('anonymizedRepeat', () => {
  const tally = (): Pick<BatchWriteResult, 'failureCount' | 'errorSamples'> => ({
    failureCount: 0,
    errorSamples: [],
  });

  it('counts refused a row whose unique value, as the run wrote it, repeats another, and says so', () => {
    const counted = tally();
    const repeats = anonymizedRepeat({
      objectApiName: 'Contact',
      tally: counted,
      summarize: () => 'Contact',
    });
    const read = { cleaned: { Customer_SSN__c: '123-45-0002' } };

    expect(repeats.refused({ Customer_SSN__c: '[REDACTED]' }, read, 'Customer_SSN__c')).toBe(true);
    expect(counted.failureCount).toBe(1);
    expect(counted.errorSamples[0]?.messages).toEqual([
      'DUPLICATE_VALUE: the value the run wrote in Customer_SSN__c, anonymized or cut, meets ' +
        'one the target would hold, and the target holds the field unique',
      notLinkedNote('Customer_SSN__c'),
    ]);
    const told: unknown[] = [];
    repeats.say((event) => told.push(event));
    expect(told).toEqual([
      {
        objectName: 'Contact',
        status: 'running',
        progress: 0,
        message:
          '[dry-run] Contact: 1 would be refused, the value the run wrote in Customer_SSN__c, ' +
          'anonymized or cut, meeting one the target would hold in a field it keeps unique: a ' +
          'row is linked to the record holding its value only by a field written as read',
      },
    ]);
  });

  it('counts refused a row whose field the run anonymizes or cuts, its value the one read or not', () => {
    // The pseudonym of a field of one character fell on the value read: the
    // dry run counted the row linked to the record of the row it met.
    const counted = tally();
    const repeats = anonymizedRepeat({
      objectApiName: 'Contact',
      tally: counted,
      summarize: () => 'Contact',
    });
    const read = { cleaned: { W_C__c: 'o', Key__c: 'K-1' } };
    const written = new Set(['W_C__c']);

    expect(repeats.refused({ W_C__c: 'o' }, read, 'W_C__c', written)).toBe(true);
    // A field the run writes as read is linked as the target links it.
    expect(repeats.refused({ Key__c: 'K-1' }, read, 'Key__c', written)).toBe(false);
    expect(counted.failureCount).toBe(1);
    expect(counted.errorSamples[0]?.messages[1]).toBe(notLinkedNote('W_C__c'));
  });

  it('counts refused a row whose unique field holds a contact point the run drew, as the writer leaves it', () => {
    // Held as if read, the fictional number met the copy a clone before had
    // given the same draw, and the dry run counted the row linked.
    const counted = tally();
    const repeats = anonymizedRepeat({
      objectApiName: 'Contact',
      tally: counted,
      summarize: () => 'Contact',
    });
    const read = { cleaned: { Phone: '0639981234', Key__c: 'K-1' }, contactPointsDrawn: ['Phone'] };

    expect(repeats.refused({ Phone: '0639981234' }, read, 'Phone')).toBe(true);
    expect(repeats.refused({ Key__c: 'K-1' }, read, 'Key__c')).toBe(false);
    expect(counted.errorSamples[0]?.messages).toEqual([
      'DUPLICATE_VALUE: the contact point the run drew in Phone meets one the target would ' +
        'hold, and the target holds the field unique',
      notLinkedNote('Phone', 'contact-point'),
    ]);
    const told: string[] = [];
    repeats.say((event) => told.push(event.message ?? ''));
    expect(told).toEqual([
      '[dry-run] Contact: 1 would be refused, the contact point the run drew in Phone, meeting ' +
        'one the target would hold in a field it keeps unique: a row is linked to the record ' +
        'holding its value only by a field written as read',
    ]);
  });

  it('leaves a value as read, and no field, to the link the target makes', () => {
    const counted = tally();
    const repeats = anonymizedRepeat({
      objectApiName: 'Contact',
      tally: counted,
      summarize: () => '',
    });
    const read = { cleaned: { SSN__c: 'same', Name: 'x' } };

    expect(repeats.refused({ SSN__c: 'same' }, read, 'SSN__c')).toBe(false);
    expect(repeats.refused({ SSN__c: 'other' }, read, undefined)).toBe(false);
    expect(repeats.refused({ SSN__c: 'other' }, read, 'SSN__c')).toBe(true);
    // Cut to the target's length, a value is no longer the one read either.
    expect(repeats.refused({ Name: 'y' }, read, 'Name')).toBe(true);
    expect(counted.failureCount).toBe(2);
    const told: unknown[] = [];
    anonymizedRepeat({ objectApiName: 'X', tally: tally(), summarize: () => '' }).say((event) =>
      told.push(event),
    );
    expect(told).toEqual([]);
  });
});

describe('collisionGapOf, of a number the run drew', () => {
  const built = (drawn: string[] = []) => ({
    source: {},
    cleaned: {},
    nullifiedFks: [],
    contactPointsDrawn: drawn,
  });
  const rows = (drawn: string[]) => ({
    held: new Set(['0639981234']),
    payloads: [{ Mobile__c: '0639981234' }, { Mobile__c: '0611111111' }],
    built: [built(drawn), built(['Mobile__c'])],
  });

  it('links no row when a row whose value the target holds drew it, and says it was drawn', () => {
    const gap = collisionGapOf(
      'Contact',
      { name: 'Mobile__c', nillable: true },
      { rows: 1, colliding: 1, ...rows(['Mobile__c']) },
    );

    expect(gap).toMatchObject({
      severity: 'blocking',
      detail: { colliding: 1, notLinked: true, contactPointDrawn: true },
    });
    expect(gap.defaultDecision).toBeUndefined();
  });

  it('links the rows when the row whose value the target holds wrote it as read', () => {
    // The other row drew its number, which the target does not hold.
    const gap = collisionGapOf(
      'Contact',
      { name: 'Mobile__c', nillable: true },
      { rows: 1, colliding: 1, ...rows([]) },
    );

    expect(gap).toMatchObject({
      severity: 'warning',
      detail: { colliding: 1, linkedToTheRecordItNames: true, linkedIfSameName: true },
    });
  });

  it('says a row is linked by its name when it wrote as read a number kept for fiction, and nothing of it otherwise', () => {
    const of = (value: string): unknown =>
      collisionGapOf('Contact', 'Mobile__c', {
        rows: 1,
        colliding: 1,
        held: new Set([value]),
        payloads: [{ Mobile__c: value }],
        built: [built()],
      }).detail;

    expect(of('+33 6 39 98 12 34')).toMatchObject({ linkedIfSameName: true });
    expect(of('0611111111')).toEqual({ colliding: 1, linkedToTheRecordItNames: true });
  });

  it('says a field the run anonymizes as anonymized, drawn or not', () => {
    const gap = collisionGapOf(
      'Contact',
      'Mobile__c',
      { rows: 1, colliding: 1, ...rows(['Mobile__c']) },
      new Set(['Mobile__c']),
    );

    expect(gap.detail).toEqual({ colliding: 1, notLinked: true });
  });

  /** The gap of a contact whose number, kept for fiction, went in as read, its last name written as `LastName`. */
  const numberAsRead = (LastName: string) =>
    collisionGapOf(
      'Contact',
      { name: 'Mobile__c', nillable: true },
      {
        rows: 1,
        colliding: 1,
        held: new Set(['0639981234']),
        payloads: [{ Mobile__c: '0639981234', LastName }],
        built: [{ ...built(), cleaned: { Mobile__c: '0639981234', LastName: 'Roe' } }],
      },
      new Set(['LastName', 'Mobile__c']),
    );

  it('says of a number the source held, in a field the run anonymizes, that the run replaces the name, not that it wrote the number', () => {
    const gap = numberAsRead('Brookford');

    expect(gap).toMatchObject({
      severity: 'blocking',
      decisions: ['leave_empty', 'exclude_object', 'ignore'],
    });
    expect(gap.detail).toEqual({ colliding: 1, nameReplaced: true });
    expect(gap.defaultDecision).toBeUndefined();
  });

  it('links such a row by its name, as a run that anonymizes nothing, when the run writes the name as read', () => {
    expect(numberAsRead('Roe')).toMatchObject({
      severity: 'warning',
      detail: { colliding: 1, linkedToTheRecordItNames: true, linkedIfSameName: true },
    });
  });
});

describe('anonymizedRepeat, of a number kept for fiction the source held', () => {
  const NUMBER = '06 39 98 12 34';
  const written = new Set(['LastName', 'Mobile__c']);
  /** What the clone knows of the field: mapped to it, and optional in the target. */
  const WAYS = { mayBeLeftOut: () => true, renamed: { MobilePhone: 'Mobile__c' } };
  const simulated = (LastName: string, drawn: string[] = []) => {
    const tally: Pick<BatchWriteResult, 'failureCount' | 'errorSamples'> = {
      failureCount: 0,
      errorSamples: [],
    };
    const said: string[] = [];
    const repeats = anonymizedRepeat({
      objectApiName: 'Contact',
      tally,
      summarize: () => 'a contact',
      waysOut: WAYS,
    });
    const refused = repeats.refused(
      { LastName, Mobile__c: NUMBER },
      { cleaned: { LastName: 'Roe', Mobile__c: NUMBER }, contactPointsDrawn: drawn },
      'Mobile__c',
      written,
    );
    repeats.say(({ message }) => said.push(String(message)));
    return { refused, tally, said };
  };

  it('is refused for the name the run replaces, and says so, never that the run wrote the number', () => {
    const { refused, tally, said } = simulated('Brookford');

    expect(refused).toBe(true);
    expect(tally.failureCount).toBe(1);
    expect(tally.errorSamples[0]?.messages[1]).toBe(
      `${fictionalNumberNote(['Mobile__c'], 'replaced')} ` +
        waysToWriteApart('Contact', ['Mobile__c'], { byRule: false, nameReplaced: true, ...WAYS }),
    );
    expect(tally.errorSamples[0]?.messages[1]).toContain('--exclude Contact.MobilePhone');
    expect(said).toEqual([
      '[dry-run] Contact: 1 would be refused, the phone number kept for fiction in Mobile__c, ' +
        'written as read, meeting one the target would hold in a field it keeps unique: the run ' +
        'replaces the names, so nothing tells whether the record holding it is the same person’s',
    ]);
    expect([...said, ...(tally.errorSamples[0]?.messages ?? [])].join(' ')).not.toContain(
      'anonymized or cut',
    );
  });

  it('is left to its name when the run writes that as read', () => {
    expect(simulated('Roe')).toMatchObject({ refused: false, tally: { failureCount: 0 } });
  });

  it('is refused as before when the run drew it', () => {
    const { refused, tally } = simulated('Roe', ['Mobile__c']);

    expect(refused).toBe(true);
    expect(tally.errorSamples[0]?.messages[1]).toBe(notLinkedNote('Mobile__c'));
  });
});
