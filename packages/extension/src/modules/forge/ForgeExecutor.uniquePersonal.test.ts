import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
} from './ForgeExecutor.js';
import { runAnonymization } from './ForgeAnonymizer.js';
import { canonicalRecordId } from '../../core/common/existingRecordMatch.js';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A personal field the target holds unique, or one an upsert matches its
 * records on, against a target that refuses a value one of its records holds
 * as Salesforce does: `DUPLICATE_VALUE`, naming that record, which the writer
 * links the row to. Anonymized with one value for every row, three people of
 * the source became one record of the target.
 */

type Row = Record<string, unknown>;

const SSNS = ['123-45-6789', '987-65-4321', '555-44-3333'];

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
  type: 'string',
  ...more,
});

/** Contact's fields as both orgs describe them: `Customer_SSN__c` held unique, an External ID when `keyed`. */
function contactFields(keyed: boolean): FieldInfo[] {
  return [
    field('Id', { createable: false, updateable: false, type: 'id' }),
    field('LastName'),
    field('Customer_SSN__c', { length: 11, unique: true, ...(keyed ? { externalId: true } : {}) }),
  ];
}

/** An 18-character id of a contact, numbered `n` in `org`. */
function contactId(org: 'S' | 'T', n: number): string {
  const id = canonicalRecordId(`003${org}${String(n).padStart(11, '0')}`);
  if (!id) throw new Error('no id');
  return id;
}

/** Three contacts of the source, each with a social security number of their own. */
const SOURCE: Row[] = SSNS.map((ssn, i) => ({
  Id: contactId('S', i + 1),
  LastName: `Person ${i + 1}`,
  Customer_SSN__c: ssn,
}));

function node(): ForgeGraphNode {
  return {
    objectApiName: 'Contact',
    recordCount: SOURCE.length,
    fieldCount: 3,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: ['LastName', 'Customer_SSN__c'],
    anonymizeFields: ['LastName', 'Customer_SSN__c'],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 2,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'rest',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node()],
  edges: [],
  totalRecords: SOURCE.length,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** The anonymization a run of `GRAPH` is given, as the panel and the command line build it. */
function anonymization(): ExecuteOptions['anonymization'] {
  return runAnonymization(true, GRAPH);
}

/**
 * A target that holds each unique field's values once, case aside, as
 * Salesforce does: an insert of a value one of its records holds is refused
 * `DUPLICATE_VALUE`, naming that record; an upsert writes over the record its
 * key matches, and creates one otherwise.
 */
function uniqueTarget(keyed: boolean, fields: readonly FieldInfo[] = contactFields(keyed)) {
  const records = new Map<string, Row>();
  let created = 0;
  const unique = fields.filter((f) => f.unique === true).map((f) => f.name);
  const holderOf = (row: Row): { field: string; id: string } | undefined => {
    for (const name of unique) {
      const value = row[name];
      if (typeof value !== 'string' || value === '') continue;
      for (const [id, held] of records) {
        if (String(held[name] ?? '').toLowerCase() === value.toLowerCase())
          return { field: name, id };
      }
    }
    return undefined;
  };
  const create = (row: Row): string => {
    created++;
    const id = contactId('T', created);
    records.set(id, { ...row });
    return id;
  };
  return {
    records,
    insertRecords: vi.fn(async (_org: string, _object: string, rows: Row[]) =>
      rows.map((row) => {
        const holder = holderOf(row);
        if (holder) {
          return {
            id: '',
            success: false,
            errors: [
              `DUPLICATE_VALUE: duplicate value found: ${holder.field} duplicates value on ` +
                `record with id: ${holder.id}`,
            ],
          };
        }
        return { id: create(row), success: true, errors: [] };
      }),
    ),
    upsertRecords: vi.fn(async (_org: string, _object: string, key: string, rows: Row[]) =>
      rows.map((row) => {
        const held = [...records].find(([, record]) => record[key] === row[key]);
        if (held) {
          Object.assign(held[1], row);
          return { id: held[0], success: true, created: false, errors: [] };
        }
        return { id: create(row), success: true, created: true, errors: [] };
      }),
    ),
  };
}

/** The contacts of a source: their fields as it describes them — and the target, when it differs —, and its rows. */
interface Contacts {
  fields: FieldInfo[];
  target?: FieldInfo[];
  rows: Row[];
}

/** A run of `GRAPH` from the source above into `target`, with its own executor: its own key. */
async function run(
  target: ReturnType<typeof uniqueTarget>,
  keyed: boolean,
  options: ExecuteOptions = {},
  more: Partial<ForgeExecutorDeps> = {},
  contacts: Contacts = { fields: contactFields(keyed), rows: SOURCE },
) {
  const deps: ForgeExecutorDeps = {
    describeFields: vi.fn(async (org: string) =>
      org === 'tgt' && contacts.target ? contacts.target : contacts.fields,
    ),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org === 'src') return contacts.rows.map((row) => ({ ...row }));
      // A simulation asks the target whether it holds a row's unique value.
      const asked = /^SELECT (\w+) FROM Contact WHERE \1 IN \((.*)\)$/.exec(soql);
      if (!asked) return [];
      const values = new Set(asked[2].split(', ').map((v) => v.slice(1, -1).toLowerCase()));
      return [...target.records.values()].filter((r) =>
        values.has(String(r[asked[1]] ?? '').toLowerCase()),
      );
    }),
    insertRecords: target.insertRecords,
    ...(options.upsertMode === 'auto' ? { upsertRecords: target.upsertRecords } : {}),
    ...more,
  };
  const events: ForgeProgressEvent[] = [];
  const summary = await new ForgeExecutor(deps).execute(
    GRAPH,
    'src',
    'tgt',
    (event) => events.push(event),
    { anonymization: anonymization(), ...options },
  );
  return { summary, events };
}

