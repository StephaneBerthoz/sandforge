import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode, MaskingVerification } from '@sandforge/shared';
import { canonicalRecordId } from '../../core/common/existingRecordMatch.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { namesInTextsLines } from '../dataops/namesInTexts.js';
import { personalFieldsOfMode } from '../dataops/everyPersonalField.js';
import { runAnonymization } from './ForgeAnonymizer.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  ExecutionSummary,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeWriteBoundary,
} from './ForgeExecutor.js';
import { anonymizedOfRun, verifyCloneMasking, type CloneOrg } from './forgeMaskingVerify.js';
import { queryAllPages, type QueryPage } from './queryAllPages.js';
import { finishedRunStatus } from './runResult.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone in the mode everything reads each text for the people and the
 * companies of the whole run. A text was compared with the values of its own
 * record alone: a case naming a contact of the same run, an opportunity named
 * after its account, reached the target with the real names.
 */

type Row = Record<string, unknown>;

const id = (prefix: string, n: number, org = 'S'): string =>
  canonicalRecordId(`${prefix}${org}${String(n).padStart(11, '0')}`)!;

const text = (name: string, type = 'string', length = 255): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
  type,
  ...(name === 'Id' ? {} : { length }),
});
const lookup = (name: string, ...referenceTo: string[]): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: true,
  type: 'reference',
  referenceTo,
  nillable: true,
});

const PREFIX: Record<string, string> = {
  Account: '001',
  Contact: '003',
  Lead: '00Q',
  Opportunity: '006',
  Case: '500',
  CaseComment: '00a',
  Asset: '02i',
  ServiceContract: '810',
};

const ACME = id('001', 1);
const ORANGE = id('001', 2);
const MARIE = id('003', 1);
const CASE = id('500', 1);

/** An org: every field its user sees, and the records it holds. */
type Org = Record<string, { fields: FieldInfo[]; rows: Row[] }>;

const SOURCE: Org = {
  Account: {
    fields: [text('Id', 'id'), text('Name'), text('Description', 'textarea', 32000)],
    rows: [
      // Written before the contacts are read.
      { Id: ACME, Name: 'Acme', Description: 'Marie Dupont signs, Rose waters the garden.' },
      { Id: ORANGE, Name: 'Orange', Description: 'Ask Paul Durand.' },
    ],
  },
  Contact: {
    fields: [
      text('Id', 'id'),
      text('FirstName', 'string', 40),
      text('LastName', 'string', 80),
      lookup('AccountId', 'Account'),
      text('Description', 'textarea', 32000),
    ],
    rows: [
      { Id: MARIE, FirstName: 'Marie', LastName: 'Dupont', AccountId: ACME, Description: null },
      {
        Id: id('003', 2),
        FirstName: 'Paul',
        LastName: 'Durand',
        AccountId: ORANGE,
        Description: 'Reports to Marie Dupont of Acme.',
      },
    ],
  },
  Lead: {
    fields: [
      text('Id', 'id'),
      text('FirstName', 'string', 40),
      text('LastName', 'string', 80),
      text('Company'),
    ],
    rows: [{ Id: id('00Q', 1), FirstName: 'Rose', LastName: 'Martin', Company: 'Globex' }],
  },
  Opportunity: {
    fields: [text('Id', 'id'), text('Name', 'string', 120), lookup('AccountId', 'Account')],
    rows: [
      { Id: id('006', 1), Name: 'Acme - Renewal', AccountId: ACME },
      { Id: id('006', 2), Name: 'Orange juice for Acme', AccountId: null },
    ],
  },
  Case: {
    fields: [
      text('Id', 'id'),
      text('Subject'),
      text('SuppliedName', 'string', 80),
      lookup('AccountId', 'Account'),
      lookup('ContactId', 'Contact'),
      text('Description', 'textarea', 32000),
    ],
    rows: [
      {
        Id: CASE,
        Subject: 'DUPONT Marie called, Paris office',
        SuppliedName: 'Zoé Bell',
        AccountId: ACME,
        ContactId: MARIE,
        Description: 'With Rose Martin and Paul Durand, for Acme. Rose and Martin agree.',
      },
    ],
  },
  CaseComment: {
    fields: [text('Id', 'id'), lookup('ParentId', 'Case'), text('CommentBody', 'textarea', 4000)],
    rows: [{ Id: id('00a', 1), ParentId: CASE, CommentBody: 'Zoe Bell of Acme, then Paul Durand' }],
  },
};

function graphOf(
  mode: 'standard' | 'everything',
  source: Org,
  objects = Object.keys(source),
): ForgeGraph {
  const nodes = objects.map((objectApiName): ForgeGraphNode => {
    const { fields, rows } = source[objectApiName];
    const personal = personalFieldsOfMode(
      (described) =>
        described
          .map(({ name }) => name)
          .filter((name) =>
            /^(?:(?:First|Last|Supplied)Name|(?:Supplied)?(?:Email|Phone)|Preferred_First_Name__c)$/.test(
              name,
            ),
          ),
      objectApiName,
      fields.map((field) => ({ ...field, type: field.type ?? '' })),
      mode,
    );
    return {
      objectApiName,
      recordCount: rows.length,
      fieldCount: fields.length,
      status: 'idle',
      progress: 0,
      included: true,
      piiFields: personal,
      anonymizeFields: personal,
      level: 0,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: fields.length - 1,
      estimatedSizeMB: 0,
      estimatedApiCalls: 1,
      batchStrategy: 'rest',
    };
  });
  const edges = objects.flatMap((child) =>
    source[child].fields.flatMap((field) =>
      (field.referenceTo ?? [])
        .filter((parent) => objects.includes(parent))
        .map((parent) => ({
          sourceObject: parent,
          targetObject: child,
          relationshipName: field.name,
          type: 'lookup' as const,
        })),
    ),
  );
  return { nodes, edges, totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 0 };
}

interface Ran {
  summary: ExecutionSummary;
  /** What the target holds of each source record, by its source id. */
  copies: Map<string, Row>;
  /** The statements the source answered, in turn, and the objects written among them. */
  timeline: string[];
  target: Map<string, Map<string, Row>>;
}

/** The contact roles every org has the object of: these have none. */
const NO_ROLE_IN: ReadonlySet<string> = new Set(['CaseContactRole', 'OpportunityContactRole']);

/** What an org answers of an object it does not have, or shows none of to the user. */
const noSuchObject = (errorCode: string, object: string): Error =>
  Object.assign(new Error(`${errorCode}: sObject type '${object}' is not supported.`), {
    errorCode,
  });

/** Clone the org in `mode`, as `options` say. */
async function clone(
  mode: 'standard' | 'everything',
  options: ExecuteOptions = {},
  {
    refuse,
    drop,
    source = SOURCE,
    unticked = [],
    rowsPerPage = 1,
    onPage,
    graphReadIn = mode,
    leftOut = [],
    countsRequests = false,
    readsAtOnce,
  }: {
    refuse?: (soql: string) => boolean;
    /** Whether the connection drops on a statement. */
    drop?: (soql: string) => boolean;
    source?: Org;
    /** The fields the run is told to write as read, on every object. */
    unticked?: readonly string[];
    /** The rows a request of a statement read page by page gives. */
    rowsPerPage?: number;
    /** Told each request of a statement read page by page. */
    onPage?: (soql: string) => void;
    /** The mode the graph names the personal fields of, when not the run's. */
    graphReadIn?: 'standard' | 'everything';
    /** The objects of the source the graph leaves out. */
    leftOut?: readonly string[];
    /** Whether the deps say how many requests they sent. */
    countsRequests?: boolean;
    /**
     * The most rows a read that holds its rows gives, as
     * `--max-records-per-object` sets it, and whether the deps read a
     * statement no other way.
     */
    readsAtOnce?: { most: number; alone: boolean };
  } = {},
): Promise<Ran> {
  const target = new Map<string, Map<string, Row>>();
  const timeline: string[] = [];
  const read = (soql: string): Row[] => {
    timeline.push(soql);
    if (refuse?.(soql)) {
      throw Object.assign(new Error('INVALID_FIELD: No such column on entity'), {
        errorCode: 'INVALID_FIELD',
      });
    }
    if (drop?.(soql)) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const statement = parseSoql(soql);
    if (NO_ROLE_IN.has(statement.object)) return [];
    if (!source[statement.object]) throw noSuchObject('INVALID_TYPE', statement.object);
    const rows = selectFrom(source[statement.object].rows, statement);
    return rows.map((row) =>
      Object.fromEntries((statement.columns ?? []).map((name) => [name, row[name] ?? null])),
    );
  };
  let created = 0;
  const deps: ForgeExecutorDeps = {
    describeFields: async (_org, object) => {
      if (!source[object]) throw noSuchObject('NOT_FOUND', object);
      return source[object].fields;
    },
    queryRecords: async (org, soql, onTruncated) => {
      const rows = org === 'src' ? read(soql) : [];
      const page = (at: number): QueryPage<Row> => ({
        records: rows.slice(at, at + 200),
        done: at + 200 >= rows.length,
        nextRecordsUrl: String(at + 200),
      });
      const { records, truncated } = await queryAllPages<Row>(
        { query: async () => page(0), queryMore: async (next) => page(Number(next)) },
        soql,
        readsAtOnce?.most,
      );
      if (truncated) onTruncated?.();
      return records;
    },
    ...(readsAtOnce?.alone
      ? {}
      : {
          queryPages: (org, soql) =>
            (async function* pages(): AsyncGenerator<Row[]> {
              const rows = org === 'src' ? read(soql) : [];
              for (let at = 0; at < Math.max(1, rows.length); at += rowsPerPage) {
                onPage?.(soql);
                yield rows.slice(at, at + rowsPerPage);
              }
            })(),
        }),
    countRecords: async (_org, soql) => {
      const statement = parseSoql(soql.replace('COUNT()', 'Id'));
      return selectFrom(source[statement.object]?.rows ?? [], statement).length;
    },
    insertRecords: async (_org, object, rows) => {
      timeline.push(`insert ${object}`);
      return rows.map((row) => {
        const newId = id(PREFIX[object], ++created, 'T');
        target.set(object, (target.get(object) ?? new Map<string, Row>()).set(newId, { ...row }));
        return { id: newId, success: true, errors: [] };
      });
    },
    updateRecords: async (_org, _object, rows) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
    isObjectCreatable: async () => true,
    ...(countsRequests
      ? { requestsSent: () => timeline.filter((soql) => soql.startsWith('SELECT')).length }
      : {}),
  };
  const graph = graphOf(
    graphReadIn,
    source,
    Object.keys(source).filter((object) => !leftOut.includes(object)),
  );
  for (const node of graph.nodes) {
    node.anonymizeFields = node.anonymizeFields?.filter((name) => !unticked.includes(name));
  }
  const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => undefined, {
    anonymization: runAnonymization(true, graph, {}, () => [], mode),
    ...options,
  });
  const copies = new Map<string, Row>();
  for (const [sourceId, targetId] of Object.entries(summary.remapTable)) {
    for (const table of target.values()) {
      const row = table.get(targetId);
      if (row) copies.set(sourceId, row);
    }
  }
  return { summary, copies, timeline, target };
}

