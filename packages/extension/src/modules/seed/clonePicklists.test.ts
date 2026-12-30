import { describe, expect, it, vi } from 'vitest';
import { MAX_STATEMENT_URI_CHARS } from '../../core/common/wideRead.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import type { RecordTypePicklists } from '../../core/metadata/recordTypePicklists.js';
import { RequiredLists } from '../forge/stages/requiredLists.js';
import {
  ClonePicklists,
  clonePicklistsLine,
  picklistsPreviewed,
  type ClonePicklistPreviewInput,
  type PicklistsDescribed,
} from './clonePicklists.js';

type Row = Record<string, unknown>;
type Field = PicklistsDescribed['fields'][number];

const list = (name: string, values: string[], said: Partial<Field> = {}): Field => ({
  name,
  type: 'picklist',
  createable: true,
  filterable: true,
  nillable: true,
  restrictedPicklist: true,
  picklistValues: values.map((value) => ({ value, active: true })),
  ...said,
});
const text = (name: string): Field => ({ name, type: 'string', createable: true });

/** Rows of an object settled against its target, and what is said of them. */
const settled = async (
  objectApiName: string,
  fields: Field[],
  rows: Row[],
  { lists = new RequiredLists(), recordTypeInfos = [] as unknown } = {},
) => {
  const picklists = new ClonePicklists(lists);
  await picklists.settle(objectApiName, { fields, recordTypeInfos }, rows);
  return { rows, said: picklists.changedOf(objectApiName) };
};

/** Record types as a describe lists them, by id and API name; the last is the user's default. */
const types = (...ids: Array<[string, string]>) =>
  ids.map(([recordTypeId, developerName], index) => ({
    recordTypeId,
    developerName,
    name: developerName,
    available: true,
    active: true,
    master: false,
    defaultRecordTypeMapping: index === ids.length - 1,
  }));
const RECORD_TYPE: Field = { name: 'RecordTypeId', type: 'reference', createable: true };

/** What the target's record types take, by id, and each it was asked of. */
const takenBy = (types: Record<string, RecordTypePicklists | Error>) => {
  const asked: Array<string | undefined> = [];
  const lists = new RequiredLists({
    recordTypePicklists: async (_objectApiName, recordTypeId) => {
      asked.push(recordTypeId);
      const taken = types[recordTypeId ?? ''];
      if (taken instanceof Error) throw taken;
      return taken;
    },
  });
  return { lists, asked };
};
const takes = (field: string, ...values: string[]): RecordTypePicklists =>
  new Map([[field, { values, defaultValue: null }]]);