describe('a personal field the target holds unique', () => {
  it('goes to three records of the target for three people, none linked to another', async () => {
    const target = uniqueTarget(false);

    const { summary } = await run(target, false);

    expect(summary.successCount).toBe(3);
    expect(summary.linkedCount).toBe(0);
    expect(summary.failedCount).toBe(0);
    expect(target.records.size).toBe(3);
    const written = [...target.records.values()].map((r) => r['Customer_SSN__c']);
    expect(new Set(written).size).toBe(3);
    for (const value of written) {
      expect(SSNS).not.toContain(value);
      expect(value).not.toBe('[REDACTED]');
    }
    // Each source person is mapped to a record of their own.
    expect(new Set(Object.values(summary.remapTable ?? {})).size).toBe(3);
  });

  it('is counted by a dry run as three records to insert, none linked', async () => {
    const target = uniqueTarget(false);

    const { summary } = await run(target, false, { dryRun: true });

    expect(summary.wouldInsertCount).toBe(3);
    expect(summary.linkedCount).toBe(0);
    expect(target.insertRecords).not.toHaveBeenCalled();
  });

  it('is counted refused by a dry run, never linked, when an anonymizer writes one value in it', async () => {
    const target = uniqueTarget(false);
    const constant = (request: { records: Row[] }): Row[] =>
      request.records.map((row) => ({ ...row, Customer_SSN__c: '[REDACTED]' }));

    const { summary, events } = await run(target, false, { dryRun: true }, { anonymize: constant });

    expect(summary.linkedCount).toBe(0);
    expect(summary.wouldInsertCount).toBe(1);
    expect(summary.failedCount).toBe(2);
    expect(events.map((e) => e.message)).toContainEqual(
      expect.stringMatching(
        /^\[dry-run\] Contact: 2 would be refused, the value the run wrote in Customer_SSN__c, anonymized or cut/,
      ),
    );
  });
});

