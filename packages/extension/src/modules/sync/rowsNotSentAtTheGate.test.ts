import { describe, expect, it } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { selectRows } from '../../test/fakeSoql.js';
import {
  askedAndNotSent,
  leftOutOfTheQuestion,
  leftToThePlatformSaid,
  lessHeldBack,
  rowsIn,
  rowsNotSentAtTheGate,
  rowsNotSentLines,
  type RunAtTheGate,
} from './rowsNotSentAtTheGate.js';
import { rowsLeftOutOf } from './rowsLeftOut.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

type Tables = Parameters<typeof selectRows>[0];

const object = (objectApiName: string, over: Partial<SyncObjectConfig> = {}): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...over,
});

const EMAIL = '02s000000000001AAA';
const KIM = '003000000000001AAA';
const relation = (n: number, RelationType: string, RelationId: string | null) => ({
  Id: `0CZ00000000000${n}AAA`,
  EmailMessageId: EMAIL,
  RelationType,
  RelationId,
  RelationAddress: `${n}@example.com`,
});

const TABLES: Tables = {
  FeedItem: [
    { Id: '0D5000000000001AAA', Type: 'TextPost' },
    { Id: '0D5000000000002AAA', Type: 'TrackedChange' },
    { Id: '0D5000000000003AAA', Type: 'TrackedChange' },
  ],
  Event: [
    { Id: '00U000000000001AAA', IsChild: false, IsRecurrence: false },
    { Id: '00U000000000002AAA', IsChild: true, IsRecurrence: false },
    { Id: '00U000000000003AAA', IsChild: false, IsRecurrence: true },
  ],
  EmailMessageRelation: [
    relation(1, 'FromAddress', null),
    relation(2, 'ToAddress', KIM),
    relation(3, 'CcAddress', KIM),
    relation(4, 'CcAddress', null),
  ],
};

/** The gate of a run whose rows only the source counts, up to `bound` of an object. */
const run = (
  ordered: readonly SyncObjectConfig[],
  { bound = 100, ...over }: Partial<RunAtTheGate> & { bound?: number } = {},
): { gate: RunAtTheGate; asked: string[] } => {
  const asked: string[] = [];
  const count = (name: string, where: string): number =>
    Math.min(bound, selectRows(TABLES, `SELECT Id FROM ${name} WHERE ${where}`).length);
  return {
    asked,
    gate: {
      ordered,
      rows: (name) => (TABLES[name] ? count(name, 'Id != null') : 0),
      refused: () => false,
      copied: () => undefined,
      delta: false,
      personAccounts: false,
      count: async ({ objectApiName }, conditions) => {
        asked.push(`${objectApiName}: ${conditions.join(' AND ')}`);
        return count(objectApiName, conditions.join(' AND '));
      },
      ...over,
    },
  };
};

const said = async (gate: RunAtTheGate): Promise<Record<string, Array<[number, string]>>> =>
  Object.fromEntries(
    [...(await rowsNotSentAtTheGate(gate)).left].map(([name, left]) => [
      name,
      left.map(({ count, why }) => [count, why.untied ?? why.rows.noun]),
    ]),
  );