describe('ClonePicklists', () => {
  it('leaves out a value the target’s list lacks, and says its field and how many records held one', async () => {
    const { rows, said } = await settled(
      'Account',
      [text('Name'), list('Tier__c', ['Gold', 'Silver'])],
      [
        { Name: 'A', Tier__c: 'Gold' },
        { Name: 'B', Tier__c: 'Bronze' },
        { Name: 'C', Tier__c: 'Tin' },
        { Name: 'D', Tier__c: null },
      ],
    );

    expect(rows).toEqual([
      { Name: 'A', Tier__c: 'Gold' },
      { Name: 'B' },
      { Name: 'C' },
      { Name: 'D', Tier__c: null },
    ]);
    expect(said).toEqual([
      {
        objectApiName: 'Account',
        field: 'Tier__c',
        reason: 'not-in-target',
        values: ['Bronze', 'Tin'],
        rows: 2,
      },
    ]);
  });

  it('keeps of a multi-select picklist the values the target lists', async () => {
    const { rows, said } = await settled(
      'Account',
      [list('Tags__c', ['A', 'B'], { type: 'multipicklist' })],
      [{ Tags__c: 'A;Z' }, { Tags__c: 'Y' }, { Tags__c: 'A;B' }],
    );

    expect(rows).toEqual([{ Tags__c: 'A' }, {}, { Tags__c: 'A;B' }]);
    expect(said).toMatchObject([{ field: 'Tags__c', values: ['Y', 'Z'], rows: 2 }]);
  });

  it('writes the first value of the list in a field the target requires, and none in one it fills itself', async () => {
    const { rows, said } = await settled(
      'Account',
      [
        list('Zone__c', ['North', 'South'], { nillable: false }),
        list('Origin__c', ['Web'], { nillable: false, defaultedOnCreate: true }),
      ],
      [{ Zone__c: 'East', Origin__c: 'Fax' }],
    );

    expect(rows).toEqual([{ Zone__c: 'North' }]);
    expect(said).toEqual([
      expect.objectContaining({ field: 'Zone__c', replacedBy: 'North', replacement: 'first' }),
      expect.not.objectContaining({ replacedBy: expect.anything() }),
    ]);
  });

  it('leaves alone what the target takes any value of, what it settles or fills otherwise, and what it says no list of', async () => {
    const row = {
      Rating: 'Lukewarm',
      Subject: 'Anything',
      CurrencyIsoCode: 'XXX',
      Unknown__c: 'x',
      Absent__c: 'y',
      Name: 'Gold',
    };
    const { rows, said } = await settled(
      'Task',
      [
        list('Rating', ['Hot'], { restrictedPicklist: false }),
        list('Subject', ['Call'], { type: 'combobox', restrictedPicklist: false }),
        list('CurrencyIsoCode', ['EUR']),
        { name: 'Unknown__c', type: 'picklist', createable: true },
        text('Name'),
      ],
      [{ ...row }],
    );

    expect(rows).toEqual([row]);
    expect(said).toEqual([]);
  });

  it('checks a status whose values are records of the target, though its describe calls it unrestricted', async () => {
    const { rows } = await settled(
      'Case',
      [list('Status', ['New', 'Closed'], { restrictedPicklist: false })],
      [{ Status: 'Parked' }],
    );

    expect(rows).toEqual([{}]);
  });

  it('takes no value of a restricted list the target left empty', async () => {
    const { rows } = await settled('Account', [list('Tier__c', [])], [{ Tier__c: 'Gold' }]);

    expect(rows).toEqual([{}]);
  });

  it('never says a value that holds an address or a number to dial: the field and its records alone', async () => {
    const { said } = await settled(
      'Letter__c',
      [list('Sent_From__c', ['a@example.com'])],
      [
        { Sent_From__c: 'kim@example.com' },
        { Sent_From__c: '+33 6 12 34 56 78' },
        { Sent_From__c: 'Old' },
      ],
    );

    expect(said).toMatchObject([{ field: 'Sent_From__c', values: ['Old'], rows: 3 }]);
    expect(clonePicklistsLine(said)).toBe('Sent_From__c on 3, left out');
  });

  it('checks nothing of an object the target did not describe', async () => {
    const picklists = new ClonePicklists(new RequiredLists());
    const rows = [{ Tier__c: 'Tin' }];

    await picklists.settle('Account', undefined, rows);

    expect(rows).toEqual([{ Tier__c: 'Tin' }]);
  });
});

describe('a value replaced in a field the target requires of a record of a type', () => {
  const RETAIL = '012000000000101AAA';
  const ENERGY = '012000000000102AAA';
  const fields = [list('Zone__c', ['North', 'South', 'East'], { nillable: false }), RECORD_TYPE];
  const recordTypeInfos = types([RETAIL, 'Retail'], [ENERGY, 'Energy']);

  it('is the first its record type takes, asked once a type, and said with the type', async () => {
    const { lists, asked } = takenBy({
      [RETAIL]: takes('Zone__c', 'South', 'East'),
      [ENERGY]: takes('Zone__c', 'East'),
    });
    const { rows, said } = await settled(
      'Account',
      fields,
      [
        { Zone__c: 'West', RecordTypeId: RETAIL },
        { Zone__c: 'Far', RecordTypeId: RETAIL },
        { Zone__c: 'West' },
        { Zone__c: 'North', RecordTypeId: ENERGY },
      ],
      { lists, recordTypeInfos },
    );

    // The third goes in with the user's default type; the last holds a value of the list.
    expect(rows.map((row) => row.Zone__c)).toEqual(['South', 'South', 'East', 'North']);
    expect(asked).toEqual([RETAIL, ENERGY]);
    expect(said).toEqual([
      expect.objectContaining({ replacedBy: 'South', recordType: 'Retail', rows: 2 }),
      expect.objectContaining({ replacedBy: 'East', recordType: 'Energy', rows: 1 }),
    ]);
    expect(clonePicklistsLine(said)).toBe(
      'Zone__c on 2, the first record type Retail takes in its place; ' +
        'Zone__c on 1, the first record type Energy takes in its place',
    );
  });

  it('is the first of the field’s list where the target does not say what the type takes', async () => {
    const { lists } = takenBy({ [RETAIL]: new Error('FUNCTIONALITY_NOT_ENABLED') });
    const { rows, said } = await settled(
      'Account',
      fields,
      [{ Zone__c: 'West', RecordTypeId: RETAIL }],
      { lists, recordTypeInfos },
    );

    expect(rows).toMatchObject([{ Zone__c: 'North' }]);
    expect(said).toEqual([expect.not.objectContaining({ recordType: expect.anything() })]);
    expect(clonePicklistsLine(said)).toBe('Zone__c on 1, the first of the list in its place');
  });

  it('asks nothing of the target for a value left out, nor for an object without record types', async () => {
    const { lists, asked } = takenBy({});
    const optional = [list('Tier__c', ['Gold']), RECORD_TYPE];

    await settled('Account', optional, [{ Tier__c: 'Tin', RecordTypeId: RETAIL }], {
      lists,
      recordTypeInfos,
    });
    await settled('Account', fields.slice(0, 1), [{ Zone__c: 'West' }], { lists });

    expect(asked).toEqual([]);
  });
});