/**
 * What a verification of the values finds in the copies of a run of the mode everything.
 *
 * @param alter - What the target's automation wrote over since, by the source id of the copy.
 */
async function verified(
  { summary, target }: Ran,
  source: Org,
  alter: Readonly<Record<string, Row>> = {},
  {
    refuse,
    ownersKept = false,
    maxRequests,
    graph = {},
  }: {
    /** Whether the source refuses a statement. */
    refuse?: (soql: string) => boolean;
    ownersKept?: boolean;
    maxRequests?: number;
    /** The fields its graph selected, of the objects another part of the run wrote. */
    graph?: Record<string, string[]>;
  } = {},
): Promise<MaskingVerification> {
  const org = (
    rowsOf: (object: string) => Row[],
    refuses?: (soql: string) => boolean,
  ): CloneOrg => {
    const query = async (soql: string): Promise<{ totalSize: number; records: unknown[] }> => {
      const statement = parseSoql(soql);
      if (refuses?.(soql)) throw noSuchObject('INVALID_FIELD', statement.object);
      if (NO_ROLE_IN.has(statement.object)) return { totalSize: 0, records: [] };
      if (!source[statement.object]) throw noSuchObject('INVALID_TYPE', statement.object);
      const records = selectFrom(rowsOf(statement.object), statement);
      return { totalSize: records.length, records };
    };
    return {
      describe: async (object: string) => {
        if (!source[object]) throw noSuchObject('NOT_FOUND', object);
        return { name: object, fields: source[object].fields };
      },
      query,
      queryAll: query,
    } as CloneOrg;
  };
  const altered = new Map(
    Object.entries(alter).map(([sourceId, row]) => [summary.remapTable[sourceId], row]),
  );
  return verifyCloneMasking(
    {
      source: org((object) => source[object].rows, refuse),
      target: org((object) =>
        [...(target.get(object) ?? [])].map(([rowId, row]) => ({
          ...row,
          ...altered.get(rowId),
          Id: rowId,
        })),
      ),
    },
    {
      runId: 'run',
      records: summary.createdByObject.map(({ objectApiName, sourceIds }) => ({
        objectApiName,
        ids: sourceIds.map((sourceId) => summary.remapTable[sourceId]),
      })),
      remapTable: summary.remapTable,
      anonymized: anonymizedOfRun(graph, summary.anonymizedAsWritten),
      shortTexts: Object.fromEntries(
        (summary.shortTexts ?? []).map(({ objectApiName, fields }) => [objectApiName, fields]),
      ),
      mode: 'everything',
      contactPointsNeutralized: true,
      ...(ownersKept ? { ownersKept: true as const } : {}),
    },
    {
      verificationId: 'v',
      source: { name: 'src' },
      target: { name: 'tgt' },
      ...(maxRequests !== undefined ? { maxRequests } : {}),
    },
  );
}

/** The three ways a run goes: written as read, a page at a time, or read whole first, its names in its own rows alone. */
const WAYS: Array<[string, ExecuteOptions]> = [
  ['object by object', {}],
  ['page by page', { stream: { pageSize: 1 } }],
  ['after everything is read', { beforeWrite: async () => undefined }],
];
/** What a run says whose names it read in whole tables, ahead of its first write. */
const WHOLE = { wholeTables: true } as const;
/** A clone of whole tables keeps the same owners: it says that it looked for no user. */
const SAME_OWNERS = { ownersKept: true } as const;

/** What a run wrote before its comments, as the one that takes it up or retries it is told. */
const allButTheComments = ({ summary }: Ran): Record<string, string> =>
  Object.fromEntries(Object.entries(summary.remapTable).filter(([of]) => !of.startsWith('00a')));

/** How a clone of the whole org goes on, stopped once it had read all but the comments. */
const takenUpAtTheComments = (source: Org): ExecuteOptions['stream'] => ({
  pageSize: 1,
  everything: true,
  resumeAfter: Object.fromEntries(
    Object.entries(source)
      .filter(([object]) => object !== 'CaseComment')
      .map(([object, { rows }]) => [
        object,
        { lastId: String(rows.at(-1)?.['Id']), read: rows.length },
      ]),
  ),
});