describe('a personal External ID a run upserts by', () => {
  it('is written as read, the key chosen on it, and the rest of the row anonymized', async () => {
    const target = uniqueTarget(true);

    const { summary } = await run(target, true, { upsertMode: 'auto' });

    expect(target.upsertRecords).toHaveBeenCalledTimes(1);
    expect(target.upsertRecords.mock.calls[0]?.[2]).toBe('Customer_SSN__c');
    const written = [...target.records.values()];
    expect(written.map((r) => r['Customer_SSN__c']).sort()).toEqual([...SSNS].sort());
    expect(written.some((r) => /^Person \d$/.test(String(r['LastName'])))).toBe(false);
    // What the run says it anonymized leaves the key out: it went as read.
    expect(summary.anonymizedAsWritten).toEqual([
      { objectApiName: 'Contact', fields: ['LastName'] },
    ]);
  });

  it('is matched by a second run, which writes over the three records instead of adding three', async () => {
    const target = uniqueTarget(true);

    const first = await run(target, true, { upsertMode: 'auto' });
    const second = await run(target, true, { upsertMode: 'auto' });

    expect(first.summary.successCount).toBe(3);
    expect(second.summary.successCount).toBe(0);
    expect(second.summary.updatedCount).toBe(3);
    expect(target.records.size).toBe(3);
  });
});