describe('rowsNotSentAtTheGate', () => {
  it('leaves out what the platform writes itself, and the series, of the objects a run creates records of', async () => {
    const { gate } = run([object('FeedItem'), object('Event'), object('Case')]);

    expect(await said(gate)).toEqual({
      FeedItem: [[2, 'tracked change']],
      Event: [
        [1, "copy in an invitee's calendar"],
        [1, 'series'],
      ],
    });
  });

  it('leaves out of an update what the run leaves out of it: the copies of events alone', async () => {
    const { gate, asked } = run([
      object('FeedItem', { operation: 'update' }),
      object('Event', { operation: 'update' }),
    ]);

    expect(await said(gate)).toEqual({ Event: [[1, "copy in an invitee's calendar"]] });
    expect(asked).toHaveLength(1);
  });

  it('counts no fewer than the run writes past the bound of its read, whichever rows it reads', async () => {
    // Three posts, two of them tracked changes, and a run that reads one or two of them.
    expect(await said(run([object('FeedItem')], { bound: 1 }).gate)).toEqual({});
    expect(await said(run([object('FeedItem')], { bound: 2 }).gate)).toEqual({
      FeedItem: [[1, 'tracked change']],
    });
  });

  it('leaves counted what the source does not count, and what the target takes none of', async () => {
    const refusing = run([object('FeedItem')], {
      count: async () => {
        throw new Error('QUERY_TIMEOUT');
      },
    });
    const refused = run([object('FeedItem')], { refused: () => true });

    expect(await said(refusing.gate)).toEqual({});
    expect(await said(refused.gate)).toEqual({});
    expect(refused.asked).toEqual([]);
  });

  it('counts out the relations of a series only where the run leaves the series', async () => {
    const counts = async (_: SyncObjectConfig, conditions: readonly string[]): Promise<number> =>
      5 - conditions.length;
    const relations = object('TaskRelation');
    const rows = (): number => 5;

    expect(await said(run([object('Task'), relations], { rows, count: counts }).gate)).toEqual({
      Task: [[1, 'series']],
      TaskRelation: [
        [1, 'what relation'],
        [1, 'series'],
      ],
    });
    expect(await said(run([relations], { rows, count: counts }).gate)).toEqual({
      TaskRelation: [[1, 'what relation']],
    });
  });

  describe('of the relations of emails, where the rows are not read', () => {
    const emails = object('EmailMessage', { excludedFields: ['CcAddress'] });
    const relations = object('EmailMessageRelation');

    it('leaves out those by address alone, and those of a list the emails go in without', async () => {
      const { gate, asked } = run([emails, relations]);
      const found = await rowsNotSentAtTheGate(gate);

      expect(await said(gate)).toEqual({
        EmailMessageRelation: [
          [2, 'email relation'],
          [1, 'address'],
        ],
      });
      expect(asked).toContain(
        "EmailMessageRelation: RelationId != null AND RelationType NOT IN ('CcAddress')",
      );
      // Whom the last one names, the target is asked once it is read.
      expect(found.mayBeUntied).toBe(1);
    });

    it('knows a list from the describe of either org', async () => {
      const whole = object('EmailMessage');
      const lists = ['FromAddress', 'ToAddress', 'BccAddress'];
      const target = targetWriteFieldsOf({
        name: 'EmailMessage',
        fields: lists.map((name) => ({ name, type: 'string', createable: true, nillable: true })),
      } as never);
      const cases: Array<Partial<RunAtTheGate>> = [
        { sourceFields: async () => lists },
        { describe: async (name) => (name === 'EmailMessage' ? target : undefined) },
      ];
      for (const over of cases) {
        expect((await said(run([whole, relations], over).gate))['EmailMessageRelation']).toEqual([
          [2, 'email relation'],
          [1, 'address'],
        ]);
      }
    });

    it('counts those of a list in when an email may be in the target with it already', async () => {
      const upsert = object('EmailMessage', { operation: 'upsert', excludedFields: ['CcAddress'] });
      const earlier = new Map([[EMAIL.slice(0, 15), '02sTGT000000001AAA']]);

      for (const { gate } of [
        run([upsert, relations]),
        run([emails, relations], { earlier }),
        run([relations]),
      ]) {
        expect(await said(gate)).toEqual({ EmailMessageRelation: [[2, 'email relation']] });
        expect((await rowsNotSentAtTheGate(gate)).mayBeUntied).toBe(2);
      }
    });

    it('leaves out all but those an earlier run copied when the run sends nobody they are tied to', async () => {
      const untied = object('EmailMessageRelation', { excludedFields: ['RelationId'] });
      const { gate } = run([untied], { copied: () => new Set([relation(2, '', KIM).Id]) });

      expect(await said(gate)).toEqual({ EmailMessageRelation: [[3, 'email relation']] });
      expect((await rowsNotSentAtTheGate(gate)).mayBeUntied).toBeUndefined();
    });
  });

  it('asks the target of nobody the run writes, nor of whom an earlier run copied', async () => {
    const asked: string[] = [];
    const LEE = '003000000000002AAA';
    const rows = [
      relation(1, 'ToAddress', KIM),
      relation(2, 'CcAddress', LEE),
      relation(3, 'BccAddress', '00Q000000000001AAA'),
    ];
    const { gate } = run([object('Contact'), object('EmailMessageRelation')], {
      read: async () => rows,
      among: async (_, ids) => ids.filter((id) => id === KIM).map((Id) => ({ Id })),
      earlier: new Map([[LEE.slice(0, 15), '003TGT000000002AAA']]),
      queryTarget: async (soql) => {
        asked.push(soql);
        return [];
      },
    });

    expect(await said(gate)).toEqual({ EmailMessageRelation: [[1, 'target']] });
    expect(asked).toEqual(["SELECT Id FROM Lead WHERE Id IN ('00Q000000000001AAA')"]);
  });
});

describe('what a gate says of the rows not sent', () => {
  const left = async () => {
    const ordered = [object('Event'), object('EmailMessage', { excludedFields: ['CcAddress'] })];
    const { invitesNobody } = rowsLeftOutOf(ordered);
    const { gate } = run([...ordered, object('EmailMessageRelation')], {
      ...(invitesNobody ? { invitesNobody } : {}),
    });
    return [...(await rowsNotSentAtTheGate(gate)).left.values()].flat();
  };

  it('counts those held back for a record left out once', async () => {
    const [copies, series] = await left();

    expect(rowsIn([copies, series])).toBe(2);
    expect(lessHeldBack([copies, series], 1)).toEqual([series]);
    expect(lessHeldBack([copies, series], 5)).toEqual([]);
    expect(lessHeldBack([copies, series], 0)).toEqual([copies, series]);
  });

  it('tells those the target is asked about first', async () => {
    expect(askedAndNotSent(await left())).toBe(1);
  });

  it('says each to the command and to the question in its own words', async () => {
    const leftToThePlatform = leftToThePlatformSaid(await left());

    expect(rowsNotSentLines({ leftToThePlatform, relationsMayBeUntied: 1 })).toEqual([
      expect.stringMatching(/^ {2}not counted: Event, 1 copy in an invitee's calendar left out/),
      expect.stringMatching(/^ {2}not counted: Event, 1 series left out: the platform would make/),
      "  not counted: EmailMessageRelation, 2 email relations left out: the platform writes them itself, from the email's addresses",
      expect.stringMatching(
        /^ {2}not counted: EmailMessageRelation, 1 email relation not written: its email/,
      ),
      '  of them, up to 1 EmailMessageRelation record(s) tied to a contact, a lead or a user the ' +
        'run may not copy: one with no match in the target is not sent',
    ]);
    expect(leftOutOfTheQuestion(leftToThePlatform)).toEqual({
      leftOut: {
        writtenBefore: 0,
        heldBack: [],
        eventCopies: [expect.objectContaining({ objectApiName: 'Event', rows: 1 })],
        series: [expect.objectContaining({ objectApiName: 'Event', rows: 1 })],
        leftToThePlatform: [
          expect.objectContaining({ objectApiName: 'EmailMessageRelation', rows: 2 }),
          expect.objectContaining({ rows: 1, untied: 'address' }),
        ],
      },
    });
    expect(rowsNotSentLines({})).toEqual([]);
    expect(leftOutOfTheQuestion([])).toEqual({});
  });
});