describe('a clone in the mode everything, the names of its other records', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(WAYS)('writes in a text the name it writes on the record, read %s', async (_way, how) => {
    const { copies, summary } = await clone('everything', how);
    const of = (sourceId: string): Row => copies.get(sourceId)!;
    const nameOf = (sourceId: string): string =>
      `${String(of(sourceId)['FirstName'])} ${String(of(sourceId)['LastName'])}`;
    const marie = nameOf(MARIE);
    const paul = nameOf(id('003', 2));
    const rose = nameOf(id('00Q', 1));
    const acme = String(of(ACME)['Name']);
    const zoe = String(of(CASE)['SuppliedName']);

    expect(acme).not.toBe('Acme');
    expect(of(ACME)['Description']).toBe(`${marie} signs, Rose waters the garden.`);
    expect(of(ORANGE)['Description']).toBe(`Ask ${paul}.`);
    // Tied to another account than the one the text names: its name stays.
    expect(of(id('003', 2))['Description']).toBe(`Reports to ${marie} of Acme.`);
    expect(of(id('006', 1))['Name']).toBe(`${acme} - Renewal`);
    // Tied to no account: a word like any other.
    expect(of(id('006', 2))['Name']).toBe('Orange juice for Acme');
    const [first, last] = [of(MARIE)['FirstName'], of(MARIE)['LastName']].map(String);
    expect(of(CASE)['Subject']).toBe(`${last} ${first} called, Paris office`);
    expect(of(CASE)['Description']).toBe(
      `With ${rose} and ${paul}, for ${acme}. Rose and Martin agree.`,
    );
    // By its case: the account, and the name the case was opened under.
    expect(of(id('00a', 1))['CommentBody']).toBe(`${zoe} of ${acme}, then ${paul}`);
    // Whoever opened the case gave no address: looked for in the texts about it alone.
    expect(summary.namesInTexts).toEqual({
      people: 4,
      companies: 3,
      sendersApart: 1,
      ...SAME_OWNERS,
      ...(how.beforeWrite ? {} : WHOLE),
    });
  });

  it.each(WAYS)(
    'copies no name nor text as the source holds it of a graph read in the standard mode, read %s',
    async (_way, how) => {
      const ran = await clone('everything', how, { graphReadIn: 'standard' });
      const { copies, summary } = ran;

      expect(copies.get(ACME)!['Name']).not.toBe('Acme');
      expect(copies.get(ORANGE)!['Name']).not.toBe('Orange');
      expect(copies.get(id('00Q', 1))!['Company']).not.toBe('Globex');
      const held = JSON.stringify([...copies.values()]);
      expect(held).not.toMatch(/Marie Dupont|Paul Durand|Rose Martin|Zoe Bell|DUPONT Marie/);
      // What the run says it anonymized is what it wrote, and a verification compares it.
      const said = Object.fromEntries(
        (summary.anonymizedAsWritten ?? []).map((o) => [o.objectApiName, o.fields]),
      );
      expect(said['Account']).toEqual(expect.arrayContaining(['Name', 'Description']));
      expect(said['Lead']).toContain('Company');
      expect((await verified(ran, SOURCE)).verdict).toBe('clean');

      // The standard mode, asked for, copies them as it did.
      const { copies: standard } = await clone('standard', how);
      expect(standard.get(ACME)!['Name']).toBe('Acme');
      expect(standard.get(ORANGE)!['Description']).toBe('Ask Paul Durand.');
    },
  );

  it.each(WAYS)('finds no name of the run left in its copies, read %s', async (_way, how) => {
    const verification = await verified(await clone('everything', how), SOURCE);

    expect(verification.objects.flatMap((object) => object.elsewhere)).toEqual([]);
    expect(verification.verdict).toBe('clean');
  });

  it('finds a real name of the run written in a copy since, which the source’s text did not hold', async () => {
    const ran = await clone('everything');
    const verification = await verified(ran, SOURCE, {
      [CASE]: { Description: 'Seen with Marie Dupont' },
      [id('00a', 1)]: { CommentBody: 'Called Rose Martin back' },
    });

    expect(
      verification.objects.flatMap(({ objectApiName, elsewhere }) =>
        elsewhere.map(({ fieldApiName, as }) => [objectApiName, fieldApiName, as]),
      ),
    ).toEqual([
      ['Case', 'Description', 'name'],
      ['CaseComment', 'CommentBody', 'name'],
    ]);
    expect(verification.verdict).toBe('left');
  });

  it.each(WAYS)(
    'finds a full name of which one field alone is anonymized, read %s',
    async (_way, how) => {
      for (const unticked of ['FirstName', 'LastName']) {
        const { copies } = await clone('everything', how, { unticked: [unticked] });
        const { FirstName: first, LastName: last } = copies.get(MARIE)!;
        expect([first === 'Marie', last === 'Dupont'].filter(Boolean)).toHaveLength(1);
        expect(copies.get(ACME)!['Description']).toBe(
          `${String(first)} ${String(last)} signs, Rose waters the garden.`,
        );
        expect(copies.get(CASE)!['Subject']).toBe(
          `${String(last)} ${String(first)} called, Paris office`,
        );
      }
    },
  );

  it.each(WAYS)(
    'leaves the name of a tool one case was opened under in the texts of the others, read %s',
    async (_way, how) => {
      const source: Org = structuredClone(SOURCE);
      const [first] = source.Case.rows;
      source.Case.rows = [
        { ...first, SuppliedName: 'Microsoft Teams', Description: 'From Microsoft Teams' },
        {
          ...first,
          Id: id('500', 2),
          SuppliedName: 'Zoé Bell',
          Subject: 'Install Microsoft Teams',
        },
      ];
      source.CaseComment.rows = [1, 2].map((n) => ({
        Id: id('00a', n),
        ParentId: id('500', n),
        CommentBody: 'Zoe Bell on Microsoft Teams',
      }));

      const ran = await clone('everything', how, { source });
      const { copies } = ran;

      const [tool, zoe] = [1, 2].map((n) => String(copies.get(id('500', n))!['SuppliedName']));
      expect([tool, zoe].join()).not.toMatch(/Teams|Bell/);
      expect(copies.get(id('500', 1))!['Description']).toBe(`From ${tool}`);
      expect(copies.get(id('500', 2))!['Subject']).toBe('Install Microsoft Teams');
      expect(copies.get(id('00a', 1))!['CommentBody']).toBe(`Zoe Bell on ${tool}`);
      expect(copies.get(id('00a', 2))!['CommentBody']).toBe(`${zoe} on Microsoft Teams`);

      // The verification of the values lists each to read again, no value left,
      // and still counts the one left in its own case.
      const clean = await verified(ran, source);
      expect(clean.verdict).toBe('clean');
      expect(
        clean.objects.flatMap(({ toReadAgain }) =>
          (toReadAgain ?? []).map(({ fieldApiName, as, records }) => [fieldApiName, as, records]),
        ),
      ).toEqual([
        ['Subject', 'sender', 1],
        ['CommentBody', 'sender', 2],
      ]);
      const left = await verified(ran, source, {
        [id('00a', 1)]: { CommentBody: 'Zoe Bell on Microsoft Teams' },
        [id('500', 2)]: { Subject: 'Zoé Bell, Microsoft Teams' },
      });
      expect(left.verdict).toBe('left');
      expect(
        left.objects.flatMap(({ elsewhere }) => elsewhere.map(({ records }) => records)),
      ).toEqual([1, 1]);
    },
  );

  it.each(WAYS)(
    'writes the name, the address and the number a contact gave on their case as those of their record, read %s',
    async (_way, how) => {
      const source: Org = structuredClone(SOURCE);
      source.Case.fields.push(
        text('SuppliedEmail', 'email', 80),
        text('SuppliedPhone', 'string', 40),
      );
      source.Contact.fields.push(text('Email', 'email', 80), text('Phone', 'phone', 40));
      const marie = source.Contact.rows.find((row) => row.Id === MARIE)!;
      Object.assign(marie, { Email: 'marie@mail.example', Phone: '+33 1 23 45 67 81' });
      const [first] = source.Case.rows;
      source.Case.rows = [
        {
          ...first,
          SuppliedName: 'DUPONT Marie',
          SuppliedEmail: 'Marie@mail.example',
          SuppliedPhone: '01 23 45 67 81',
        },
        { ...first, Id: id('500', 2), SuppliedName: 'Robin Hale', SuppliedPhone: '01 23 45 67 99' },
      ];
      const { copies } = await clone('everything', how, { source });

      const contact = copies.get(MARIE)!;
      const [hers, robins] = [CASE, id('500', 2)].map((each) => copies.get(each)!);
      expect(hers.SuppliedName).toBe(`${String(contact.LastName)} ${String(contact.FirstName)}`);
      expect(hers.SuppliedEmail).toBe(contact.Email);
      // The same number, as she typed it there.
      expect(contact.Phone).toMatch(/^\+33 6 39 98 \d\d \d\d$/);
      expect(hers.SuppliedPhone).toBe(String(contact.Phone).replace('+33 ', '0'));
      // Someone the run copies no record of takes a name of nobody.
      expect(robins.SuppliedName).toMatch(/^fake_[0-9a-f]{8}$/);
      expect(robins.SuppliedPhone).toMatch(/^06 39 98 \d\d \d\d$/);
      expect(robins.SuppliedPhone).not.toBe(hers.SuppliedPhone);
    },
  );

  it.each(WAYS)(
    'writes in any text the name of someone who wrote in, whose address says it is theirs, read %s',
    async (_way, how) => {
      const source: Org = structuredClone(SOURCE);
      source.Case.fields.push(text('SuppliedEmail', 'email', 80));
      const [first] = source.Case.rows;
      source.Case.rows = [
        {
          ...first,
          SuppliedName: 'Zoé Bell',
          SuppliedEmail: 'zoe.bell@mail.example',
          Description: null,
        },
        {
          ...first,
          Id: id('500', 2),
          SuppliedName: 'Help Desk',
          SuppliedEmail: 'help.desk@mail.example',
          Subject: 'BELL Zoe called the Help Desk',
          Description: null,
        },
      ];
      // Written before any case is read.
      source.Account.rows[0] = { ...source.Account.rows[0], Description: 'Zoé Bell signs.' };

      const ran = await clone('everything', how, { source });
      const { copies, summary } = ran;

      const zoe = String(copies.get(CASE)!['SuppliedName']);
      expect(zoe).not.toMatch(/Zo[eé]|Bell/);
      expect(copies.get(ACME)!['Description']).toBe(`${zoe} signs.`);
      const desk = String(copies.get(id('500', 2))!['SuppliedName']);
      expect(copies.get(id('500', 2))!['Subject']).toBe(`${zoe} called the ${desk}`);
      expect(summary.namesInTexts).toEqual({
        people: 5,
        companies: 3,
        sendersApart: 1,
        ...SAME_OWNERS,
        ...(how.beforeWrite ? {} : WHOLE),
      });

      const clean = await verified(ran, source);
      expect([clean.verdict, clean.sendersApart]).toEqual(['clean', 1]);
      // Left in a text about something else, the verification of the values finds it.
      const left = await verified(ran, source, {
        [ACME]: { Description: 'Zoé Bell asked the Help Desk.' },
      });
      expect(left.verdict).toBe('left');
      expect(
        left.objects.flatMap(({ objectApiName, elsewhere }) =>
          elsewhere.map(({ as, records }) => [objectApiName, as, records]),
        ),
      ).toEqual([['Account', 'name', 1]]);
    },
  );

  it.each(WAYS)(
    'writes the last name alone of whoever wrote in, whom the case names in a field, read %s',
    async (_way, how) => {
      const source: Org = structuredClone(SOURCE);
      const [first] = source.Case.rows;
      const Description = 'J. Young-Durand signe, M. Young-Durand rappellera. A young man.';
      source.Case.rows = [
        {
          ...first,
          ContactId: null,
          SuppliedName: 'Jean Young-Durand',
          Subject: 'young durand rappelle',
          Description,
        },
      ];
      const ran = await clone('everything', how, { source });
      const copy = ran.copies.get(CASE)!;
      const written = String(copy['SuppliedName']);
      const [one, ...others] = written.split(' ');
      const last = others.join(' ') || one;
      const initial = others.length > 0 ? `${one![0]}. ` : '';
      expect(written).not.toMatch(/Jean|Young|Durand/);
      expect(copy['Subject']).toBe(`${last} rappelle`);
      expect(copy['Description']).toBe(
        `${initial}${last} signe, M. ${last} rappellera. A young man.`,
      );

      expect((await verified(ran, source)).verdict).toBe('clean');
      const left = await verified(ran, source, { [CASE]: { Description } });
      expect(left.verdict).toBe('left');
      expect(left.objects.flatMap(({ elsewhere }) => elsewhere)).toEqual([
        expect.objectContaining({ fieldApiName: 'Description', as: 'name', records: 1 }),
      ]);

      const standard = await clone('standard', how, { source });
      expect(standard.copies.get(CASE)).toMatchObject({ Description });
    },
  );

  it.each(WAYS)(
    'writes the first name alone of the contact a case is about, read %s',
    async (_way, how) => {
      const source: Org = structuredClone(SOURCE);
      const [first] = source.Case.rows;
      const Description = 'Marie rappelle mardi, avec Jean-Marie, à Sainte-Marie.';
      source.Case.rows = [
        { ...first, Subject: 'Rappeler Marie demain', Description },
        { ...first, Id: id('500', 2), ContactId: null, Subject: 'Rappeler Marie demain' },
      ];
      const ran = await clone('everything', how, { source });

      const marie = String(ran.copies.get(MARIE)!['FirstName']);
      expect(marie).not.toBe('Marie');
      expect(ran.copies.get(CASE)!['Subject']).toBe(`Rappeler ${marie} demain`);
      expect(ran.copies.get(CASE)!['Description']).toBe(
        `${marie} rappelle mardi, avec Jean-Marie, à Sainte-Marie.`,
      );
      // A case about no contact says nothing of her.
      expect(ran.copies.get(id('500', 2))!['Subject']).toBe('Rappeler Marie demain');

      // Neither is counted as left; the one written back on her case is.
      expect((await verified(ran, source)).verdict).toBe('clean');
      const left = await verified(ran, source, { [CASE]: { Subject: 'Rappeler Marie demain' } });
      expect(left.objects.flatMap(({ elsewhere }) => elsewhere)).toEqual([
        expect.objectContaining({ fieldApiName: 'Subject', as: 'name', records: 1 }),
      ]);
    },
  );

  it.each(WAYS)(
    'writes the last name alone of the contact a case is about, and of anyone it copies after a title, read %s',
    async (_way, how) => {
      const source: Org = structuredClone(SOURCE);
      const [first] = source.Case.rows;
      const Subject = 'Mme Dupont signale un colis perdu';
      const Description = 'Dupont a rappelé, comme M. Durand.';
      source.Case.rows = [
        { ...first, Subject, Description },
        {
          ...first,
          Id: id('500', 2),
          ContactId: null,
          Subject: 'Dupont, puis Durand',
          Description,
        },
      ];
      const ran = await clone('everything', how, { source });

      const [marie, paul] = [MARIE, id('003', 2)].map((of) =>
        String(ran.copies.get(of)!['LastName']),
      );
      expect(marie).not.toBe('Dupont');
      expect(paul).not.toBe('Durand');
      expect(ran.copies.get(CASE)).toMatchObject({
        Subject: `Mme ${marie} signale un colis perdu`,
        Description: `${marie} a rappelé, comme M. ${paul}.`,
      });
      // Without a title, a case about neither says nothing of them.
      expect(ran.copies.get(id('500', 2))).toMatchObject({
        Subject: 'Dupont, puis Durand',
        Description: `Dupont a rappelé, comme M. ${paul}.`,
      });

      // None of them is counted as left; the one written back on her case is.
      expect((await verified(ran, source)).verdict).toBe('clean');
      const left = await verified(ran, source, { [CASE]: { Subject } });
      expect(left.verdict).toBe('left');
      expect(left.objects.flatMap(({ elsewhere }) => elsewhere)).toEqual([
        expect.objectContaining({ fieldApiName: 'Subject', as: 'name', records: 1 }),
      ]);

      const standard = await clone('standard', how, { source });
      expect(standard.copies.get(CASE)).toMatchObject({ Subject, Description });
    },
  );

  it.each(WAYS)(
    'writes in a text the first name a contact prefers as it writes it on the record, read %s',
    async (_way, how) => {
      const source: Org = structuredClone(SOURCE);
      source.Contact.fields.push(text('Preferred_First_Name__c', 'string', 40));
      source.Contact.rows = source.Contact.rows.map((row) => ({
        ...row,
        Preferred_First_Name__c: row['Id'] === MARIE ? 'Manon' : null,
      }));
      const [first] = source.Case.rows;
      source.Case.rows = [
        { ...first, Subject: 'Rappeler Manon demain', Description: 'DUPONT Manon, puis Marie' },
      ];
      source.CaseComment.rows[0] = {
        ...source.CaseComment.rows[0],
        CommentBody: 'Vu avec Manon Dupont',
      };
      const ran = await clone('everything', how, { source });

      const copy = ran.copies.get(MARIE)!;
      const [marie, last, manon] = ['FirstName', 'LastName', 'Preferred_First_Name__c'].map(
        (name) => String(copy[name]),
      );
      expect(manon).not.toBe('Manon');
      expect(ran.copies.get(CASE)!['Subject']).toBe(`Rappeler ${manon} demain`);
      expect(ran.copies.get(CASE)!['Description']).toBe(`${last} ${manon}, puis ${marie}`);
      expect(ran.copies.get(id('00a', 1))!['CommentBody']).toBe(`Vu avec ${manon} ${last}`);

      expect((await verified(ran, source)).verdict).toBe('clean');
      const left = await verified(ran, source, {
        [id('00a', 1)]: { CommentBody: 'Vu avec Manon Dupont' },
      });
      expect(left.objects.flatMap(({ elsewhere }) => elsewhere)).toHaveLength(1);
    },
  );

  it('leaves two words any sentence says, which the verification of its values does not count', async () => {
    const source: Org = structuredClone(SOURCE);
    source.Contact.rows[0] = { ...source.Contact.rows[0], FirstName: 'Luz', LastName: 'Roja' };
    // A case about someone else: on her own, they are her name.
    source.Case.rows[0] = {
      ...source.Case.rows[0],
      ContactId: id('003', 2),
      Subject: 'La luz roja parpadea',
    };
    const ran = await clone('everything', {}, { source });

    expect(ran.copies.get(CASE)!['Subject']).toBe('La luz roja parpadea');
    const { objects, verdict } = await verified(ran, source);
    expect(objects.flatMap(({ elsewhere }) => elsewhere)).toEqual([]);
    // Said to read again: they may be hers, typed in haste.
    const ofTheCase = objects.find(({ objectApiName }) => objectApiName === 'Case');
    expect(ofTheCase?.toReadAgain).toMatchObject([
      { fieldApiName: 'Subject', as: 'words', records: 1 },
    ]);
    expect(verdict).toBe('clean');
    const planted = await verified(ran, source, { [CASE]: { Subject: 'Seen with Luz Roja' } });
    expect(planted.verdict).toBe('left');
  });

  it.each([
    ['Will', 'Müller', 'will müller called back', '{first} {last} called back'],
    ['Hope', 'de la Tour', 'seen with Hope de la Tour', 'seen with {first} {last}'],
    ['Mark', 'van Dyke', 'mark van dyke: refund', '{first} {last}: refund'],
    ['Will', 'Müller', 'MÜLLER, will', '{last}, {first}'],
  ])(
    'replaces the name of %s %s in the text of another’s record, however it is typed, and the verification finds one left: %s',
    async (FirstName, LastName, text, expected) => {
      const source: Org = structuredClone(SOURCE);
      source.Contact.rows[1] = { ...source.Contact.rows[1], FirstName, LastName };
      source.Case.rows[0] = { ...source.Case.rows[0], Subject: text, Description: text };
      const ran = await clone('everything', {}, { source });

      const copy = ran.copies.get(id('003', 2))!;
      const written = expected
        .replace('{first}', String(copy['FirstName']))
        .replace('{last}', String(copy['LastName']));
      expect(ran.copies.get(CASE)!['Subject']).toBe(written);
      expect(ran.copies.get(CASE)!['Description']).toBe(written);
      expect((await verified(ran, source)).verdict).toBe('clean');
      const left = await verified(ran, source, { [CASE]: { Subject: text } });
      expect(left.verdict).toBe('left');
    },
  );

  it('reads the names before it writes the first record, their Id and name fields alone', async () => {
    const { timeline } = await clone('everything', { stream: { pageSize: 1 } });
    const before = timeline.slice(
      0,
      timeline.findIndex((entry) => entry.startsWith('insert')),
    );

    expect(before.filter((soql) => /LIMIT 200001$/.test(soql)).sort()).toEqual([
      'SELECT Id, FirstName, LastName FROM Contact ORDER BY Id LIMIT 200001',
      'SELECT Id, FirstName, LastName, Company FROM Lead ORDER BY Id LIMIT 200001',
      'SELECT Id, Name FROM Account ORDER BY Id LIMIT 200001',
    ]);
  });

  it('knows the assistant a contact names before the account whose text names her goes in, in no request more', async () => {
    const source: Org = structuredClone(SOURCE);
    source.Contact.fields.push(text('AssistantName', 'string', 40));
    source.Contact.rows[0]['AssistantName'] = 'Rosalie Marchand';
    source.Account.rows[0]['Description'] = 'Call Rosalie Marchand first.';

    const { copies, timeline } = await clone('everything', {}, { source });

    const assistant = String(copies.get(MARIE)?.['AssistantName']);
    expect(assistant).not.toContain('Marchand');
    expect(copies.get(ACME)?.['Description']).toBe(`Call ${assistant} first.`);
    expect(timeline.filter((soql) => /LIMIT 200001$/.test(soql))).toHaveLength(3);
    expect(timeline).toContain(
      'SELECT Id, FirstName, LastName, AssistantName FROM Contact ORDER BY Id LIMIT 200001',
    );
  });

  it('reads no more of a run that reads everything first, whose names it holds', async () => {
    const { timeline } = await clone('everything', { beforeWrite: async () => undefined });

    expect(timeline.filter((soql) => soql.includes('LIMIT 200001'))).toEqual([]);
  });

  it('reads them under the filter of the object', async () => {
    const { timeline } = await clone('everything', {
      objectSoqlFilters: { Contact: "LastName = 'Durand'" },
    });

    expect(timeline).toContain(
      "SELECT Id, FirstName, LastName FROM Contact WHERE (LastName = 'Durand') ORDER BY Id LIMIT 200001",
    );
  });

  it.each(WAYS)(
    'writes in a comment a run left to write no name of the case it had written, retried and read %s',
    async (_way, how) => {
      const before = allButTheComments(await clone('everything', how));

      const { copies, summary } = await clone('everything', { ...how, writtenBefore: before });

      expect([...copies.keys()]).toEqual([id('00a', 1)]);
      expect(copies.get(id('00a', 1))?.['CommentBody']).not.toMatch(
        /Zoe Bell|of Acme,|Paul Durand/,
      );
      expect(finishedRunStatus(summary)).toBe('success');
    },
  );

  describe('taking up a run stopped once its cases were written', () => {
    const resumed = async (
      org: Parameters<typeof clone>[2] = {},
      options: ExecuteOptions = {},
    ): Promise<Ran> =>
      clone(
        'everything',
        {
          writtenBefore: allButTheComments(await clone('everything')),
          stream: takenUpAtTheComments(SOURCE),
          ...options,
        },
        org,
      );
    const BY_ID = `SELECT Id, SuppliedName, AccountId, ContactId FROM Case WHERE Id IN ('${CASE}')`;

    it('reads by its id the case a comment is on, for the names it holds and those it points at', async () => {
      const { copies, summary, timeline } = await resumed();

      expect(copies.get(id('00a', 1))?.['CommentBody']).not.toMatch(
        /Zoe Bell|of Acme,|Paul Durand/,
      );
      expect(timeline.filter((soql) => soql === BY_ID)).toHaveLength(1);
      expect(finishedRunStatus(summary)).toBe('success');
    });

    it('verifies to none of its companies left, and finds one written back, whose account the part before wrote', async () => {
      const ran = await resumed();
      const everyField = { Account: ['Name', 'Description'], Case: ['SuppliedName'] };
      const comment = id('00a', 1);
      expect((await verified(ran, SOURCE, {}, { graph: everyField })).verdict).toBe('clean');

      const again = await verified(
        ran,
        SOURCE,
        { [comment]: { CommentBody: 'Called for Acme' } },
        { graph: everyField },
      );
      expect(again.verdict).toBe('left');
      expect(again.objects.flatMap(({ elsewhere }) => elsewhere)).toEqual([
        {
          fieldApiName: 'CommentBody',
          as: 'company',
          records: 1,
          ids: [ran.summary.remapTable[comment]],
        },
      ]);
    });

    it('says the case the source refused, and ends partial', async () => {
      const { summary } = await resumed({ refuse: (soql) => soql === BY_ID });

      expect(summary.namesInTexts?.unread).toEqual([
        { objectApiName: 'Case', code: 'INVALID_FIELD' },
      ]);
      expect(finishedRunStatus(summary)).toBe('partial');
    });
  });

  it('asks again for the names a dropped connection kept from it, and ends a success', async () => {
    vi.useFakeTimers();
    let drops = 2;
    const run = clone(
      'everything',
      {},
      { drop: (soql) => /FROM Contact .*LIMIT 200001$/.test(soql) && drops-- > 0 },
    );
    await vi.runAllTimersAsync();
    const { copies, summary } = await run;

    expect(String(copies.get(ACME)?.['Description'])).not.toMatch(/Marie|Dupont/);
    expect(summary.namesInTexts).toEqual({
      people: 4,
      companies: 3,
      sendersApart: 1,
      ...SAME_OWNERS,
      ...WHOLE,
    });
    expect(finishedRunStatus(summary)).toBe('success');
  });

  it('goes on without the names an org refuses, says which, and ends partial', async () => {
    const { copies, summary } = await clone(
      'everything',
      {},
      { refuse: (soql) => /FROM Contact .*LIMIT 200001$/.test(soql) },
    );

    // The account went in before its contact was read: its text kept the name.
    expect(copies.get(ACME)?.['Description']).toBe('Marie Dupont signs, Rose waters the garden.');
    expect(copies.get(CASE)?.['Subject']).not.toContain('DUPONT');
    expect(summary.namesInTexts).toEqual({
      people: 4,
      companies: 3,
      sendersApart: 1,
      unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }],
      ...SAME_OWNERS,
      ...WHOLE,
    });
    expect(finishedRunStatus(summary)).toBe('partial');
  });

  /** The source, with fields its user does not see. */
  const without = (object: string, hidden: readonly string[]): Org => ({
    ...SOURCE,
    [object]: {
      ...SOURCE[object],
      fields: SOURCE[object].fields.filter(({ name }) => !hidden.includes(name)),
    },
  });

  it.each(WAYS)(
    'says whose first or last name its user does not see, and ends partial, read %s',
    async (_way, how) => {
      for (const hidden of [['FirstName'], ['LastName'], ['FirstName', 'LastName']]) {
        const ran = await clone('everything', how, { source: without('Contact', hidden) });

        expect(ran.summary.namesInTexts?.unread).toEqual([
          { objectApiName: 'Contact', code: 'INVALID_FIELD' },
        ]);
        expect(finishedRunStatus(ran.summary)).toBe('partial');
      }
    },
  );

  it.each(WAYS)(
    'says nothing of a name hidden from its user where nobody holds one, read %s',
    async (_way, how) => {
      const nobody = without('Contact', ['FirstName']);
      nobody['Contact'] = { ...nobody['Contact'], rows: [] };
      // Business accounts alone, in an org that has person accounts.
      nobody['Account'] = {
        fields: [...nobody['Account'].fields, text('IsPersonAccount', 'boolean')],
        rows: nobody['Account'].rows.map((row) => ({ ...row, IsPersonAccount: false })),
      };
      const { summary } = await clone('everything', how, { source: nobody });

      expect(summary.namesInTexts?.unread).toBeUndefined();
      expect(finishedRunStatus(summary)).toBe('success');
    },
  );

  it.each(WAYS)(
    'says a name hidden from its user on the person accounts it copies, read %s',
    async (_way, how) => {
      const people = without('Account', []);
      people['Account'] = {
        fields: [
          ...people['Account'].fields,
          text('IsPersonAccount', 'boolean'),
          text('LastName', 'string', 80),
        ],
        rows: people['Account'].rows.map((row, at) => ({
          ...row,
          IsPersonAccount: at === 1,
          LastName: at === 1 ? 'Durand' : null,
        })),
      };
      const { summary } = await clone('everything', how, { source: people });

      expect(summary.namesInTexts?.unread).toEqual([
        { objectApiName: 'Account', code: 'INVALID_FIELD' },
      ]);
    },
  );

  it('says it in a simulation too, and never of a run in the mode standard', async () => {
    const source = without('Contact', ['FirstName']);
    const dry = await clone('everything', { dryRun: true }, { source });
    const standard = await clone('standard', {}, { source });

    expect(dry.summary.namesInTexts?.unread).toEqual([
      { objectApiName: 'Contact', code: 'INVALID_FIELD' },
    ]);
    expect(standard.summary.namesInTexts).toBeUndefined();
    expect(finishedRunStatus(standard.summary)).toBe('success');
  });

  it('says nothing of a hidden first name beside a last name the user chose to write as read', async () => {
    const { summary } = await clone(
      'everything',
      {},
      { source: without('Contact', ['FirstName']), unticked: ['LastName'] },
    );

    expect(summary.namesInTexts?.unread).toBeUndefined();
  });

  it('says whose names it read: of a clone of one record, those of the records it copies alone', async () => {
    const of = { rootRecordId: ACME, rootObjectApiName: 'Account' };
    const { summary, timeline } = await clone('everything', of);

    expect(timeline.filter((soql) => soql.includes('LIMIT 200001'))).toEqual([]);
    expect(summary.namesInTexts).toBeDefined();
    expect(summary.namesInTexts).not.toHaveProperty('wholeTables');
    expect(namesInTextsLines(summary.namesInTexts, false)[0]).toMatch(
      /^texts read for the names of the run: .*does not copy and none of its records points at\)$/,
    );
  });

  it('says whose names it read: of whole tables, those past a cap too, and past no filter', async () => {
    const said = async (how: ExecuteOptions): Promise<string> =>
      namesInTextsLines((await clone('everything', how)).summary.namesInTexts, false)[0];
    const every = { Account: "Name != ''", Contact: "LastName != ''", Lead: "LastName != ''" };

    expect(await said({})).toContain('those of records the run does not copy included');
    expect(await said({ objectSoqlFilters: every })).toMatch(
      /^texts read for the names of the run/,
    );
    expect(await said({ objectSoqlFilters: every, maxRecordsPerObject: 1 })).toContain(
      'those of records the run does not copy included',
    );
  });

  it('counts the reads of the names in what the gate of a whole org weighs', async () => {
    const boundaries: ForgeWriteBoundary[] = [];
    const reads = async (mode: 'standard' | 'everything'): Promise<number> => {
      await clone(mode, {
        dryRun: true,
        stream: { everything: true },
        beforeWrite: async (boundary) => {
          boundaries.push(boundary);
        },
      });
      return boundaries.at(-1)?.wholeOrg?.sourceReads ?? NaN;
    };

    const standard = await reads('standard');
    // A request each for the accounts, the contacts and the leads.
    expect(await reads('everything')).toBe(standard + 3);
  });

  it.each([
    ['capped on each object', { maxRecordsPerObject: 100 }, {}],
    [
      'taken up near the end of its contacts',
      {},
      { Contact: { lastId: id('003', 9_000), read: 9_000 } },
    ],
  ])(
    'announces the requests that read the names of the whole table, of a run %s',
    async (_which, options, resumeAfter) => {
      const source: Org = Object.fromEntries(
        Object.entries(SOURCE).map(([object, { fields }]) => [object, { fields, rows: [] }]),
      );
      source.Contact.rows = Array.from({ length: 9_004 }, (_, n) => ({
        Id: id('003', n + 1),
        FirstName: 'Marie',
        LastName: `Dupont ${n}`,
        AccountId: null,
        Description: null,
      }));
      let read = 0;
      const announced = async (mode: 'standard' | 'everything'): Promise<number> => {
        const boundaries: ForgeWriteBoundary[] = [];
        await clone(
          mode,
          {
            dryRun: true,
            stream: { everything: true, resumeAfter },
            beforeWrite: async (boundary) => {
              boundaries.push(boundary);
            },
            ...options,
          },
          {
            source,
            rowsPerPage: 2_000,
            onPage: (soql) => {
              if (soql.endsWith('LIMIT 200001')) read++;
            },
          },
        );
        return boundaries[0]?.wholeOrg?.sourceReads ?? NaN;
      };

      const standard = await announced('standard');
      expect(read).toBe(0);
      const more = (await announced('everything')) - standard;
      // The accounts and the leads, one page each, and the 9,004 contacts.
      expect(read).toBe(1 + 1 + 5);
      expect(more).toBe(read);
    },
  );

  it('leaves every text as read in the mode standard, and reads no name ahead', async () => {
    const { copies, summary, timeline } = await clone('standard');

    expect(copies.get(id('006', 1))?.['Name']).toBe('Acme - Renewal');
    expect(copies.get(CASE)?.['Subject']).toBe('DUPONT Marie called, Paris office');
    expect(copies.get(ACME)?.['Description']).toBe('Marie Dupont signs, Rose waters the garden.');
    expect(summary).not.toHaveProperty('namesInTexts');
    expect(timeline.filter((soql) => soql.includes('LIMIT 200001'))).toEqual([]);
  });
});