describe('the key of a run that upserts, chosen on the rows as read', () => {
  /** The contacts with an External ID that is not personal beside the social security number, `legacy` by name. */
  const withLegacy = (legacy: string): Contacts => ({
    fields: [...contactFields(true), field(legacy, { length: 20, unique: true, externalId: true })],
    rows: SOURCE.map((row, i) => ({ ...row, [legacy]: `L-${i + 1}` })),
  });

  /** The same, with a code of twelve characters that is an External ID too, the first by name. */
  const withCode = ({ fields, rows }: Contacts): Contacts => ({
    fields: [...fields, field('A_Code__c', { length: 20, externalId: true })],
    rows: rows.map((row, i) => ({ ...row, A_Code__c: `CODE-1234-0${i + 1}` })),
  });

  it.each(['Legacy_Id__c', 'A_Legacy_Id__c'])(
    'upserts by %s, a key that is no person’s, and anonymizes the social security number',
    async (legacy) => {
      const contacts = withLegacy(legacy);
      const target = uniqueTarget(true, contacts.fields);

      const { summary } = await run(target, true, { upsertMode: 'auto' }, {}, contacts);

      expect(target.upsertRecords.mock.calls[0]?.[2]).toBe(legacy);
      const written = [...target.records.values()].map((r) => r['Customer_SSN__c']);
      expect(new Set(written).size).toBe(3);
      for (const value of written) expect(SSNS).not.toContain(value);
      expect(summary.keysAsRead).toBeUndefined();
      expect(summary.anonymizedAsWritten).toEqual([
        { objectApiName: 'Contact', fields: ['Customer_SSN__c', 'LastName'] },
      ]);
    },
  );

  it('anonymizes a personal External ID on the rows it inserts, no key matching them', async () => {
    // Not unique, one value twice and one row without: no key, and the rows
    // went in with the numbers as read, the copy of three people's data.
    const fields = [
      field('Id', { createable: false, updateable: false, type: 'id' }),
      field('LastName'),
      field('Customer_SSN__c', { length: 11, externalId: true }),
    ];
    const rows = [SSNS[0], SSNS[0], null].map((ssn, i) => ({
      Id: contactId('S', i + 1),
      LastName: `Person ${i + 1}`,
      Customer_SSN__c: ssn,
    }));
    const target = uniqueTarget(true, fields);

    const { summary } = await run(target, true, { upsertMode: 'auto' }, {}, { fields, rows });

    expect(target.upsertRecords).not.toHaveBeenCalled();
    expect(target.records.size).toBe(3);
    for (const record of target.records.values()) {
      expect(record['Customer_SSN__c']).not.toBe(SSNS[0]);
    }
    expect(summary.keysAsRead).toBeUndefined();
    expect(summary.anonymizedAsWritten).toEqual([
      { objectApiName: 'Contact', fields: ['Customer_SSN__c', 'LastName'] },
    ]);
  });

  it('keys each page of an object read a page at a time by the key judged on every row read', async () => {
    const target = uniqueTarget(true);
    const paged = { upsertMode: 'auto', stream: { pageSize: 2 } } as const;

    const first = await run(target, true, paged);
    const second = await run(target, true, paged);

    expect(target.upsertRecords.mock.calls.map((call) => [call[2], call[3].length])).toEqual([
      ['Customer_SSN__c', 2],
      ['Customer_SSN__c', 1],
      ['Customer_SSN__c', 2],
      ['Customer_SSN__c', 1],
    ]);
    expect(first.summary.keysAsRead).toEqual([
      { objectApiName: 'Contact', fields: ['Customer_SSN__c'] },
    ]);
    expect(second.summary.updatedCount).toBe(3);
    expect(target.records.size).toBe(3);
  });

  it('anonymizes the personal External ID on every page when a value of it repeats across pages', async () => {
    // Unique on each page of two, not over the three rows read: no key, and
    // every page inserted with the numbers anonymized.
    const fields = [
      field('Id', { createable: false, updateable: false, type: 'id' }),
      field('LastName'),
      field('Customer_SSN__c', { length: 11, externalId: true }),
    ];
    const rows = SOURCE.map((row, i) => (i === 2 ? { ...row, Customer_SSN__c: SSNS[0] } : row));
    const target = uniqueTarget(true, fields);

    const { summary } = await run(
      target,
      true,
      { upsertMode: 'auto', stream: { pageSize: 2 } },
      {},
      { fields, rows },
    );

    expect(target.upsertRecords).not.toHaveBeenCalled();
    expect(target.records.size).toBe(3);
    for (const record of target.records.values()) {
      expect(SSNS).not.toContain(record['Customer_SSN__c']);
    }
    expect(summary.keysAsRead).toBeUndefined();
  });

  it.each<[string, string, Partial<ExecuteOptions>, (contacts: Contacts) => Contacts]>([
    [
      'a personal one that comes first by name',
      'Legacy_Id__c',
      {},
      // Customer_SSN__c, before Legacy_Id__c: what the read said, and the write then went by the other.
      (contacts) => contacts,
    ],
    [
      'one that comes first by name, which the user has cut to the length of a shorter target',
      'Legacy_Id__c',
      { decisions: { truncateFields: [{ object: 'Contact', field: 'A_Code__c' }] } },
      (contacts) => ({
        ...withCode(contacts),
        target: [...contacts.fields, field('A_Code__c', { length: 4, externalId: true })],
      }),
    ],
    [
      'the same, no value of it longer than the target takes',
      'A_Code__c',
      { decisions: { truncateFields: [{ object: 'Contact', field: 'A_Code__c' }] } },
      withCode,
    ],
    [
      'one that comes first by name, which the target does not let the run set',
      'Legacy_Id__c',
      {},
      (contacts) => ({
        ...withCode(contacts),
        target: [...contacts.fields, field('A_Code__c', { createable: false, externalId: true })],
      }),
    ],
  ])(
    'is the one a dry run names at the read, at the write, and the run goes by, beside %s',
    async (_case, key, options, of) => {
      const contacts = of(withLegacy('Legacy_Id__c'));
      const as = { upsertMode: 'auto', ...options } as const;
      const target = uniqueTarget(true, contacts.fields);

      const dry = await run(uniqueTarget(true), true, { ...as, dryRun: true }, {}, contacts);
      await run(target, true, as, {}, contacts);

      expect(target.upsertRecords.mock.calls[0]?.[2]).toBe(key);
      const said = dry.events.flatMap(({ message }) =>
        message?.includes('would be')
          ? [/would be .*? on (\w+)|would be inserted/.exec(message)]
          : [],
      );
      expect(said.map((words) => words?.[1])).toEqual([key, key]);
    },
  );

  it('names the personal key it wrote as read, on a dry run as on the run', async () => {
    const dry = await run(uniqueTarget(true), true, { upsertMode: 'auto', dryRun: true });
    const ran = await run(uniqueTarget(true), true, { upsertMode: 'auto' });

    for (const { summary } of [dry, ran]) {
      expect(summary.keysAsRead).toEqual([
        { objectApiName: 'Contact', fields: ['Customer_SSN__c'] },
      ]);
    }
  });
});