describe('picklistsPreviewed', () => {
  /** The preview of `Account` between two describes, its records read as the source answers. */
  const previewOf = async (
    source: Field[],
    target: Field[],
    rows: Row[],
    more: Partial<ClonePicklistPreviewInput> & {
      own?: string;
      heldBack?: ClonePicklistPreviewInput['objects'][number]['heldBack'];
      recordTypeInfos?: { source: unknown; target: unknown };
    } = {},
  ) => {
    const { heldBack, recordTypeInfos, own, ...over } = more;
    const asked: string[] = [];
    const statementOf: ClonePicklistPreviewInput['statementOf'] = (name, columns, condition) => {
      const conditions = [...(own ? [own] : []), ...(condition ? [condition] : [])];
      const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
      return `SELECT ${columns.join(', ')} FROM ${name}${where}`;
    };
    const log = vi.fn();
    const said = await picklistsPreviewed({
      objects: [
        { objectApiName: 'Account', recordCount: rows.length, ...(heldBack ? { heldBack } : {}) },
        { objectApiName: 'Contact', recordCount: 0 },
      ],
      describes: {
        source: new Map([
          ['Account', { fields: source, recordTypeInfos: recordTypeInfos?.source }],
        ]),
        target: new Map([
          ['Account', { fields: target, recordTypeInfos: recordTypeInfos?.target }],
        ]),
      },
      statementOf,
      rowsOf: async (name, columns, condition) => {
        const soql = statementOf(name, columns, condition);
        asked.push(soql);
        return selectFrom(rows, parseSoql(soql)).map((row) =>
          Object.fromEntries(columns.map((column) => [column, row[column] ?? null])),
        );
      },
      lists: new RequiredLists(),
      log,
      ...over,
    });
    return { said: said.get('Account'), asked, log, others: [...said.keys()] };
  };

  it('says the values the run would not write, reading the records that hold one alone', async () => {
    const source = [
      list('Tier__c', ['Gold', 'Tin']),
      list('Zone__c', ['North', 'East']),
      list('Rating', ['Hot'], { restrictedPicklist: false }),
    ];
    const target = [
      list('Tier__c', ['Gold', "Collector's"]),
      list('Zone__c', ['North'], { nillable: false }),
      list('Rating', ['Hot'], { restrictedPicklist: false }),
    ];

    const { said, asked } = await previewOf(source, target, [
      { Tier__c: 'Gold', Zone__c: 'North', Rating: 'Lukewarm' },
      { Tier__c: 'Tin', Zone__c: 'North' },
      { Tier__c: null, Zone__c: 'East' },
      { Tier__c: 'Tin', Zone__c: 'East' },
    ]);

    expect(said).toEqual({
      picklistValuesChanged: [
        expect.objectContaining({ field: 'Tier__c', values: ['Tin'], rows: 2 }),
        expect.objectContaining({
          field: 'Zone__c',
          values: ['East'],
          rows: 2,
          replacedBy: 'North',
        }),
      ],
    });
    expect(asked).toEqual([
      "SELECT Tier__c, Zone__c FROM Account WHERE ((Tier__c != null AND Tier__c NOT IN ('Gold', 'Collector\\'s')) OR (Zone__c != null AND Zone__c NOT IN ('North')))",
    ]);
  });

  it('says nothing of an object whose values all go in, and reads none without a picklist to check', async () => {
    const same = [list('Tier__c', ['Gold'])];

    const held = await previewOf(same, same, [{ Tier__c: 'Gold' }]);
    const none = await previewOf([text('Name')], [text('Name')], [{ Name: 'A' }]);

    expect([held.said, none.said]).toEqual([undefined, undefined]);
    expect(none.asked).toEqual([]);
    expect(held.others).toEqual([]);
  });

  describe('of a multi-select picklist', () => {
    const tags = (values: string[], said: Partial<Field> = {}) => [
      list('Tags__c', values, { type: 'multipicklist', ...said }),
    ];
    const rows = [{ Tags__c: 'A;Z' }, { Tags__c: 'A' }, { Tags__c: 'Y' }, { Tags__c: null }];

    it('reads the records that hold a value the target lacks, no other', async () => {
      const { said, asked } = await previewOf(tags(['A', 'Z', 'Y']), tags(['A']), rows);

      expect(said).toMatchObject({ picklistValuesChanged: [{ values: ['Y', 'Z'], rows: 2 }] });
      expect(asked).toEqual(["SELECT Tags__c FROM Account WHERE (Tags__c INCLUDES ('Z', 'Y'))"]);
    });

    it('reads nothing when the target lists every value of the source', async () => {
      const { said, asked } = await previewOf(tags(['A', 'b']), tags(['A', 'B', 'C']), [
        { Tags__c: 'A;b' },
      ]);

      expect(said).toBeUndefined();
      expect(asked).toEqual([]);
    });

    it('reads every record that holds a value when the source says no list, or the target takes one value alone', async () => {
      const unsaid = await previewOf(tags([], { picklistValues: null }), tags(['A']), rows);
      const single = await previewOf(tags(['A', 'Z']), [list('Tags__c', ['A', 'Z'])], rows);

      for (const { asked } of [unsaid, single]) {
        expect(asked).toEqual(['SELECT Tags__c FROM Account WHERE (Tags__c != null)']);
      }
      expect(single.said).toMatchObject({
        picklistValuesChanged: [{ values: ['A;Z', 'Y'], rows: 2 }],
      });
    });
  });

  it('says nothing of a value the two orgs write in another case, which goes in as the target spells it', async () => {
    const gold = [{ Tier__c: 'gold' }];
    const target = [list('Tier__c', ['Gold', 'Silver'])];
    const { said, asked } = await previewOf([list('Tier__c', ['gold'])], target, gold);

    expect(asked[0]).toContain("NOT IN ('Gold', 'Silver')");
    expect(said).toBeUndefined();
    expect(await settled('Account', target, gold)).toEqual({
      rows: [{ Tier__c: 'Gold' }],
      said: [],
    });
  });

  describe('of lists long enough to fill a query', () => {
    /** The characters of a query on the wire, its quotes encoded as what sends it encodes them. */
    const onTheWire = (soql: string): number =>
      encodeURIComponent(soql).replaceAll("'", '%27').length;
    /** Values of a list outside the Latin script: nine characters of the URL for each written. */
    const kanji = (of: number, count: number) =>
      Array.from({ length: count }, (_, i) => `選択リストの値その${of}の${i}番`);

    it('measures each as the URL carries it, the conditions of the object with it', async () => {
      const fields = Array.from({ length: 14 }, (_, i) => list(`List${i}__c`, kanji(i, 30)));
      const row = Object.fromEntries(fields.map(({ name }) => [name, '廃止']));

      const alone = await previewOf(fields, fields, [row]);
      const filtered = await previewOf(fields, fields, [row], {
        own: `Name != '${'名'.repeat(600)}'`,
      });

      for (const { asked, said } of [alone, filtered]) {
        expect(Math.max(...asked.map(onTheWire))).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
        expect(said?.picklistValuesChanged?.map(({ field, rows }) => [field, rows])).toEqual(
          fields.map(({ name }) => [name, 1]),
        );
      }
      expect(filtered.asked.length).toBeGreaterThan(alone.asked.length);
    });

    it('asks by the values the target lacks where the list of the target fills more than one, each record once', async () => {
      const long = kanji(1, 400);
      const lacked = [...kanji(2, 200), 'Gone'];
      const { said, asked } = await previewOf(
        [list('One__c', [...long, ...lacked]), list('Two__c', long), list('Three__c', ['A'])],
        [list('One__c', long), list('Two__c', long), list('Three__c', ['B'])],
        [
          { One__c: lacked[0], Two__c: long[0], Three__c: 'A' },
          { One__c: 'Gone', Two__c: null, Three__c: 'A' },
          { One__c: long[1], Two__c: null, Three__c: 'B' },
        ],
      );

      expect(asked.length).toBeGreaterThan(2);
      expect(asked.filter((soql) => soql.includes('Two__c'))).toEqual([]);
      expect(Math.max(...asked.map(onTheWire))).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
      expect(said).toMatchObject({
        picklistValuesChanged: expect.arrayContaining([
          expect.objectContaining({ field: 'One__c', rows: 2 }),
          expect.objectContaining({ field: 'Three__c', rows: 2 }),
        ]),
      });
    });
  });

  it('reads of every record a field no query filters by, unless the target lists every value of the source', async () => {
    const fields = (values: string[]) => [list('Four__c', values, { filterable: false })];

    const lacking = await previewOf(fields(['A', 'B']), fields(['A']), [{ Four__c: 'B' }]);
    const whole = await previewOf(fields(['A']), fields(['A', 'B']), [{ Four__c: 'A' }]);

    expect(lacking.asked).toEqual(['SELECT Four__c FROM Account']);
    expect(lacking.said).toMatchObject({ picklistValuesChanged: [{ values: ['B'], rows: 1 }] });
    expect(whole.asked).toEqual([]);
  });

  it('leaves out the records the run holds back for their record type', async () => {
    const kept = '012S00000000001AAA';
    const held = '012S00000000002AAA';
    const fields = (values: string[]) => [list('Tier__c', values), RECORD_TYPE];

    const { said } = await previewOf(
      fields(['Tin']),
      fields(['Gold']),
      [
        { Tier__c: 'Tin', RecordTypeId: kept },
        { Tier__c: 'Tin', RecordTypeId: held },
        { Tier__c: 'Tin', RecordTypeId: null },
      ],
      {
        heldBack: { records: 1, why: ['Retired is not in the target.'] },
        recordTypeInfos: {
          source: types([kept, 'Current'], [held, 'Retired']),
          target: types([kept, 'Current']),
        },
      },
    );

    expect(said).toMatchObject({ picklistValuesChanged: [{ rows: 2 }] });
  });

  it('says the value a record goes in with where the run replaces one, by its record type and its controlling value', async () => {
    const [inSource, inTarget] = ['012S00000000001AAA', '012T00000000001AAA'];
    const source = [
      list('Zone__c', ['West', 'North']),
      list('Region__c', ['EU', 'US']),
      RECORD_TYPE,
    ];
    const target = [
      list('Zone__c', ['North', 'South', 'East'], {
        nillable: false,
        controllerName: 'Region__c',
      }),
      list('Region__c', ['EU', 'US']),
      RECORD_TYPE,
    ];
    const { lists, asked } = takenBy({
      [inTarget]: new Map([
        [
          'Zone__c',
          {
            values: ['South', 'East'],
            defaultValue: null,
            allowedByControllingValue: new Map([
              ['EU', new Set(['South'])],
              ['US', new Set(['East'])],
            ]),
          },
        ],
      ]),
    });

    const preview = await previewOf(
      source,
      target,
      [
        { Zone__c: 'West', Region__c: 'US', RecordTypeId: inSource },
        { Zone__c: 'North', Region__c: 'EU', RecordTypeId: inSource },
      ],
      {
        lists,
        recordTypeInfos: {
          source: types([inSource, 'Retail']),
          target: types([inTarget, 'Retail']),
        },
      },
    );

    expect(preview.said).toEqual({
      picklistValuesChanged: [
        expect.objectContaining({
          field: 'Zone__c',
          values: ['West'],
          replacedBy: 'East',
          recordType: 'Retail',
          rows: 1,
        }),
      ],
    });
    expect(asked).toEqual([inTarget]);
    expect(preview.asked[0]).toContain('SELECT Zone__c, Region__c, RecordTypeId FROM Account');
  });

  it('says what the source would not read, and stops for no object', async () => {
    const { said, log } = await previewOf(
      [list('Tier__c', ['Tin'])],
      [list('Tier__c', ['Gold'])],
      [{ Tier__c: 'Tin' }],
      { rowsOf: async () => Promise.reject(new Error('QUERY_TIMEOUT')) },
    );

    expect(said).toEqual({ picklistsUnread: 'QUERY_TIMEOUT' });
    expect(log).toHaveBeenCalledWith(
      'Account: its picklist values could not be read: QUERY_TIMEOUT',
    );
  });
});