/*
 * One text of one line read at once by everything that reads it — the names
 * of the run, a name held whole, a phone dialled at home, the company it is
 * tied to —, each beside something that looks like it and is none.
 */
describe('a clone in the mode everything, a one-line text that holds all it is read for', () => {
  const LUMIERE = 'Lumiere Fictive SAS';
  const SITE = 'https://www.lumiere-fictive.example';
  const names = (): FieldInfo[] => [
    text('Id', 'id'),
    text('Name', 'string', 120),
    lookup('AccountId', 'Account'),
  ];
  const named = (prefix: string): Row[] => [
    { Id: id(prefix, 1), Name: `${LUMIERE} - renouvellement`, AccountId: ACME },
    // Tied to no account: the words are nobody's.
    { Id: id(prefix, 2), Name: `${LUMIERE} - renouvellement`, AccountId: null },
    // Without its legal form, as an account is named most often.
    { Id: id(prefix, 3), Name: 'Lumiere Fictive - renouvellement', AccountId: ACME },
    { Id: id(prefix, 4), Name: 'Lumiere Fictive - renouvellement', AccountId: null },
  ];
  const org: Org = {
    Account: {
      fields: [
        text('Id', 'id'),
        text('Name'),
        text('Website', 'url'),
        text('Reference__c'),
        text('Contract_Url__c', 'url'),
        text('Description', 'textarea', 32000),
      ],
      rows: [
        {
          Id: ACME,
          Name: LUMIERE,
          Website: SITE,
          Reference__c: `lumiere-fictive.example/, ${SITE}/contact, ${SITE}`,
          Contract_Url__c: 'https://files.example/42',
          Description: 'Lumiere Fictive a signé.',
        },
        { Id: ORANGE, Name: 'Orange SA' },
        { Id: id('001', 3), Name: 'Total SE' },
      ],
    },
    Contact: {
      fields: [
        text('Id', 'id'),
        text('FirstName', 'string', 40),
        text('LastName', 'string', 80),
        text('Spouse_Name__c', 'string', 80),
      ],
      rows: [
        { Id: MARIE, FirstName: 'Marie', LastName: 'Dupont', Spouse_Name__c: 'Rosalie Marchand' },
        { Id: id('003', 2), FirstName: 'Rose', LastName: 'Waters', Spouse_Name__c: null },
      ],
    },
    Opportunity: { fields: names(), rows: named('006') },
    Asset: { fields: names(), rows: named('02i') },
    ServiceContract: { fields: names(), rows: named('810') },
    Case: {
      fields: [text('Id', 'id'), text('Subject'), lookup('AccountId', 'Account')],
      rows: [
        {
          Id: CASE,
          Subject:
            `DUPONT Marie (Tel 0612345678) and Rosalie Marchand, 06 12 34 56 79, for ${LUMIERE}: ` +
            'order 0498070615, Rose waters the garden, Marie Laforet lamp, Rosalie Marchandise, ' +
            `Lumiere Fictivement, Lumiere Fictive S.A.S.U., ${SITE}`,
          AccountId: ACME,
        },
        { Id: id('500', 2), Subject: 'Orange box, an orange box, Orange SA', AccountId: ORANGE },
        { Id: id('500', 3), Subject: 'Total 1 200 EUR, Total SE', AccountId: id('001', 3) },
      ],
    },
  };

  it.each(WAYS)('replaces each and leaves what looks like it, read %s', async (_way, how) => {
    const { copies } = await clone('everything', how, { source: org });
    const of = (sourceId: string): Row => copies.get(sourceId)!;
    const marie = of(MARIE);
    const company = String(of(ACME)['Name']);
    const spouse = String(marie['Spouse_Name__c']);
    const subject = String(of(CASE)['Subject']);
    const phones = subject.match(/063998\d{4}|06 39 98 \d\d \d\d/g) ?? [];

    expect(company).not.toContain('Lumiere');
    expect(spouse).not.toContain('Marchand');
    expect(phones).toHaveLength(2);
    expect(subject).toBe(
      `${String(marie['LastName'])} ${String(marie['FirstName'])} (Tel ${phones[0]}) and ` +
        `${spouse}, ${phones[1]}, for ${company}: ` +
        'order 0498070615, Rose waters the garden, Marie Laforet lamp, Rosalie Marchandise, ' +
        // A link is left whole, but for the address its own record holds.
        `Lumiere Fictivement, ${company}, ${SITE}`,
    );
    // A company named by a word of any text is found by its whole name alone.
    const nameOf = (sourceId: string): string => String(of(sourceId)['Name']);
    expect(of(id('500', 2))['Subject']).toBe(`Orange box, an orange box, ${nameOf(ORANGE)}`);
    expect(of(id('500', 3))['Subject']).toBe(`Total 1 200 EUR, ${nameOf(id('001', 3))}`);
    // The site the run empties on the account goes from its own texts.
    expect(of(ACME)).toMatchObject({
      Website: null,
      Reference__c: `[REDACTED], ${SITE}/contact, [REDACTED]`,
      Contract_Url__c: 'https://files.example/42',
      Description: `${company} a signé.`,
    });
  });

  it('leaves in the mode standard the site it copies, in a text as in its field', async () => {
    const { copies } = await clone('standard', {}, { source: org });

    expect(copies.get(ACME)).toMatchObject({
      Website: SITE,
      Reference__c: `lumiere-fictive.example/, ${SITE}/contact, ${SITE}`,
    });
  });

  it.each(['006', '02i', '810'])(
    'replaces the name of its own account in the name of a record, the rest kept: %s',
    async (prefix) => {
      const everything = await clone('everything', {}, { source: org });
      const company = String(everything.copies.get(ACME)?.['Name']);

      expect(everything.copies.get(id(prefix, 1))?.['Name']).toBe(`${company} - renouvellement`);
      expect(everything.copies.get(id(prefix, 2))?.['Name']).toBe(`${LUMIERE} - renouvellement`);
      expect(everything.copies.get(id(prefix, 3))?.['Name']).toBe(`${company} - renouvellement`);
      expect(everything.copies.get(id(prefix, 4))?.['Name']).toBe(
        'Lumiere Fictive - renouvellement',
      );

      const standard = await clone('standard', {}, { source: org });
      expect(standard.copies.get(id(prefix, 1))?.['Name']).toBe(`${LUMIERE} - renouvellement`);
      expect(standard.copies.get(id(prefix, 3))?.['Name']).toBe('Lumiere Fictive - renouvellement');
    },
  );

  it('verifies to no company left, what it leaves on purpose uncounted, and counts the short name written back', async () => {
    const ran = await clone('everything', {}, { source: org });
    const companiesLeft = async (alter?: Record<string, Row>) =>
      (await verified(ran, org, alter)).objects
        .flatMap((object) => object.elsewhere)
        .filter((found) => found.as === 'company');
    expect(await companiesLeft()).toEqual([]);

    const tied = id('006', 3);
    expect(await companiesLeft({ [tied]: { Name: 'Lumiere Fictive - renouvellement' } })).toEqual([
      { fieldApiName: 'Name', as: 'company', records: 1, ids: [ran.summary.remapTable[tied]] },
    ]);
  });
});