describe('a row the target refuses for a unique value the anonymization wrote', () => {
  it('is never linked to the record of the row whose value it repeats: the dry run and the run agree', async () => {
    // Held unique by the target alone, the source holding one number twice:
    // the same pseudonym twice, the second refused naming the first's record.
    const contacts: Contacts = {
      fields: [
        field('Id', { createable: false, updateable: false, type: 'id' }),
        field('LastName'),
        field('Customer_SSN__c', { length: 11 }),
      ],
      target: contactFields(false),
      rows: [SSNS[0], SSNS[0], SSNS[2]].map((ssn, i) => ({
        Id: contactId('S', i + 1),
        LastName: `Person ${i + 1}`,
        Customer_SSN__c: ssn,
      })),
    };

    const dry = await run(uniqueTarget(false), false, { dryRun: true }, {}, contacts);
    const target = uniqueTarget(false);
    const ran = await run(target, false, {}, {}, contacts);

    expect(dry.summary).toMatchObject({ wouldInsertCount: 2, linkedCount: 0, failedCount: 1 });
    expect(ran.summary).toMatchObject({ successCount: 2, linkedCount: 0, failedCount: 1 });
    expect(target.records.size).toBe(2);
    expect(JSON.stringify(ran.summary.errors)).toContain(
      'Not linked to the record the target names',
    );
  });

  it('is never linked to a record an earlier run wrote whose value a pseudonym met', async () => {
    // One character: 36 pseudonyms, twenty taken by the first run, and twenty
    // more drawn by the second with another key. Four at least meet one of
    // the first's: each was linked to the copy of another person.
    const fields = [
      field('Id', { createable: false, updateable: false, type: 'id' }),
      field('LastName'),
      field('Customer_SSN__c', { length: 1, unique: true }),
    ];
    const people = (prefix: string, org: 'S' | 'T'): Row[] =>
      Array.from({ length: 20 }, (_, i) => ({
        Id: contactId(org, i + 1),
        LastName: `${prefix} ${i}`,
        Customer_SSN__c: `${prefix}-${i}`,
      }));
    const target = uniqueTarget(false, fields);

    const first = await run(target, false, {}, {}, { fields, rows: people('A', 'S') });
    const second = await run(target, false, {}, {}, { fields, rows: people('B', 'T') });

    expect(first.summary.successCount).toBe(20);
    expect(second.summary.linkedCount).toBe(0);
    expect(second.summary.failedCount).toBeGreaterThanOrEqual(4);
    expect(second.summary.successCount + second.summary.failedCount).toBe(20);
    expect(target.records.size).toBe(20 + second.summary.successCount);
  });
});