/*
 * Whom the records copied point at, and the run does not copy: a case cloned
 * without its contacts went in with the full name of the one it is about.
 */
describe('a clone in the mode everything, the people its records point at', () => {
  const ASTRID = id('003', 3);
  const LEO = id('00Q', 2);
  const OWNER = id('005', 1);
  const ATLAS = id('001', 3);

  /** The org, with someone a case names by its lookup and an account by a relation, and others. */
  const pointing = (): Org => {
    const source: Org = structuredClone(SOURCE);
    source.Account.rows.push({
      Id: ATLAS,
      Name: 'Atlas Partners',
      Description: 'Compte suivi par Astrid Lindqvist, avec Léo Marchetti.',
    });
    source.Contact.rows.push({
      Id: ASTRID,
      FirstName: 'Astrid',
      LastName: 'Lindqvist',
      AccountId: ORANGE,
      Description: null,
    });
    source.Lead.rows.push({ Id: LEO, FirstName: 'Léo', LastName: 'Marchetti', Company: 'Initech' });
    source.Case.fields.push(lookup('Parrain__c', 'Lead'), lookup('OwnerId', 'Group', 'User'));
    source.Case.rows = [
      {
        Id: CASE,
        Subject: 'Colis de Astrid Lindqvist pour Atlas Partners',
        SuppliedName: null,
        AccountId: ATLAS,
        ContactId: ASTRID,
        Parrain__c: LEO,
        OwnerId: OWNER,
        Description: 'Rappeler Astrid demain. Vu avec Léo Marchetti et Nadia Ferrand.',
      },
    ];
    source.CaseComment.rows = [];
    source.AccountContactRelation = {
      fields: [text('Id', 'id'), lookup('AccountId', 'Account'), lookup('ContactId', 'Contact')],
      rows: [{ Id: id('07k', 1), AccountId: ATLAS, ContactId: ASTRID }],
    };
    source.User = {
      fields: [
        text('Id', 'id'),
        text('FirstName', 'string', 40),
        text('LastName', 'string', 80),
        text('UserType', 'picklist'),
      ],
      rows: [{ Id: OWNER, FirstName: 'Nadia', LastName: 'Ferrand', UserType: 'Standard' }],
    };
    return source;
  };
  const LEFT_OUT = ['Contact', 'Lead', 'AccountContactRelation', 'User'];

  it.each(WAYS)(
    'writes one made-up name for a contact and a lead left out, in every text, read %s',
    async (_way, how) => {
      const ran = await clone('everything', how, { source: pointing(), leftOut: LEFT_OUT });
      const { copies, summary } = ran;
      const subject = String(copies.get(CASE)!['Subject']);
      const astrid = /^Colis de (\S+ \S+) pour /.exec(subject)?.[1];
      const description = String(copies.get(CASE)!['Description']);

      expect(astrid).toBeDefined();
      expect(astrid).not.toMatch(/Astrid|Lindqvist/);
      expect(copies.get(ATLAS)!['Description']).toMatch(
        new RegExp(`^Compte suivi par ${astrid}, avec (?!Léo)\\S+ (?!Marchetti)\\S+\\.$`),
      );
      const leo = /avec (\S+ \S+)\.$/.exec(String(copies.get(ATLAS)!['Description']))![1];
      // Whoever the case is about by the first name alone too, as a contact copied.
      expect(description).toBe(
        `Rappeler ${astrid!.split(' ')[0]} demain. Vu avec ${leo} et Nadia Ferrand.`,
      );
      // Nobody left out is written.
      expect([...copies.keys()].some((of) => of.startsWith('003') || of.startsWith('00Q'))).toBe(
        false,
      );
      expect(summary.namesInTexts?.unread).toBeUndefined();
      expect(finishedRunStatus(summary)).toBe('success');
    },
  );

  it.each(WAYS)(
    'says a contact the source does not show, which its records point at all the same, read %s',
    async (_way, how) => {
      const source = pointing();
      source.Contact.rows = source.Contact.rows.filter(({ Id }) => Id !== ASTRID);
      const { summary, copies } = await clone('everything', how, { source, leftOut: LEFT_OUT });

      expect(summary.namesInTexts?.unread).toEqual([
        { objectApiName: 'Contact', code: 'RECORD_NOT_VISIBLE' },
      ]);
      expect(finishedRunStatus(summary)).toBe('partial');
      expect(copies.size).toBeGreaterThan(0);
    },
  );

  /** The org, a case and its comment about the account left out. */
  const aboutACompany = (): Org => {
    const source = pointing();
    source.Case.rows[0]['Subject'] = 'Devis Atlas Partners, atlas relié';
    source.CaseComment.rows = [
      { Id: id('00a', 1), ParentId: CASE, CommentBody: 'ATLAS PARTNERS rappelle, pas Acme.' },
    ];
    return source;
  };
  const WITHOUT_ACCOUNTS = [...LEFT_OUT, 'Account'];

  it.each(WAYS)(
    'writes one made-up name for the company of an account left out, in the texts tied to it, read %s',
    async (_way, how) => {
      const ran = await clone('everything', how, {
        source: aboutACompany(),
        leftOut: WITHOUT_ACCOUNTS,
      });
      const { copies, summary, timeline } = ran;
      const made = /^Devis (.+), atlas relié$/.exec(String(copies.get(CASE)!['Subject']))?.[1];

      expect(made).toMatch(/^(?!Atlas)\S/);
      expect(copies.get(id('00a', 1))!['CommentBody']).toBe(`${made} rappelle, pas Acme.`);
      expect(copies.has(ATLAS)).toBe(false);
      // Its contacts' account and its case's, each asked for once.
      const accounts = timeline.filter((soql) => / FROM Account /.test(soql));
      for (const soql of accounts)
        expect(soql).toMatch(/^SELECT Id, Name FROM Account WHERE Id IN/);
      expect(accounts.flatMap((soql) => soql.match(/'\w+'/g)).sort()).toEqual([
        `'${id('001', 1)}'`,
        `'${ATLAS}'`,
      ]);
      expect(summary.namesInTexts).toMatchObject({ companies: 2 });
      expect(finishedRunStatus(summary)).toBe('success');
    },
  );

  it.each(WAYS)(
    'says an account the source does not show, the company of which a text may name, read %s',
    async (_way, how) => {
      const source = aboutACompany();
      source.Account.rows = source.Account.rows.filter(({ Id }) => Id !== ATLAS);
      const { summary } = await clone('everything', how, { source, leftOut: WITHOUT_ACCOUNTS });

      expect(summary.namesInTexts?.unread).toEqual([
        { objectApiName: 'Account', code: 'RECORD_NOT_VISIBLE' },
      ]);
      expect(finishedRunStatus(summary)).toBe('partial');
    },
  );

  it('asks for no account it copies whole, nor for any whose name it is told to write as read', async () => {
    const byIds = async (how: Parameters<typeof clone>[2]): Promise<string[]> =>
      (await clone('everything', {}, how)).timeline.filter((soql) =>
        / FROM Account WHERE Id IN /.test(soql),
      );
    const source = aboutACompany();
    // One the source shows to no one: known whole, the table says so.
    source.Case.rows[0]['AccountId'] = id('001', 9);

    expect(await byIds({ source, leftOut: LEFT_OUT })).toEqual([]);
    expect(await byIds({ source, leftOut: LEFT_OUT, unticked: ['Name'] })).toEqual([]);
  });

  it('takes the company of the case an earlier run wrote for the comment it left to write', async () => {
    const source = aboutACompany();
    const at = { source, leftOut: WITHOUT_ACCOUNTS };
    const first = await clone('everything', { stream: { pageSize: 1 } }, at);
    const second = await clone(
      'everything',
      { stream: { pageSize: 1 }, writtenBefore: allButTheComments(first) },
      at,
    );

    const body = String(second.copies.get(id('00a', 1))!['CommentBody']);
    expect([...second.copies.keys()]).toEqual([id('00a', 1)]);
    expect(body).toMatch(/^(?!ATLAS).+ rappelle, pas Acme\.$/i);
  });

  it.each<[string, ExecuteOptions, ExecuteOptions?]>([
    [
      'of the whole org, taken up',
      { stream: { pageSize: 1, everything: true } },
      { stream: takenUpAtTheComments(pointing()) },
    ],
    ['retried, read page by page', { stream: { pageSize: 1 } }],
    ['retried, written once everything is read', { beforeWrite: async () => undefined }],
  ])(
    'writes on the comment a clone left to write what it wrote on the case, %s',
    async (_way, how, then = how) => {
      const source = pointing();
      const COMMENT = id('00a', 1);
      source.CaseComment.rows = [
        { Id: COMMENT, ParentId: CASE, CommentBody: 'Astrid Lindqvist rappelle. Astrid insiste.' },
      ];
      const first = await clone('everything', how, { source, leftOut: LEFT_OUT });
      const second = await clone(
        'everything',
        { ...then, writtenBefore: allButTheComments(first) },
        { source, leftOut: LEFT_OUT },
      );
      const body = String(second.copies.get(COMMENT)!['CommentBody']);

      expect([...second.copies.keys()]).toEqual([COMMENT]);
      expect(first.copies.get(CASE)!['Subject']).not.toMatch(/Astrid|Lindqvist/);
      expect(body).toMatch(/^(?!Astrid)(\S+) (?!Lindqvist)\S+ rappelle\. \1 insiste\.$/);
      expect(finishedRunStatus(second.summary)).toBe('success');
    },
  );

  it('reads by their ids whom the records of a sample point at, and no whole table', async () => {
    const keepAt = mkdtempSync(join(tmpdir(), 'forge-names-'));
    try {
      const bytes = 100_000 * 1024;
      const { copies, summary, timeline } = await clone(
        'everything',
        {
          owners: 'me',
          stream: {
            everything: true,
            writeWindow: 200,
            secondPassPageSize: 200,
            sample: {
              options: {},
              budget: async () => ({
                budget: { bytes, limitedBy: 'storage' },
                bytesLimit: 'storage',
                roomBytes: bytes,
              }),
              keepAt: join(keepAt, 'run.sample'),
              fingerprint: 'setup1',
            },
          },
        },
        { source: pointing(), leftOut: LEFT_OUT },
      );
      const held = JSON.stringify([...copies.values()]);

      expect(copies.has(CASE)).toBe(true);
      expect(held).not.toMatch(/Astrid|Lindqvist|Marchetti|Nadia|Ferrand/);
      expect(timeline).toContain(`SELECT Id, FirstName, LastName FROM Lead WHERE Id IN ('${LEO}')`);
      expect(timeline.filter((soql) => /FROM (Contact|Lead|User) ORDER BY/.test(soql))).toEqual([]);
      expect(finishedRunStatus(summary)).toBe('success');
    } finally {
      rmSync(keepAt, { recursive: true, force: true });
    }
  });

  it('leaves out the owners it keeps by name, and reads the others for one it does not', async () => {
    const source = pointing();
    const kept = await clone('everything', { owners: 'same' }, { source, leftOut: LEFT_OUT });
    const mine = await clone(
      'everything',
      { owners: 'me', beforeWrite: async () => undefined },
      { source, leftOut: LEFT_OUT },
    );

    expect(kept.copies.get(CASE)!['Description']).toContain('Nadia Ferrand');
    expect(kept.timeline.some((soql) => /LastName.* FROM User/.test(soql))).toBe(false);
    expect(mine.copies.get(CASE)!['Description']).not.toMatch(/Nadia|Ferrand/);
  });

  it('reads whom the records point at by their ids, once each, and nobody else', async () => {
    const { timeline } = await clone(
      'everything',
      { beforeWrite: async () => undefined },
      { source: pointing(), leftOut: LEFT_OUT },
    );
    const asked = timeline.filter((soql) =>
      /FROM (Contact|Lead|AccountContactRelation)\b/.test(soql),
    );

    const accounts = [ACME, ORANGE, ATLAS].map((each) => `'${each}'`).join(', ');
    // Those of the accounts, by either way they are tied to them: Astrid is
    // among them, and the case's lookup asks for no one more.
    expect(asked).toEqual([
      'SELECT Id, FirstName, LastName, AccountId FROM Contact ' +
        `WHERE AccountId IN (${accounts}) ORDER BY Id LIMIT 2000`,
      'SELECT Id, ContactId FROM AccountContactRelation ' +
        `WHERE AccountId IN (${accounts}) ORDER BY Id LIMIT 2000`,
      `SELECT Id, FirstName, LastName FROM Lead WHERE Id IN ('${LEO}')`,
    ]);
  });

  it.each<[string, ExecuteOptions, boolean]>([
    ['by its ids', { beforeWrite: async () => undefined }, false],
    ['by its ids, from deps with no cursor', { beforeWrite: async () => undefined }, true],
    ['in its whole table', { stream: { pageSize: 200 } }, false],
    ['in its whole table, from deps with no cursor', { stream: { pageSize: 200 } }, true],
  ])(
    'reads every contact of an account of more than the run reads of an object, %s',
    async (_way, how, alone) => {
      const source = pointing();
      const some = Array.from({ length: 1_501 }, (_, n) => ({
        Id: id('003', 100 + n),
        FirstName: 'Remy',
        LastName: `Fernford${String.fromCharCode(97 + (n % 26))}`,
        AccountId: ATLAS,
        Description: null,
      }));
      Object.assign(some.at(-1)!, { FirstName: 'Astrid', LastName: 'Ozanne' });
      source.Contact.rows.push(...some);
      source.Account.rows[2]['Description'] = 'Suivi par Astrid Ozanne.';
      const { copies, summary } = await clone('everything', how, {
        source,
        leftOut: LEFT_OUT,
        rowsPerPage: 200,
        readsAtOnce: { most: 1_000, alone },
      });

      expect(copies.get(ATLAS)!['Description']).toMatch(
        /^Suivi par (?!Astrid)\S+ (?!Ozanne)\S+\.$/,
      );
      expect(summary.namesInTexts?.past).toBeUndefined();
      expect(finishedRunStatus(summary)).toBe('success');
    },
  );

  it('changes nothing in the mode standard, and asks nothing of them', async () => {
    const { copies, timeline, summary } = await clone(
      'standard',
      { beforeWrite: async () => undefined },
      { source: pointing(), leftOut: LEFT_OUT },
    );

    expect(copies.get(CASE)!['Subject']).toBe('Colis de Astrid Lindqvist pour Atlas Partners');
    expect(timeline.some((soql) => /LastName/.test(soql))).toBe(false);
    expect(summary).not.toHaveProperty('namesInTexts');
  });

  it.each(WAYS)(
    'says an object it may not read once, by its name, and goes on without it, read %s',
    async (_way, how) => {
      const { copies, summary } = await clone('everything', how, {
        source: pointing(),
        leftOut: LEFT_OUT,
        refuse: (soql) => /FROM Contact\b/.test(soql),
      });

      expect(summary.namesInTexts?.unread).toEqual([
        { objectApiName: 'Contact', code: 'INVALID_FIELD' },
      ]);
      expect(finishedRunStatus(summary)).toBe('partial');
      expect(summary.failedCount).toBe(0);
      // The lead is read all the same.
      expect(copies.get(CASE)!['Description']).not.toContain('Marchetti');
    },
  );

  it('reads those an account fetched from outside the graph is tied to, before it goes in', async () => {
    const source = pointing();
    const others = { ...source.Contact.rows[0], Id: id('003', 4), LastName: 'Ozanne' };
    source.Contact.rows.push(others);
    source.AccountContactRelation.rows[0]['ContactId'] = others.Id;
    source.Account.rows[2]['Description'] = 'Suivi par Marie Ozanne.';
    // The case cannot be written without its account.
    source.Case.fields = source.Case.fields.map((each) =>
      each.name === 'AccountId' ? { ...each, nillable: false } : each,
    );
    const { copies } = await clone(
      'everything',
      { beforeWrite: async () => undefined, expandOrphanParents: true },
      { source, leftOut: [...LEFT_OUT, 'Account'] },
    );

    const written = String(copies.get(ATLAS)?.['Description']);
    expect(written).toMatch(/^Suivi par \S+ \S+\.$/);
    expect(written).not.toMatch(/Marie|Ozanne/);
  });

  it('holds their read to the requests a clone of records may send the source, nothing written', async () => {
    const at = { source: pointing(), leftOut: LEFT_OUT, countsRequests: true };
    const roots = (sourceRequestsLeft: number): ExecuteOptions => ({
      roots: {
        objectApiName: 'Case',
        ids: [CASE],
        cap: 10,
        readTotal: 1_000,
        sourceRequestsLeft,
      },
    });
    const standard = await clone('standard', roots(10_000), at);
    const sent = standard.summary.reads?.source ?? NaN;
    const everything = await clone('everything', roots(10_000), at);

    // One for the case's roles, and one each for its contact, its lead and its owner.
    expect(everything.summary.reads?.source).toBeGreaterThanOrEqual(sent + 4);
    expect(everything.copies.get(CASE)!['Subject']).not.toContain('Astrid');
    // A tenth of what the source has left: enough for the records alone.
    await expect(clone('standard', roots(sent * 10), at)).resolves.toBeDefined();
    await expect(clone('everything', roots(sent * 10), at)).rejects.toMatchObject({
      stop: { code: 'API_BUDGET_EXCEEDED' },
    });
  });

  it('announces, at the gate of a whole org, the requests that read the people left out', async () => {
    const source = pointing();
    let read = 0;
    const announced = async (mode: 'standard' | 'everything'): Promise<number> => {
      const boundaries: ForgeWriteBoundary[] = [];
      await clone(
        mode,
        {
          dryRun: true,
          stream: { everything: true },
          beforeWrite: async (boundary) => {
            boundaries.push(boundary);
          },
        },
        {
          source,
          leftOut: LEFT_OUT,
          refuse: (soql) => {
            if (mode === 'everything' && /LastName|LIMIT 200001$/.test(soql)) read++;
            return false;
          },
        },
      );
      return boundaries.at(-1)?.wholeOrg?.sourceReads ?? NaN;
    };

    const standard = await announced('standard');
    const more = (await announced('everything')) - standard;
    // The names of the accounts, and the tables of the contacts and the leads.
    expect(read).toBe(3);
    expect(more).toBe(read);
  });

  describe('as its verification reads it', () => {
    const cloned = (source: Org, how: ExecuteOptions = {}): Promise<Ran> =>
      clone(
        'everything',
        { owners: 'me', beforeWrite: async () => undefined, ...how },
        { source, leftOut: LEFT_OUT },
      );

    it('finds nothing left of a run that read whom its records point at', async () => {
      const source = pointing();
      const verification = await verified(await cloned(source), source);

      expect(verification.verdict).toBe('clean');
      expect(verification).not.toHaveProperty('peopleNotRead');
    });

    it.each([
      ['Subject', CASE, 'Colis de Astrid Lindqvist pour Atlas Partners', 'Case'],
      ['Description', CASE, 'Rappeler Astrid demain.', 'Case'],
      ['Description', CASE, 'Vu avec Marchetti, Léo', 'Case'],
      ['Description', CASE, 'Vu avec Nadia Ferrand', 'Case'],
      ['Description', ATLAS, 'Suivi par Astrid Lindqvist', 'Account'],
    ])(
      'finds in %s the name of someone the run did not copy, left there',
      async (field, sourceId, left, object) => {
        const source = pointing();
        const verification = await verified(await cloned(source), source, {
          [sourceId]: { [field]: left },
        });

        expect(verification.verdict).toBe('left');
        const of = verification.objects.find(({ objectApiName }) => objectApiName === object);
        expect(of?.elsewhere).toContainEqual(
          expect.objectContaining({ fieldApiName: field, as: 'name', records: 1 }),
        );
      },
    );

    it.each([
      [CASE, 'Lindqvist a rappelé'],
      [ATLAS, 'Suivi par Mme Lindqvist'],
    ])('finds their last name alone too, left in %s: %s', async (sourceId, left) => {
      const source = pointing();
      for (const { rows } of [source.Case, source.Account]) {
        for (const row of rows) if (row['Id'] === sourceId) row['Description'] = left;
      }
      const ran = await cloned(source);
      expect(ran.copies.get(sourceId)!['Description']).not.toContain('Lindqvist');
      expect((await verified(ran, source)).verdict).toBe('clean');

      const again = await verified(ran, source, { [sourceId]: { Description: left } });
      expect(again.verdict).toBe('left');
    });

    it.each([
      ['Subject', CASE, 'Devis Atlas Partners, atlas relié'],
      ['Description', CASE, 'Atlas Partners a rappelé'],
      ['CommentBody', id('00a', 1), 'ATLAS PARTNERS rappelle, pas Acme.'],
    ])(
      'finds in %s the company of an account the run did not copy, left there',
      async (field, sourceId, left) => {
        const source = aboutACompany();
        source.Case.rows[0]['Description'] = 'Atlas Partners a rappelé';
        const without: ExecuteOptions = { owners: 'me' };
        const ran = await clone('everything', without, { source, leftOut: WITHOUT_ACCOUNTS });
        expect(await verified(ran, source)).toMatchObject({ verdict: 'clean' });

        const again = await verified(ran, source, { [sourceId]: { [field]: left } });
        expect(again.verdict).toBe('left');
        expect(again.objects.flatMap(({ elsewhere }) => elsewhere)).toContainEqual(
          expect.objectContaining({ fieldApiName: field, as: 'company', records: 1 }),
        );
      },
    );

    it('says an account it could not read the company of, and never that nothing is left', async () => {
      const source = aboutACompany();
      const ran = await clone(
        'everything',
        { owners: 'me' },
        { source, leftOut: WITHOUT_ACCOUNTS },
      );
      source.Account.rows = source.Account.rows.filter(({ Id }) => Id !== ATLAS);

      const verification = await verified(ran, source);
      expect(verification.verdict).toBe('incomplete');
      expect(verification.peopleNotRead).toEqual([
        { objectApiName: 'Account', code: 'RECORD_NOT_VISIBLE', people: 1, from: ['Case'] },
      ]);
    });

    it('looks for no owner a run kept by name', async () => {
      const source = pointing();
      const ran = await cloned(source, { owners: 'same' });

      expect(ran.copies.get(CASE)!['Description']).toContain('Nadia Ferrand');
      expect(await verified(ran, source, {}, { ownersKept: true })).toMatchObject({
        verdict: 'clean',
        ownersKept: true,
      });
      expect((await verified(ran, source)).verdict).toBe('left');
    });

    it('takes no made-up name that someone else of the source has for a name left', async () => {
      const source = pointing();
      const ran = await cloned(source);
      const madeUp = /^Colis de (\S+) (\S+) pour /.exec(String(ran.copies.get(CASE)!['Subject']))!;
      // A source anonymized before: a lead of another record goes by that name.
      source.Lead.rows.push({ Id: id('00Q', 9), FirstName: madeUp[1], LastName: madeUp[2] });
      source.Account.fields.push(lookup('Referent__c', 'Lead'));
      source.Account.rows[0]['Referent__c'] = id('00Q', 9);

      expect((await verified(ran, source)).verdict).toBe('clean');
    });

    it('takes none for a name left where the text says their last name alone', async () => {
      const source = pointing();
      source.Case.rows[0]['Description'] = 'Lindqvist a rappelé, vu avec Mme Lindqvist';
      const ran = await cloned(source);
      const written = String(ran.copies.get(CASE)!['Description']);
      const madeUp = /^(\S+) a rappelé, vu avec Mme \1$/.exec(written)?.[1];
      expect(madeUp).toBeDefined();
      expect(madeUp).not.toBe('Lindqvist');
      // Someone else of the source goes by it, as in one anonymized before.
      source.Lead.rows.push({ Id: id('00Q', 9), FirstName: 'Ines', LastName: madeUp });
      source.Account.fields.push(lookup('Referent__c', 'Lead'));
      source.Account.rows[0]['Referent__c'] = id('00Q', 9);

      const verification = await verified(ran, source);
      expect(verification.objects.flatMap(({ elsewhere }) => elsewhere)).toEqual([]);
      expect(verification.verdict).toBe('clean');
    });

    it('says how many it could not look for, on which objects, and never that nothing is left', async () => {
      const source = pointing();
      const verification = await verified(
        await cloned(source),
        source,
        {},
        { refuse: (soql) => /FROM (Contact|Lead)\b/.test(soql) },
      );

      expect(verification.verdict).toBe('incomplete');
      expect(verification.peopleNotRead).toEqual([
        { objectApiName: 'Contact', code: 'INVALID_FIELD', people: 1, from: ['Case'] },
        { objectApiName: 'Lead', code: 'INVALID_FIELD', people: 1, from: ['Case'] },
        // The contacts of the accounts, whom nothing counted.
        { objectApiName: 'Contact', code: 'INVALID_FIELD', from: ['Account'] },
      ]);
      // Every copy was compared all the same.
      expect(verification.totals.notRead).toBe(0);
    });

    it('is not clean when its bound of requests stops it before it read them all', async () => {
      const source = pointing();
      const ran = await cloned(source);
      const all = await verified(ran, source);
      const held = await verified(ran, source, {}, { maxRequests: all.reads.requests - 4 });

      expect(held.verdict).toBe('incomplete');
      expect(held.reads.stoppedAtBound).toBe(true);
      expect(held.reads.requests).toBeLessThanOrEqual(all.reads.requests - 4);
    });
  });
});