describe('a row refused on a unique field the run anonymizes, its pseudonym the value read', () => {
  /** An anonymizer whose pseudonym of the number falls on the value read, as one of 36 does on a field of one character. */
  const asRead = (request: { records: Row[] }): Row[] => request.records.map((row) => ({ ...row }));

  /** A target holding the copy of another person under the first number. */
  function heldByAnother(): ReturnType<typeof uniqueTarget> {
    const target = uniqueTarget(false);
    target.records.set(contactId('T', 900), { LastName: 'Copy', Customer_SSN__c: SSNS[0] });
    return target;
  }

  it('is never linked to the record of another person the target holds, in the run as in the dry run', async () => {
    // Run for real on a field of one character, the pseudonym of `o` was `o`:
    // taken for a value written as read, the row was linked to the copy of
    // another contact the run before had given `o`.
    const dry = await run(heldByAnother(), false, { dryRun: true }, { anonymize: asRead });
    const target = heldByAnother();
    const ran = await run(target, false, {}, { anonymize: asRead });

    expect(ran.summary).toMatchObject({ successCount: 2, linkedCount: 0, failedCount: 1 });
    expect(ran.summary.remapTable?.[SOURCE[0]['Id'] as string]).toBeUndefined();
    expect(JSON.stringify(ran.summary.errors)).toContain(
      'Not linked to the record the target names: Customer_SSN__c is a field the run anonymizes or cuts',
    );
    expect(dry.summary).toMatchObject({ wouldInsertCount: 2, linkedCount: 0, failedCount: 1 });
    // Its gap says no row is linked: it said a real run links each row to the
    // record the target holds, beside the row it counted refused.
    expect(dry.summary.gaps?.find((gap) => gap.kind === 'unique_value_collision')?.detail).toEqual({
      colliding: 1,
      notLinked: true,
    });
  });

  it('is never linked to the copy of the row before it the run wrote, in the run as in the dry run', async () => {
    const contacts: Contacts = {
      fields: [
        field('Id', { createable: false, updateable: false, type: 'id' }),
        field('LastName'),
        field('Customer_SSN__c', { length: 11 }),
      ],
      target: contactFields(false),
      rows: [SSNS[0], SSNS[0]].map((ssn, i) => ({
        Id: contactId('S', i + 1),
        LastName: `Person ${i + 1}`,
        Customer_SSN__c: ssn,
      })),
    };

    const dry = await run(
      uniqueTarget(false),
      false,
      { dryRun: true },
      { anonymize: asRead },
      contacts,
    );
    const ran = await run(uniqueTarget(false), false, {}, { anonymize: asRead }, contacts);

    expect(dry.summary).toMatchObject({ wouldInsertCount: 1, linkedCount: 0, failedCount: 1 });
    expect(ran.summary).toMatchObject({ successCount: 1, linkedCount: 0, failedCount: 1 });
  });

  it('is linked as before on a unique field the run writes as read, beside the one it anonymizes', async () => {
    // A badge number no rule names goes as read: the record the target holds
    // under it is the copy of the same person, and the row is linked to it.
    const fields = [
      ...contactFields(false),
      field('Badge__c', { length: 10, unique: true, type: 'string' }),
    ];
    const rows = SOURCE.map((row, i) => ({ ...row, Badge__c: `B-${i + 1}` }));
    const heldByTheSame = (): ReturnType<typeof uniqueTarget> => {
      const target = uniqueTarget(false, fields);
      target.records.set(contactId('T', 900), { LastName: 'Copy', Badge__c: 'B-1' });
      return target;
    };

    const dry = await run(heldByTheSame(), false, { dryRun: true }, {}, { fields, rows });
    const ran = await run(heldByTheSame(), false, {}, {}, { fields, rows });

    expect(ran.summary).toMatchObject({ successCount: 2, linkedCount: 1, failedCount: 0 });
    expect(ran.summary.remapTable?.[SOURCE[0]['Id'] as string]).toBe(contactId('T', 900));
    expect(dry.summary).toMatchObject({ wouldInsertCount: 2, linkedCount: 1, failedCount: 0 });
    expect(
      dry.summary.gaps?.find(
        (gap) => gap.field === 'Badge__c' && gap.kind === 'unique_value_collision',
      )?.detail,
    ).toEqual({ colliding: 1, linkedToTheRecordItNames: true });
  });

  it('leaves a second run of the mode everything linked by a unique text nothing touched', async () => {
    const fields = [
      ...contactFields(false),
      field('Badge__c', { length: 10, unique: true, type: 'string' }),
    ];
    const rows = SOURCE.map((row, i) => ({ ...row, Badge__c: `B-${i + 1}` }));
    const everything = {
      anonymization: runAnonymization(
        true,
        GRAPH,
        {},
        (described) => personalFieldsByApiName(new PIIDetector(), described),
        'everything',
      ),
    };
    const target = uniqueTarget(false, fields);

    const first = await run(target, false, everything, {}, { fields, rows });
    const second = await run(target, false, everything, {}, { fields, rows });

    expect(first.summary.successCount).toBe(3);
    expect(second.summary).toMatchObject({ successCount: 0, linkedCount: 3, failedCount: 0 });
    expect(target.records.size).toBe(3);
  });
});

describe('a phone number typed two ways, in a field the target alone holds unique', () => {
  const NUMBERS = ['0171/3920012', '01713920012'];
  const phone = (name: string, more: Partial<FieldInfo> = {}): FieldInfo =>
    field(name, { type: 'phone', length: 40, ...more });
  const contacts = (line: FieldInfo): Contacts => ({
    fields: [...contactFields(false), phone('Phone')],
    target: [...contactFields(false), line],
    rows: NUMBERS.map((Phone, i) => ({
      Id: contactId('S', i + 1),
      LastName: `Person ${i + 1}`,
      Phone,
    })),
  });
  const cases: Array<[string, FieldInfo, ExecuteOptions]> = [
    ['of the same name', phone('Phone', { unique: true }), {}],
    [
      'the field map writes it to',
      phone('Direct_Line__c', { unique: true }),
      { fieldMappings: { Contact: { Phone: 'Direct_Line__c' } } },
    ],
  ];

  it.each(cases)('goes to two records with two numbers, in a field %s', async (_, line, mapped) => {
    const of = contacts(line);
    const target = uniqueTarget(false, of.target);

    const dry = await run(
      target,
      false,
      { anonymization: undefined, dryRun: true, ...mapped },
      {},
      of,
    );
    const { summary } = await run(target, false, { anonymization: undefined, ...mapped }, {}, of);

    expect(dry.summary).toMatchObject({ wouldInsertCount: 2, failedCount: 0 });
    expect(summary).toMatchObject({ successCount: 2, failedCount: 0 });
    const written = [...target.records.values()].map((record) => record[line.name]);
    expect(new Set(written).size).toBe(2);
    for (const number of written) expect(NUMBERS).not.toContain(number);
  });
});

describe('a second clone that anonymizes a contact whose number is one kept for fiction', () => {
  const PHONE = field('Phone', { type: 'phone', length: 40, unique: true, nillable: true });
  const of: Contacts = {
    fields: [...contactFields(false), PHONE],
    rows: [{ Id: contactId('S', 1), LastName: 'Martinez', Phone: '06 39 98 11 22' }],
  };
  const graph: ForgeGraph = {
    ...GRAPH,
    nodes: [
      { ...node(), piiFields: ['LastName', 'Phone'], anonymizeFields: ['LastName', 'Phone'] },
    ],
  };
  const options = (): ExecuteOptions => ({ anonymization: runAnonymization(true, graph) });

  it('is refused for the name the run replaces, in the dry run as in the run, and says the ways out', async () => {
    const target = uniqueTarget(false, of.fields);
    await run(target, false, options(), {}, of);
    // As read, though the run anonymizes the field.
    expect([...target.records.values()].map((record) => record['Phone'])).toEqual([
      '06 39 98 11 22',
    ]);

    const dry = await run(target, false, { ...options(), dryRun: true }, {}, of);
    const again = await run(target, false, options(), {}, of);

    for (const { summary } of [dry, again]) {
      expect(summary).toMatchObject({ successCount: 0, linkedCount: 0, failedCount: 1 });
      const said = JSON.stringify(summary.errors);
      expect(said).toContain("this run replaces this one's name");
      expect(said).not.toContain('anonymizes or cuts');
      expect(said).toContain('give it another number in the source, or leave Phone out of');
      expect(said).toContain(
        'delete what that clone created first, or match the records by an External ID',
      );
    }
    expect(dry.summary.gaps).toContainEqual(
      expect.objectContaining({
        kind: 'unique_value_collision',
        field: 'Phone',
        severity: 'blocking',
        detail: { colliding: 1, nameReplaced: true },
      }),
    );
  });
});
